import { type Executor, schema, type Transaction } from '@floorline/db'
import {
  type AssigneeAction,
  applyPatch,
  assigneeTransition,
  cancelTransition,
  canonicalInstruction,
  canProposeHandoff,
  checkText,
  DomainError,
  diffInstructions,
  type FieldChange,
  formatAcceptance,
  formatAssignment,
  formatCancellation,
  formatCompletion,
  formatDecline,
  formatHandoffAccepted,
  formatHandoffClosed,
  formatHandoffOffer,
  formatHandoffRequest,
  formatProgress,
  formatRevision,
  formatTaskReference,
  type Instruction,
  type InstructionPatch,
  isTerminal,
  LIMITS,
  type MessageTask,
  type Priority,
  reissueTransition,
  revisionTransition,
  type TaskStatus,
} from '@floorline/domain'
import { and, eq, sql } from 'drizzle-orm'
import {
  type EventAccess,
  type EventRow,
  requireActiveEvent,
  requireCoordinator,
  resolveEventAccess,
} from './access'
import type { Actor, Core, TelegramSource } from './context'
import { minutesFrom } from './context'
import { randomToken, sha256 } from './crypto'
import { type MutationOutcome, withIdempotency } from './idempotency'
import {
  activeBinding,
  appendDomainEvent,
  cancelJobsByPrefix,
  enqueueTelegram,
  scheduleJob,
  type TelegramEffectPayload,
} from './journal'

const {
  tasks,
  taskRevisions,
  acknowledgements,
  taskUpdates,
  handoffOffers,
  eventMembers,
  events,
  actionTokens,
  telegramSourceState,
} = schema

export type TaskRow = typeof tasks.$inferSelect
export type RevisionRow = typeof taskRevisions.$inferSelect

export const ACTION_TOKEN_TTL_MINUTES = 15

export interface InstructionInput {
  action: string
  location: string | null
  dueAt: string | null
  priority: Priority
  note: string | null
}

export function validateInstruction(input: InstructionInput): InstructionInput {
  const action = checkText('Action', input.action, LIMITS.action)
  if (!action.ok) throw new DomainError('INVALID_INPUT', action.reason, { field: 'action' })
  const optional = (label: string, field: string, value: string | null, max: number): string | null => {
    if (value === null) return null
    const checked = checkText(label, value, max)
    if (!checked.ok) throw new DomainError('INVALID_INPUT', checked.reason, { field })
    return checked.value
  }
  if (input.dueAt !== null && Number.isNaN(Date.parse(input.dueAt))) {
    throw new DomainError('INVALID_INPUT', 'Due time is not a valid timestamp', { field: 'dueAt' })
  }
  return {
    action: action.value,
    location: optional('Location', 'location', input.location, LIMITS.location),
    dueAt: input.dueAt === null ? null : new Date(input.dueAt).toISOString(),
    priority: input.priority,
    note: optional('Note', 'note', input.note, LIMITS.note),
  }
}

function optionalNote(
  label: string,
  value: string | null | undefined,
  max: number,
  required = false,
): string | null {
  if (value === null || value === undefined || value.trim().length === 0) {
    if (required) throw new DomainError('INVALID_INPUT', `${label} is required`)
    return null
  }
  const checked = checkText(label, value, max)
  if (!checked.ok) throw new DomainError('INVALID_INPUT', checked.reason)
  return checked.value
}

export function revisionToInstruction(row: RevisionRow): Instruction {
  return {
    action: row.action,
    location: row.location,
    dueAt: row.dueAt ? row.dueAt.toISOString() : null,
    priority: row.priority,
    note: row.note,
    assigneeUserId: row.assigneeUserId,
  }
}

async function lockTask(tx: Executor, eventId: string, taskId: string): Promise<TaskRow> {
  const [task] = await tx
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.eventId, eventId)))
    .for('update')
  if (!task) throw new DomainError('TASK_NOT_FOUND', 'Task not found')
  return task
}

export async function loadRevision(tx: Executor, taskId: string, revision: number): Promise<RevisionRow> {
  const [row] = await tx
    .select()
    .from(taskRevisions)
    .where(and(eq(taskRevisions.taskId, taskId), eq(taskRevisions.revision, revision)))
  if (!row) throw new Error(`revision ${revision} missing for task ${taskId}`)
  return row
}

function assertCurrent(task: TaskRow, expectedRevision: number): void {
  if (task.currentRevision !== expectedRevision) {
    throw new DomainError('STALE_REVISION', 'This instruction changed. Review the latest version.', {
      expectedRevision,
      currentRevision: task.currentRevision,
      taskId: task.id,
    })
  }
}

async function activeMember(tx: Executor, eventId: string, userId: string) {
  const [member] = await tx
    .select()
    .from(eventMembers)
    .where(
      and(
        eq(eventMembers.eventId, eventId),
        eq(eventMembers.userId, userId),
        eq(eventMembers.status, 'active'),
      ),
    )
  return member ?? null
}

async function labelFor(tx: Executor, eventId: string, userId: string | null): Promise<string | null> {
  if (!userId) return null
  const [member] = await tx
    .select({ label: eventMembers.displayLabel })
    .from(eventMembers)
    .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, userId)))
  return member?.label ?? 'Former member'
}

async function labelLookup(tx: Executor, eventId: string): Promise<(userId: string) => string> {
  const rows = await tx
    .select({ userId: eventMembers.userId, label: eventMembers.displayLabel })
    .from(eventMembers)
    .where(eq(eventMembers.eventId, eventId))
  const map = new Map(rows.map((r) => [r.userId, r.label]))
  return (userId: string) => map.get(userId) ?? 'Former member'
}

async function messageTask(
  tx: Executor,
  event: EventRow,
  task: TaskRow,
  revision: RevisionRow,
): Promise<MessageTask> {
  return {
    reference: formatTaskReference(task.taskNumber),
    revision: revision.revision,
    instruction: revisionToInstruction(revision),
    assigneeLabel: await labelFor(tx, event.id, revision.assigneeUserId),
    timeZone: event.timezone,
  }
}

async function issueActionToken(
  tx: Executor,
  core: Core,
  input: {
    eventId: string
    taskId: string
    revision: number
    actorUserId: string
    operation: string
    bindingGeneration: number
    offerId?: string | null
    ttlMinutes?: number
  },
): Promise<string> {
  const token = randomToken(16)
  await tx.insert(actionTokens).values({
    tokenHash: core.secrets.hash(token),
    eventId: input.eventId,
    taskId: input.taskId,
    revision: input.revision,
    actorUserId: input.actorUserId,
    operation: input.operation,
    offerId: input.offerId ?? null,
    bindingGeneration: input.bindingGeneration,
    expiresAt: minutesFrom(core.now(), input.ttlMinutes ?? ACTION_TOKEN_TTL_MINUTES),
  })
  return `fl:${token}`
}

interface EffectSpec {
  kind: string
  text: string
  domainEventId: string
  revision: number
  replyTo?: { effectKey?: string; messageId?: string | null }
  buttons?: { text: string; operation: string; actorUserId: string; offerId?: string; ttlMinutes?: number }[]
  recordAsSummary?: boolean
  uniqueSuffix: string
}

/** Queues an attributed Telegram message for the event's linked group, if one is linked. */
async function emitTelegram(
  tx: Executor,
  core: Core,
  event: EventRow,
  task: TaskRow,
  spec: EffectSpec,
): Promise<string[]> {
  const binding = await activeBinding(tx, event.id)
  if (!binding) return []
  const buttons: TelegramEffectPayload['buttons'] = []
  if (spec.buttons && spec.buttons.length > 0) {
    const row: { text: string; token: string }[] = []
    for (const button of spec.buttons) {
      row.push({
        text: button.text,
        token: await issueActionToken(tx, core, {
          eventId: event.id,
          taskId: task.id,
          revision: spec.revision,
          actorUserId: button.actorUserId,
          operation: button.operation,
          bindingGeneration: binding.generation,
          offerId: button.offerId ?? null,
          ttlMinutes: button.ttlMinutes,
        }),
      })
    }
    buttons.push(row)
  }
  const effectKey = `tg:${spec.kind}:${task.id}:${spec.revision}:${spec.uniqueSuffix}`
  const effect = await enqueueTelegram(tx, {
    eventId: event.id,
    taskId: task.id,
    revision: spec.revision,
    domainEventId: spec.domainEventId,
    effectKey,
    kind: spec.kind,
    bindingId: binding.id,
    bindingGeneration: binding.generation,
    payload: {
      chatId: binding.chatId,
      text: spec.text,
      replyToMessageId: spec.replyTo?.messageId ?? null,
      replyToEffectKey: spec.replyTo?.effectKey ?? null,
      buttons: buttons.length > 0 ? buttons : undefined,
      recordAsSummary: spec.recordAsSummary ?? false,
    },
  })
  return [effect.id]
}

function assignmentEffectKey(taskId: string): string {
  return `tg:assignment:${taskId}:1:create`
}

/** Thread every follow-up under the original assignment: the coordinator's message if it came from Telegram. */
function threadAnchor(task: TaskRow): { effectKey?: string; messageId?: string | null } {
  return task.sourceMessageId
    ? { messageId: task.sourceMessageId }
    : { effectKey: assignmentEffectKey(task.id) }
}

async function scheduleReminders(
  tx: Executor,
  core: Core,
  event: EventRow,
  task: TaskRow,
  revision: number,
): Promise<void> {
  if (!event.remindersEnabled || event.reminderMax === 0) return
  await scheduleJob(tx, {
    kind: 'reminder',
    idempotencyKey: `reminder:${task.id}:${revision}:1`,
    scheduledAt: minutesFrom(core.now(), event.reminderFirstMinutes),
    payload: { taskId: task.id, eventId: event.id, revision, attempt: 1 },
  })
}

async function cancelReminders(tx: Executor, taskId: string, reason: string): Promise<void> {
  await cancelJobsByPrefix(tx, `reminder:${taskId}:`, reason)
}

async function cancelPendingOffers(tx: Executor, core: Core, taskId: string): Promise<string[]> {
  const cancelled = await tx
    .update(handoffOffers)
    .set({ status: 'cancelled', resolvedAt: core.now() })
    .where(and(eq(handoffOffers.taskId, taskId), eq(handoffOffers.status, 'pending')))
    .returning({ id: handoffOffers.id })
  return cancelled.map((o) => o.id)
}

async function runEventMutation(
  core: Core,
  eventId: string,
  actor: Actor,
  operation: string,
  mutationId: string,
  payload: unknown,
  work: (tx: Transaction, access: EventAccess) => Promise<MutationOutcome>,
): Promise<MutationOutcome & { replayed: boolean }> {
  return core.db.transaction(async (tx) => {
    const access = await resolveEventAccess(tx, eventId, actor.userId, { lock: true })
    return withIdempotency(
      tx,
      { eventId, actorUserId: actor.userId, mutationId, operation, payload },
      core.now(),
      () => work(tx, access),
    )
  })
}

// ---------------------------------------------------------------------------------------------- create

export interface CreateTaskInput {
  assigneeUserId: string
  instruction: InstructionInput
  mutationId: string
  telegram?: TelegramSource | null
  reopensTaskId?: string | null
}

export async function createTask(core: Core, actor: Actor, eventId: string, input: CreateTaskInput) {
  const instruction = validateInstruction(input.instruction)
  return runEventMutation(
    core,
    eventId,
    actor,
    'create',
    input.mutationId,
    { ...input, instruction },
    async (tx, access) => {
      requireActiveEvent(access)
      requireCoordinator(access)
      return insertTask(
        tx,
        core,
        access.event,
        actor,
        input.assigneeUserId,
        instruction,
        input.telegram ?? null,
        input.reopensTaskId ?? null,
      )
    },
  )
}

async function insertTask(
  tx: Transaction,
  core: Core,
  event: EventRow,
  actor: Actor,
  assigneeUserId: string,
  instruction: InstructionInput,
  telegram: TelegramSource | null,
  reopensTaskId: string | null,
): Promise<MutationOutcome> {
  const assignee = await activeMember(tx, event.id, assigneeUserId)
  if (!assignee)
    throw new DomainError('INVALID_INPUT', 'The assignee is not an active member of this event', {
      field: 'assignee',
    })
  const [counter] = await tx
    .update(events)
    .set({ nextTaskNumber: sql`${events.nextTaskNumber} + 1` })
    .where(eq(events.id, event.id))
    .returning({ number: sql<number>`${events.nextTaskNumber} - 1` })
  const now = core.now()
  const [task] = await tx
    .insert(tasks)
    .values({
      orgId: event.orgId,
      eventId: event.id,
      taskNumber: Number(counter!.number),
      assigneeUserId,
      currentRevision: 1,
      status: 'pending',
      sourceBindingId: telegram?.bindingId ?? null,
      sourceMessageId: telegram?.messageId ?? null,
      reopensTaskId,
      createdBy: actor.userId,
      createdAt: now,
      updatedAt: now,
      statusChangedAt: now,
    })
    .returning()
  const full: Instruction = { ...instruction, assigneeUserId }
  const [revision] = await tx
    .insert(taskRevisions)
    .values({
      taskId: task!.id,
      revision: 1,
      action: instruction.action,
      location: instruction.location,
      dueAt: instruction.dueAt ? new Date(instruction.dueAt) : null,
      priority: instruction.priority,
      note: instruction.note,
      assigneeUserId,
      normalizedHash: sha256(JSON.stringify(canonicalInstruction(full))),
      sourceKind: actor.source,
      sourceUpdateId: telegram?.updateId ?? null,
      sourceMessageId: telegram?.messageId ?? null,
      actorUserId: actor.userId,
      changeReason: reopensTaskId ? 'reopened' : null,
    })
    .returning()
  if (telegram) {
    await tx.insert(telegramSourceState).values({
      bindingId: telegram.bindingId,
      messageId: telegram.messageId,
      taskId: task!.id,
      sourceRevision: 1,
      fingerprint: revision!.normalizedHash,
    })
  }
  const journal = await appendDomainEvent(tx, {
    eventId: event.id,
    type: 'task.created',
    taskId: task!.id,
    revision: 1,
    actorUserId: actor.userId,
    source: actor.source,
    audience: [assigneeUserId],
    payload: { reopensTaskId },
  })
  const msg = await messageTask(tx, event, task!, revision!)
  const effectIds = await emitTelegram(tx, core, event, task!, {
    kind: 'assignment',
    text: formatAssignment(msg, now.getTime()),
    domainEventId: journal.id,
    revision: 1,
    replyTo: telegram ? { messageId: telegram.messageId } : undefined,
    buttons: [
      { text: 'Accept v1', operation: 'accept', actorUserId: assigneeUserId },
      { text: 'Decline', operation: 'decline', actorUserId: assigneeUserId },
    ],
    recordAsSummary: true,
    uniqueSuffix: 'create',
  })
  await scheduleReminders(tx, core, event, task!, 1)
  return { taskId: task!.id, appliedRevision: 1, action: 'create', effectIds }
}

// ---------------------------------------------------------------------------------------------- revise

export interface ReviseInput {
  expectedRevision: number
  patch: InstructionPatch
  reason?: string | null
  mutationId: string
  telegram?: TelegramSource | null
}

export async function reviseTask(
  core: Core,
  actor: Actor,
  eventId: string,
  taskId: string,
  input: ReviseInput,
) {
  return runEventMutation(
    core,
    eventId,
    actor,
    'revise',
    input.mutationId,
    { taskId, ...input },
    async (tx, access) => {
      requireActiveEvent(access)
      requireCoordinator(access)
      const task = await lockTask(tx, eventId, taskId)
      if (isTerminal(task.status)) {
        throw new DomainError(
          'INVALID_TRANSITION',
          `${formatTaskReference(task.taskNumber)} is ${task.status} and cannot be revised`,
        )
      }
      assertCurrent(task, input.expectedRevision)
      const currentRow = await loadRevision(tx, task.id, task.currentRevision)
      const current = revisionToInstruction(currentRow)
      const merged = applyPatch(current, input.patch)
      const validated = validateInstruction(merged)
      const next: Instruction = { ...validated, assigneeUserId: current.assigneeUserId }
      const changes = diffInstructions(current, next)
      if (changes.length === 0) {
        await appendDomainEvent(tx, {
          eventId,
          type: 'task.revision_noop',
          taskId,
          revision: task.currentRevision,
          actorUserId: actor.userId,
          source: actor.source,
          payload: { reason: 'no material change' },
        })
        return {
          taskId,
          appliedRevision: task.currentRevision,
          action: 'revise',
          effectIds: [],
          noChange: true,
        }
      }
      return writeRevision(
        tx,
        core,
        access.event,
        actor,
        task,
        next,
        changes,
        input.reason ?? null,
        input.telegram ?? null,
        'revise',
      )
    },
  )
}

async function writeRevision(
  tx: Transaction,
  core: Core,
  event: EventRow,
  actor: Actor,
  task: TaskRow,
  next: Instruction,
  changes: FieldChange[],
  reason: string | null,
  telegram: TelegramSource | null,
  cause: 'revise' | 'reissue',
  statusOverride?: TaskStatus,
): Promise<MutationOutcome> {
  const transition = statusOverride
    ? { ok: true as const, next: statusOverride }
    : revisionTransition(task.status)
  if (!transition.ok) throw new DomainError('INVALID_TRANSITION', transition.reason)
  const nextRevision = task.currentRevision + 1
  const now = core.now()
  const [revision] = await tx
    .insert(taskRevisions)
    .values({
      taskId: task.id,
      revision: nextRevision,
      action: next.action,
      location: next.location,
      dueAt: next.dueAt ? new Date(next.dueAt) : null,
      priority: next.priority,
      note: next.note,
      assigneeUserId: next.assigneeUserId,
      normalizedHash: sha256(JSON.stringify(canonicalInstruction(next))),
      sourceKind: actor.source,
      sourceUpdateId: telegram?.updateId ?? null,
      sourceMessageId: telegram?.messageId ?? null,
      actorUserId: actor.userId,
      changeReason: reason,
      changedFields: changes,
    })
    .returning()
  const wasAccepted = task.acceptedRevision
  await tx
    .update(tasks)
    .set({
      currentRevision: nextRevision,
      acceptedRevision: null,
      assigneeUserId: next.assigneeUserId,
      status: transition.next,
      updatedAt: now,
      statusChangedAt: transition.next === task.status ? task.statusChangedAt : now,
    })
    .where(eq(tasks.id, task.id))
  const offers = await cancelPendingOffers(tx, core, task.id)
  await cancelReminders(tx, task.id, `superseded by v${nextRevision}`)
  const journal = await appendDomainEvent(tx, {
    eventId: event.id,
    type: cause === 'reissue' ? 'task.reissued' : 'task.revised',
    taskId: task.id,
    revision: nextRevision,
    actorUserId: actor.userId,
    source: actor.source,
    audience: [task.assigneeUserId, next.assigneeUserId].filter((v): v is string => Boolean(v)),
    payload: { changes, previousAcceptedRevision: wasAccepted, cancelledOffers: offers, reason },
  })
  const updatedTask = { ...task, currentRevision: nextRevision, status: transition.next }
  const msg = await messageTask(tx, event, updatedTask, revision!)
  const assignee = next.assigneeUserId
  const text =
    cause === 'reissue'
      ? formatAssignment(msg, now.getTime())
      : formatRevision(
          msg,
          changes,
          task.lastAcceptedRevision,
          now.getTime(),
          await labelLookup(tx, event.id),
        )
  const needsResponse = transition.next === 'pending' || transition.next === 'reconfirm'
  const effectIds = await emitTelegram(tx, core, event, updatedTask, {
    kind: cause === 'reissue' ? 'reissue' : 'revision',
    text,
    domainEventId: journal.id,
    revision: nextRevision,
    replyTo: telegram ? { messageId: telegram.messageId } : threadAnchor(task),
    buttons:
      needsResponse && assignee
        ? [
            { text: `Confirm v${nextRevision}`, operation: 'accept', actorUserId: assignee },
            { text: 'Decline', operation: 'decline', actorUserId: assignee },
          ]
        : undefined,
    uniqueSuffix: cause,
  })
  if (needsResponse) await scheduleReminders(tx, core, event, updatedTask, nextRevision)
  if (telegram) {
    await tx
      .insert(telegramSourceState)
      .values({
        bindingId: telegram.bindingId,
        messageId: telegram.messageId,
        taskId: task.id,
        sourceRevision: nextRevision,
        fingerprint: revision!.normalizedHash,
      })
      .onConflictDoNothing()
  }
  return { taskId: task.id, appliedRevision: nextRevision, action: cause, effectIds }
}

// ---------------------------------------------------------------------------------------------- assignee actions

export interface AssigneeActionInput {
  action: AssigneeAction
  expectedRevision: number
  note?: string | null
  mutationId: string
  telegram?: TelegramSource | null
}

export async function performAssigneeAction(
  core: Core,
  actor: Actor,
  eventId: string,
  taskId: string,
  input: AssigneeActionInput,
) {
  return runEventMutation(
    core,
    eventId,
    actor,
    `assignee:${input.action}`,
    input.mutationId,
    { taskId, ...input, telegram: null },
    async (tx, access) => {
      requireActiveEvent(access)
      if (!access.member) throw new DomainError('FORBIDDEN', 'You are not a member of this event')
      const task = await lockTask(tx, eventId, taskId)
      if (task.assigneeUserId !== actor.userId)
        throw new DomainError('NOT_ASSIGNEE', 'This task is assigned to someone else')
      assertCurrent(task, input.expectedRevision)
      if (input.action === 'accept' && task.acceptedRevision === task.currentRevision) {
        return {
          taskId,
          appliedRevision: task.currentRevision,
          action: 'accept',
          effectIds: [],
          noChange: true,
        }
      }
      const transition = assigneeTransition(task.status, input.action)
      if (!transition.ok) throw new DomainError('INVALID_TRANSITION', transition.reason)
      const now = core.now()
      const revision = await loadRevision(tx, task.id, task.currentRevision)
      const actorLabel = (await labelFor(tx, eventId, actor.userId)) ?? 'Staff'
      const msg = await messageTask(tx, access.event, task, revision)
      let text: string
      let acceptedRevision = task.acceptedRevision
      let lastAcceptedRevision = task.lastAcceptedRevision

      switch (input.action) {
        case 'accept': {
          await tx.insert(acknowledgements).values({
            eventId,
            taskId,
            revision: task.currentRevision,
            actorUserId: actor.userId,
            source: actor.source,
            action: 'accept',
            mutationId: input.mutationId,
          })
          acceptedRevision = task.currentRevision
          lastAcceptedRevision = task.currentRevision
          text = formatAcceptance(msg, actorLabel, now.getTime())
          await cancelReminders(tx, taskId, 'accepted')
          break
        }
        case 'decline': {
          const reason = optionalNote('Reason', input.note, LIMITS.declineReason)
          const relinquished = task.status === 'accepted' || task.status === 'in_progress'
          await tx.insert(acknowledgements).values({
            eventId,
            taskId,
            revision: task.currentRevision,
            actorUserId: actor.userId,
            source: actor.source,
            action: relinquished ? 'relinquish' : 'decline',
            reason,
            mutationId: input.mutationId,
          })
          acceptedRevision = null
          text = formatDecline(msg, actorLabel, reason, relinquished)
          await cancelReminders(tx, taskId, 'declined')
          await cancelPendingOffers(tx, core, taskId)
          break
        }
        case 'progress': {
          const note = optionalNote('Update', input.note, LIMITS.progressNote, true)!
          await tx.insert(taskUpdates).values({
            taskId,
            revision: task.currentRevision,
            actorUserId: actor.userId,
            kind: 'progress',
            note,
            inputSource: actor.source,
          })
          text = formatProgress(msg, actorLabel, note)
          break
        }
        case 'complete': {
          const note = optionalNote('Note', input.note, LIMITS.progressNote)
          await tx.insert(taskUpdates).values({
            taskId,
            revision: task.currentRevision,
            actorUserId: actor.userId,
            kind: 'complete',
            note,
            inputSource: actor.source,
          })
          text = formatCompletion(msg, actorLabel, note)
          await cancelReminders(tx, taskId, 'completed')
          await cancelPendingOffers(tx, core, taskId)
          break
        }
      }

      await tx
        .update(tasks)
        .set({
          status: transition.next,
          acceptedRevision,
          lastAcceptedRevision,
          updatedAt: now,
          statusChangedAt: transition.next === task.status ? task.statusChangedAt : now,
        })
        .where(eq(tasks.id, taskId))
      const journal = await appendDomainEvent(tx, {
        eventId,
        type: `task.${input.action === 'decline' ? 'declined' : input.action === 'accept' ? 'accepted' : input.action === 'progress' ? 'progressed' : 'completed'}`,
        taskId,
        revision: task.currentRevision,
        actorUserId: actor.userId,
        source: actor.source,
        audience: [actor.userId],
        payload: { note: input.action === 'accept' ? null : (input.note ?? null) },
      })
      const effectIds = await emitTelegram(tx, core, access.event, task, {
        kind: input.action,
        text,
        domainEventId: journal.id,
        revision: task.currentRevision,
        replyTo: input.telegram ? { messageId: input.telegram.messageId } : threadAnchor(task),
        uniqueSuffix: input.mutationId,
      })
      return { taskId, appliedRevision: task.currentRevision, action: input.action, effectIds }
    },
  )
}

// ---------------------------------------------------------------------------------------------- coordinator actions

export async function cancelTask(
  core: Core,
  actor: Actor,
  eventId: string,
  taskId: string,
  input: { expectedRevision: number; reason: string; mutationId: string; telegram?: TelegramSource | null },
) {
  return runEventMutation(
    core,
    eventId,
    actor,
    'cancel',
    input.mutationId,
    { taskId, ...input, telegram: null },
    async (tx, access) => {
      requireActiveEvent(access)
      requireCoordinator(access)
      const reason = optionalNote('Reason', input.reason, LIMITS.cancelReason, true)!
      const task = await lockTask(tx, eventId, taskId)
      assertCurrent(task, input.expectedRevision)
      const transition = cancelTransition(task.status)
      if (!transition.ok) throw new DomainError('INVALID_TRANSITION', transition.reason)
      const now = core.now()
      await tx
        .update(tasks)
        .set({ status: 'cancelled', acceptedRevision: null, updatedAt: now, statusChangedAt: now })
        .where(eq(tasks.id, taskId))
      await cancelReminders(tx, taskId, 'cancelled')
      await cancelPendingOffers(tx, core, taskId)
      const journal = await appendDomainEvent(tx, {
        eventId,
        type: 'task.cancelled',
        taskId,
        revision: task.currentRevision,
        actorUserId: actor.userId,
        source: actor.source,
        audience: task.assigneeUserId ? [task.assigneeUserId] : null,
        payload: { reason },
      })
      const revision = await loadRevision(tx, taskId, task.currentRevision)
      const msg = await messageTask(tx, access.event, task, revision)
      const effectIds = await emitTelegram(tx, core, access.event, task, {
        kind: 'cancel',
        text: formatCancellation(msg, (await labelFor(tx, eventId, actor.userId)) ?? 'Coordinator', reason),
        domainEventId: journal.id,
        revision: task.currentRevision,
        replyTo: input.telegram ? { messageId: input.telegram.messageId } : threadAnchor(task),
        uniqueSuffix: 'cancel',
      })
      return { taskId, appliedRevision: task.currentRevision, action: 'cancel', effectIds }
    },
  )
}

export async function reissueTask(
  core: Core,
  actor: Actor,
  eventId: string,
  taskId: string,
  input: {
    expectedRevision: number
    assigneeUserId: string | null
    mutationId: string
    telegram?: TelegramSource | null
  },
) {
  return runEventMutation(
    core,
    eventId,
    actor,
    'reissue',
    input.mutationId,
    { taskId, ...input, telegram: null },
    async (tx, access) => {
      requireActiveEvent(access)
      requireCoordinator(access)
      const task = await lockTask(tx, eventId, taskId)
      assertCurrent(task, input.expectedRevision)
      const transition = reissueTransition(task.status)
      if (!transition.ok) throw new DomainError('INVALID_TRANSITION', transition.reason)
      const recipient = input.assigneeUserId ?? task.assigneeUserId
      if (!recipient)
        throw new DomainError('INVALID_INPUT', 'Choose who receives the reissued task', { field: 'assignee' })
      if (!(await activeMember(tx, eventId, recipient))) {
        throw new DomainError('INVALID_INPUT', 'The recipient is not an active member of this event', {
          field: 'assignee',
        })
      }
      const current = revisionToInstruction(await loadRevision(tx, taskId, task.currentRevision))
      const next: Instruction = { ...current, assigneeUserId: recipient }
      const changes = diffInstructions(current, next)
      return writeRevision(
        tx,
        core,
        access.event,
        actor,
        task,
        next,
        changes,
        'reissued',
        input.telegram ?? null,
        'reissue',
        'pending',
      )
    },
  )
}

export async function reopenTask(
  core: Core,
  actor: Actor,
  eventId: string,
  taskId: string,
  input: {
    expectedRevision: number
    assigneeUserId: string
    instruction: InstructionInput
    mutationId: string
  },
) {
  const instruction = validateInstruction(input.instruction)
  return runEventMutation(
    core,
    eventId,
    actor,
    'reopen',
    input.mutationId,
    { taskId, ...input, instruction },
    async (tx, access) => {
      requireActiveEvent(access)
      requireCoordinator(access)
      const original = await lockTask(tx, eventId, taskId)
      assertCurrent(original, input.expectedRevision)
      if (!isTerminal(original.status))
        throw new DomainError('INVALID_TRANSITION', 'Only completed or cancelled tasks can be reopened')
      return insertTask(tx, core, access.event, actor, input.assigneeUserId, instruction, null, original.id)
    },
  )
}

// ---------------------------------------------------------------------------------------------- handoff

export async function proposeHandoff(
  core: Core,
  actor: Actor,
  eventId: string,
  taskId: string,
  input: { expectedRevision: number; toUserId: string; mutationId: string; telegram?: TelegramSource | null },
) {
  return runEventMutation(
    core,
    eventId,
    actor,
    'handoff:propose',
    input.mutationId,
    { taskId, ...input, telegram: null },
    async (tx, access) => {
      requireActiveEvent(access)
      requireCoordinator(access)
      const task = await lockTask(tx, eventId, taskId)
      assertCurrent(task, input.expectedRevision)
      if (!canProposeHandoff(task.status))
        throw new DomainError('INVALID_TRANSITION', `Cannot hand off a ${task.status} task`)
      if (task.assigneeUserId === input.toUserId)
        throw new DomainError('INVALID_INPUT', 'The recipient already owns this task')
      if (!(await activeMember(tx, eventId, input.toUserId))) {
        throw new DomainError('INVALID_INPUT', 'The recipient is not an active member of this event')
      }
      const [pending] = await tx
        .select({ id: handoffOffers.id })
        .from(handoffOffers)
        .where(and(eq(handoffOffers.taskId, taskId), eq(handoffOffers.status, 'pending')))
      if (pending)
        throw new DomainError('INVALID_TRANSITION', 'A handoff offer is already pending for this task')
      const revision = await loadRevision(tx, taskId, task.currentRevision)
      const proposed: Instruction = { ...revisionToInstruction(revision), assigneeUserId: input.toUserId }
      const now = core.now()
      const expiresAt = minutesFrom(now, access.event.handoffExpiryMinutes)
      const [offer] = await tx
        .insert(handoffOffers)
        .values({
          taskId,
          expectedRevision: task.currentRevision,
          fromUserId: task.assigneeUserId,
          toUserId: input.toUserId,
          proposedSnapshotHash: sha256(JSON.stringify(canonicalInstruction(proposed))),
          proposedBy: actor.userId,
          expiresAt,
        })
        .returning()
      await scheduleJob(tx, {
        kind: 'handoff_expiry',
        idempotencyKey: `handoff_expiry:${offer!.id}`,
        scheduledAt: expiresAt,
        payload: { offerId: offer!.id, eventId, taskId },
      })
      const journal = await appendDomainEvent(tx, {
        eventId,
        type: 'handoff.offered',
        taskId,
        revision: task.currentRevision,
        actorUserId: actor.userId,
        source: actor.source,
        audience: [task.assigneeUserId, input.toUserId].filter((v): v is string => Boolean(v)),
        payload: { offerId: offer!.id, toUserId: input.toUserId, expiresAt: expiresAt.toISOString() },
      })
      const msg = await messageTask(tx, access.event, task, revision)
      const fromLabel = (await labelFor(tx, eventId, task.assigneeUserId)) ?? 'Unassigned'
      const toLabel = (await labelFor(tx, eventId, input.toUserId)) ?? 'recipient'
      const effectIds = await emitTelegram(tx, core, access.event, task, {
        kind: 'handoff_offer',
        text: formatHandoffOffer(msg, fromLabel, toLabel, access.event.handoffExpiryMinutes),
        domainEventId: journal.id,
        revision: task.currentRevision,
        replyTo: input.telegram ? { messageId: input.telegram.messageId } : threadAnchor(task),
        buttons: [
          {
            text: 'Accept transfer',
            operation: 'handoff_accept',
            actorUserId: input.toUserId,
            offerId: offer!.id,
            ttlMinutes: access.event.handoffExpiryMinutes,
          },
          {
            text: 'Decline',
            operation: 'handoff_decline',
            actorUserId: input.toUserId,
            offerId: offer!.id,
            ttlMinutes: access.event.handoffExpiryMinutes,
          },
        ],
        uniqueSuffix: offer!.id,
      })
      return { taskId, appliedRevision: task.currentRevision, action: 'handoff:propose', effectIds }
    },
  )
}

export async function respondToHandoff(
  core: Core,
  actor: Actor,
  eventId: string,
  taskId: string,
  offerId: string,
  input: { decision: 'accept' | 'decline' | 'cancel'; expectedRevision: number; mutationId: string },
) {
  return runEventMutation(
    core,
    eventId,
    actor,
    `handoff:${input.decision}`,
    input.mutationId,
    { taskId, offerId, ...input },
    async (tx, access) => {
      requireActiveEvent(access)
      const task = await lockTask(tx, eventId, taskId)
      const [offer] = await tx
        .select()
        .from(handoffOffers)
        .where(and(eq(handoffOffers.id, offerId), eq(handoffOffers.taskId, taskId)))
        .for('update')
      if (!offer) throw new DomainError('NOT_FOUND', 'Handoff offer not found')
      if (input.decision === 'cancel') requireCoordinator(access)
      else if (offer.toUserId !== actor.userId)
        throw new DomainError('FORBIDDEN', 'This offer is for someone else')
      if (offer.status !== 'pending')
        throw new DomainError('OFFER_EXPIRED', `This offer is already ${offer.status}`)
      const now = core.now()
      if (offer.expiresAt <= now) {
        await tx
          .update(handoffOffers)
          .set({ status: 'expired', resolvedAt: now })
          .where(eq(handoffOffers.id, offerId))
        throw new DomainError('OFFER_EXPIRED', 'This offer expired')
      }
      assertCurrent(task, input.expectedRevision)
      if (offer.expectedRevision !== task.currentRevision)
        throw new DomainError('OFFER_EXPIRED', 'The task changed after this offer was made')
      const toLabel = (await labelFor(tx, eventId, offer.toUserId)) ?? 'recipient'
      if (input.decision !== 'accept') {
        const status = input.decision === 'decline' ? 'declined' : 'cancelled'
        await tx.update(handoffOffers).set({ status, resolvedAt: now }).where(eq(handoffOffers.id, offerId))
        await cancelJobsByPrefix(tx, `handoff_expiry:${offerId}`, status)
        const journal = await appendDomainEvent(tx, {
          eventId,
          type: `handoff.${status}`,
          taskId,
          revision: task.currentRevision,
          actorUserId: actor.userId,
          source: actor.source,
          audience: [offer.toUserId, offer.fromUserId].filter((v): v is string => Boolean(v)),
          payload: { offerId },
        })
        const msg = await messageTask(
          tx,
          access.event,
          task,
          await loadRevision(tx, taskId, task.currentRevision),
        )
        const effectIds = await emitTelegram(tx, core, access.event, task, {
          kind: 'handoff_closed',
          text: formatHandoffClosed(msg, toLabel, status),
          domainEventId: journal.id,
          revision: task.currentRevision,
          replyTo: threadAnchor(task),
          uniqueSuffix: `${offerId}:${status}`,
        })
        return {
          taskId,
          appliedRevision: task.currentRevision,
          action: `handoff:${input.decision}`,
          effectIds,
        }
      }
      const current = revisionToInstruction(await loadRevision(tx, taskId, task.currentRevision))
      const next: Instruction = { ...current, assigneeUserId: offer.toUserId }
      if (sha256(JSON.stringify(canonicalInstruction(next))) !== offer.proposedSnapshotHash) {
        throw new DomainError('OFFER_EXPIRED', 'The task changed after this offer was made')
      }
      const nextRevision = task.currentRevision + 1
      const changes = diffInstructions(current, next)
      const [revision] = await tx
        .insert(taskRevisions)
        .values({
          taskId,
          revision: nextRevision,
          action: next.action,
          location: next.location,
          dueAt: next.dueAt ? new Date(next.dueAt) : null,
          priority: next.priority,
          note: next.note,
          assigneeUserId: offer.toUserId,
          normalizedHash: offer.proposedSnapshotHash,
          sourceKind: actor.source,
          actorUserId: actor.userId,
          changeReason: 'handoff accepted',
          changedFields: changes,
        })
        .returning()
      await tx.insert(acknowledgements).values({
        eventId,
        taskId,
        revision: nextRevision,
        actorUserId: actor.userId,
        source: actor.source,
        action: 'accept',
        mutationId: input.mutationId,
      })
      await tx
        .update(tasks)
        .set({
          currentRevision: nextRevision,
          assigneeUserId: offer.toUserId,
          acceptedRevision: nextRevision,
          lastAcceptedRevision: nextRevision,
          status: 'accepted',
          updatedAt: now,
          statusChangedAt: now,
        })
        .where(eq(tasks.id, taskId))
      await tx
        .update(handoffOffers)
        .set({ status: 'accepted', resolvedAt: now })
        .where(eq(handoffOffers.id, offerId))
      await cancelJobsByPrefix(tx, `handoff_expiry:${offerId}`, 'accepted')
      await cancelReminders(tx, taskId, 'handoff accepted')
      const journal = await appendDomainEvent(tx, {
        eventId,
        type: 'handoff.accepted',
        taskId,
        revision: nextRevision,
        actorUserId: actor.userId,
        source: actor.source,
        audience: [offer.toUserId, offer.fromUserId].filter((v): v is string => Boolean(v)),
        payload: { offerId, fromUserId: offer.fromUserId, changes },
      })
      const updatedTask = { ...task, currentRevision: nextRevision, assigneeUserId: offer.toUserId }
      const msg = await messageTask(tx, access.event, updatedTask, revision!)
      const fromLabel = (await labelFor(tx, eventId, offer.fromUserId)) ?? 'previous owner'
      const effectIds = await emitTelegram(tx, core, access.event, updatedTask, {
        kind: 'handoff_accepted',
        text: formatHandoffAccepted(msg, fromLabel, toLabel),
        domainEventId: journal.id,
        revision: nextRevision,
        replyTo: threadAnchor(task),
        uniqueSuffix: offerId,
      })
      return { taskId, appliedRevision: nextRevision, action: 'handoff:accept', effectIds }
    },
  )
}

export async function requestHandoff(
  core: Core,
  actor: Actor,
  eventId: string,
  taskId: string,
  input: { expectedRevision: number; reason: string | null; mutationId: string },
) {
  return runEventMutation(
    core,
    eventId,
    actor,
    'handoff:request',
    input.mutationId,
    { taskId, ...input },
    async (tx, access) => {
      requireActiveEvent(access)
      const task = await lockTask(tx, eventId, taskId)
      if (task.assigneeUserId !== actor.userId)
        throw new DomainError('NOT_ASSIGNEE', 'This task is assigned to someone else')
      assertCurrent(task, input.expectedRevision)
      if (!canProposeHandoff(task.status))
        throw new DomainError('INVALID_TRANSITION', `Cannot request a handoff for a ${task.status} task`)
      const reason = optionalNote('Reason', input.reason, LIMITS.declineReason)
      await tx.insert(taskUpdates).values({
        taskId,
        revision: task.currentRevision,
        actorUserId: actor.userId,
        kind: 'handoff_request',
        note: reason,
        inputSource: actor.source,
      })
      const journal = await appendDomainEvent(tx, {
        eventId,
        type: 'handoff.requested',
        taskId,
        revision: task.currentRevision,
        actorUserId: actor.userId,
        source: actor.source,
        audience: [actor.userId],
        payload: { reason },
      })
      const msg = await messageTask(
        tx,
        access.event,
        task,
        await loadRevision(tx, taskId, task.currentRevision),
      )
      const effectIds = await emitTelegram(tx, core, access.event, task, {
        kind: 'handoff_request',
        text: formatHandoffRequest(msg, (await labelFor(tx, eventId, actor.userId)) ?? 'Staff', reason),
        domainEventId: journal.id,
        revision: task.currentRevision,
        replyTo: threadAnchor(task),
        uniqueSuffix: input.mutationId,
      })
      return { taskId, appliedRevision: task.currentRevision, action: 'handoff:request', effectIds }
    },
  )
}

/** Worker entry: closes an offer whose time ran out, if it is still pending. */
export async function expireHandoffOffer(core: Core, offerId: string): Promise<boolean> {
  return core.db.transaction(async (tx) => {
    const [offer] = await tx.select().from(handoffOffers).where(eq(handoffOffers.id, offerId)).for('update')
    if (offer?.status !== 'pending') return false
    const now = core.now()
    if (offer.expiresAt > now) return false
    const [task] = await tx.select().from(tasks).where(eq(tasks.id, offer.taskId))
    const [event] = await tx.select().from(events).where(eq(events.id, task!.eventId))
    await tx
      .update(handoffOffers)
      .set({ status: 'expired', resolvedAt: now })
      .where(eq(handoffOffers.id, offerId))
    const journal = await appendDomainEvent(tx, {
      eventId: event!.id,
      type: 'handoff.expired',
      taskId: task!.id,
      revision: task!.currentRevision,
      source: 'system',
      audience: [offer.toUserId, offer.fromUserId].filter((v): v is string => Boolean(v)),
      payload: { offerId },
    })
    const msg = await messageTask(tx, event!, task!, await loadRevision(tx, task!.id, task!.currentRevision))
    await emitTelegram(tx, core, event!, task!, {
      kind: 'handoff_closed',
      text: formatHandoffClosed(
        msg,
        (await labelFor(tx, event!.id, offer.toUserId)) ?? 'recipient',
        'expired',
      ),
      domainEventId: journal.id,
      revision: task!.currentRevision,
      replyTo: threadAnchor(task!),
      uniqueSuffix: `${offerId}:expired`,
    })
    return true
  })
}
