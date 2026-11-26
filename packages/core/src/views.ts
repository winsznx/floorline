import { type Executor, schema } from '@floorline/db'
import {
  type AllowedAction,
  allowedActions,
  DomainError,
  diffInstructions,
  type FieldChange,
  formatTaskReference,
  isActionableForWearer,
  type Priority,
  sortQueue,
  type TaskStatus,
} from '@floorline/domain'
import { and, asc, desc, eq, gt, ilike, inArray, lt, or, type SQL, sql } from 'drizzle-orm'
import { type EventAccess, resolveEventAccess } from './access'
import type { Core } from './context'
import { revisionToInstruction } from './tasks'

const {
  tasks,
  taskRevisions,
  acknowledgements,
  taskUpdates,
  handoffOffers,
  eventMembers,
  outbox,
  domainEvents,
  deliveryAttempts,
} = schema

export type DeliveryState = 'none' | 'pending' | 'sent' | 'failed' | 'unknown' | 'blocked'

export interface InstructionView {
  action: string
  location: string | null
  dueAt: string | null
  priority: Priority
  note: string | null
}

export interface TaskView {
  id: string
  reference: string
  eventId: string
  status: TaskStatus
  currentRevision: number
  acceptedRevision: number | null
  lastAcceptedRevision: number | null
  assignee: { id: string; label: string } | null
  instruction: InstructionView
  change: {
    fromRevision: number
    toRevision: number
    baseline: 'last_accepted' | 'previous'
    fields: FieldChange[]
  } | null
  delivery: { state: DeliveryState; kind: string | null; effectId: string | null }
  attention: { overdue: boolean; requiresConfirmation: boolean }
  offer: {
    id: string
    toUserId: string
    toLabel: string
    fromLabel: string | null
    expiresAt: string
    expectedRevision: number
  } | null
  allowedActions: AllowedAction[]
  createdAt: string
  updatedAt: string
  statusChangedAt: string
}

export interface TaskDetail extends TaskView {
  revisions: {
    revision: number
    instruction: InstructionView
    assignee: string | null
    changedFields: FieldChange[]
    actor: string
    source: string
    reason: string | null
    createdAt: string
  }[]
  acknowledgements: {
    revision: number
    action: string
    actor: string
    source: string
    reason: string | null
    createdAt: string
  }[]
  updates: {
    revision: number
    kind: string
    note: string | null
    actor: string
    source: string
    createdAt: string
  }[]
  deliveries: {
    id: string
    kind: string
    revision: number | null
    status: string
    attempts: number
    providerMessageId: string | null
    uncertaintyReason: string | null
    lastErrorCode: string | null
    resolution: string | null
    createdAt: string
    sentAt: string | null
  }[]
  offers: { id: string; to: string; status: string; expiresAt: string; createdAt: string }[]
}

type TaskRow = typeof tasks.$inferSelect

function deliveryState(status: string | undefined): DeliveryState {
  switch (status) {
    case undefined:
      return 'none'
    case 'sent':
      return 'sent'
    case 'failed':
      return 'failed'
    case 'unknown':
      return 'unknown'
    case 'blocked':
    case 'cancelled':
      return 'blocked'
    default:
      return 'pending'
  }
}

async function labels(db: Executor, eventId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ userId: eventMembers.userId, label: eventMembers.displayLabel })
    .from(eventMembers)
    .where(eq(eventMembers.eventId, eventId))
  return new Map(rows.map((r) => [r.userId, r.label]))
}

async function buildViews(
  db: Executor,
  core: Core,
  access: EventAccess,
  viewerId: string,
  rows: TaskRow[],
): Promise<TaskView[]> {
  if (rows.length === 0) return []
  const ids = rows.map((r) => r.id)
  const revisionRows = await db.select().from(taskRevisions).where(inArray(taskRevisions.taskId, ids))
  const byTask = new Map<string, Map<number, typeof taskRevisions.$inferSelect>>()
  for (const row of revisionRows) {
    const map = byTask.get(row.taskId) ?? new Map<number, typeof taskRevisions.$inferSelect>()
    map.set(row.revision, row)
    byTask.set(row.taskId, map)
  }
  const latestEffects = await db
    .selectDistinctOn([outbox.taskId], {
      taskId: outbox.taskId,
      id: outbox.id,
      kind: outbox.kind,
      status: outbox.status,
      revision: outbox.revision,
    })
    .from(outbox)
    .where(inArray(outbox.taskId, ids))
    .orderBy(outbox.taskId, desc(outbox.createdAt))
  const effectByTask = new Map(latestEffects.map((e) => [e.taskId, e]))
  const offers = await db
    .select()
    .from(handoffOffers)
    .where(and(inArray(handoffOffers.taskId, ids), eq(handoffOffers.status, 'pending')))
  const offerByTask = new Map(offers.map((o) => [o.taskId, o]))
  const labelMap = await labels(db, access.event.id)
  const now = core.now().getTime()
  const eventActive = access.event.status === 'active'

  return rows.map((task) => {
    const revisions = byTask.get(task.id)!
    const current = revisions.get(task.currentRevision)!
    const instruction = revisionToInstruction(current)
    const baselineRevision =
      task.status === 'reconfirm' && task.lastAcceptedRevision !== null
        ? task.lastAcceptedRevision
        : task.currentRevision > 1 && task.acceptedRevision === null && task.status !== 'declined'
          ? task.currentRevision - 1
          : null
    let change: TaskView['change'] = null
    if (baselineRevision !== null && baselineRevision !== task.currentRevision) {
      const base = revisions.get(baselineRevision)
      if (base) {
        change = {
          fromRevision: baselineRevision,
          toRevision: task.currentRevision,
          baseline: baselineRevision === task.lastAcceptedRevision ? 'last_accepted' : 'previous',
          fields: diffInstructions(revisionToInstruction(base), instruction).map((f) =>
            f.field === 'assignee'
              ? {
                  ...f,
                  before: f.before ? (labelMap.get(f.before) ?? 'Former member') : null,
                  after: f.after ? (labelMap.get(f.after) ?? 'Former member') : null,
                }
              : f,
          ),
        }
      }
    }
    const effect = effectByTask.get(task.id)
    const offer = offerByTask.get(task.id)
    const visibleOffer = offer && offer.expiresAt.getTime() > now ? offer : null
    return {
      id: task.id,
      reference: formatTaskReference(task.taskNumber),
      eventId: task.eventId,
      status: task.status,
      currentRevision: task.currentRevision,
      acceptedRevision: task.acceptedRevision,
      lastAcceptedRevision: task.lastAcceptedRevision,
      assignee: task.assigneeUserId
        ? { id: task.assigneeUserId, label: labelMap.get(task.assigneeUserId) ?? 'Former member' }
        : null,
      instruction: {
        action: instruction.action,
        location: instruction.location,
        dueAt: instruction.dueAt,
        priority: instruction.priority,
        note: instruction.note,
      },
      change,
      delivery: {
        state: deliveryState(effect?.status),
        kind: effect?.kind ?? null,
        effectId: effect?.id ?? null,
      },
      attention: {
        overdue: Boolean(
          instruction.dueAt &&
            Date.parse(instruction.dueAt) < now &&
            !['completed', 'cancelled'].includes(task.status),
        ),
        requiresConfirmation: task.status === 'pending' || task.status === 'reconfirm',
      },
      offer: visibleOffer
        ? {
            id: visibleOffer.id,
            toUserId: visibleOffer.toUserId,
            toLabel: labelMap.get(visibleOffer.toUserId) ?? 'recipient',
            fromLabel: visibleOffer.fromUserId ? (labelMap.get(visibleOffer.fromUserId) ?? null) : null,
            expiresAt: visibleOffer.expiresAt.toISOString(),
            expectedRevision: visibleOffer.expectedRevision,
          }
        : null,
      allowedActions: allowedActions({
        status: task.status,
        isAssignee: task.assigneeUserId === viewerId,
        isCoordinator: access.isCoordinator,
        hasPendingOfferForViewer: visibleOffer?.toUserId === viewerId,
        eventActive,
      }),
      createdAt: task.createdAt.toISOString(),
      updatedAt: task.updatedAt.toISOString(),
      statusChangedAt: task.statusChangedAt.toISOString(),
    }
  })
}

/** Staff may only see tasks assigned to them or offered to them. Coordinators and org owners see the event. */
async function visibleTaskFilter(
  db: Executor,
  access: EventAccess,
  viewerId: string,
): Promise<SQL | undefined> {
  if (access.canAdminister) return undefined
  const offered = db
    .select({ taskId: handoffOffers.taskId })
    .from(handoffOffers)
    .where(and(eq(handoffOffers.toUserId, viewerId), eq(handoffOffers.status, 'pending')))
  return or(eq(tasks.assigneeUserId, viewerId), inArray(tasks.id, offered))
}

export async function getTaskView(
  core: Core,
  viewerId: string,
  eventId: string,
  taskId: string,
  db: Executor = core.db,
) {
  const access = await resolveEventAccess(db, eventId, viewerId)
  const filter = await visibleTaskFilter(db, access, viewerId)
  const [row] = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.eventId, eventId), filter))
  if (!row) throw new DomainError('TASK_NOT_FOUND', 'Task not found')
  const [view] = await buildViews(db, core, access, viewerId, [row])
  return view!
}

export async function getTaskDetail(
  core: Core,
  viewerId: string,
  eventId: string,
  taskId: string,
): Promise<TaskDetail> {
  const view = await getTaskView(core, viewerId, eventId, taskId)
  const db = core.db
  const labelMap = await labels(db, eventId)
  const label = (id: string | null) => (id ? (labelMap.get(id) ?? 'Former member') : 'System')
  const revisions = await db
    .select()
    .from(taskRevisions)
    .where(eq(taskRevisions.taskId, taskId))
    .orderBy(asc(taskRevisions.revision))
  const acks = await db
    .select()
    .from(acknowledgements)
    .where(eq(acknowledgements.taskId, taskId))
    .orderBy(asc(acknowledgements.createdAt))
  const updates = await db
    .select()
    .from(taskUpdates)
    .where(eq(taskUpdates.taskId, taskId))
    .orderBy(asc(taskUpdates.createdAt))
  const access = await resolveEventAccess(db, eventId, viewerId)
  const effects = access.canAdminister
    ? await db.select().from(outbox).where(eq(outbox.taskId, taskId)).orderBy(asc(outbox.createdAt))
    : []
  const offers = await db
    .select()
    .from(handoffOffers)
    .where(eq(handoffOffers.taskId, taskId))
    .orderBy(asc(handoffOffers.createdAt))
  return {
    ...view,
    revisions: revisions.map((r) => {
      const i = revisionToInstruction(r)
      return {
        revision: r.revision,
        instruction: {
          action: i.action,
          location: i.location,
          dueAt: i.dueAt,
          priority: i.priority,
          note: i.note,
        },
        assignee: r.assigneeUserId ? label(r.assigneeUserId) : null,
        changedFields: (r.changedFields as FieldChange[]).map((f) =>
          f.field === 'assignee'
            ? { ...f, before: f.before ? label(f.before) : null, after: f.after ? label(f.after) : null }
            : f,
        ),
        actor: label(r.actorUserId),
        source: r.sourceKind,
        reason: r.changeReason,
        createdAt: r.createdAt.toISOString(),
      }
    }),
    acknowledgements: acks.map((a) => ({
      revision: a.revision,
      action: a.action,
      actor: label(a.actorUserId),
      source: a.source,
      reason: a.reason,
      createdAt: a.createdAt.toISOString(),
    })),
    updates: updates.map((u) => ({
      revision: u.revision,
      kind: u.kind,
      note: u.note,
      actor: label(u.actorUserId),
      source: u.inputSource,
      createdAt: u.createdAt.toISOString(),
    })),
    deliveries: effects.map((e) => ({
      id: e.id,
      kind: e.kind,
      revision: e.revision,
      status: e.status,
      attempts: e.attemptCount,
      providerMessageId: e.providerMessageId,
      uncertaintyReason: e.uncertaintyReason,
      lastErrorCode: e.lastErrorCode,
      resolution: e.resolution,
      createdAt: e.createdAt.toISOString(),
      sentAt: e.sentAt?.toISOString() ?? null,
    })),
    offers: offers.map((o) => ({
      id: o.id,
      to: label(o.toUserId),
      status: o.status,
      expiresAt: o.expiresAt.toISOString(),
      createdAt: o.createdAt.toISOString(),
    })),
  }
}

export interface TaskListQuery {
  status?: TaskStatus[]
  assigneeUserId?: string
  query?: string
  needsConfirmation?: boolean
  overdue?: boolean
  priority?: Priority
  cursor?: string | null
  limit?: number
}

export async function listTasks(core: Core, viewerId: string, eventId: string, q: TaskListQuery) {
  const db = core.db
  const access = await resolveEventAccess(db, eventId, viewerId)
  const limit = Math.min(Math.max(q.limit ?? 25, 1), 100)
  const conditions: (SQL | undefined)[] = [
    eq(tasks.eventId, eventId),
    await visibleTaskFilter(db, access, viewerId),
  ]
  if (q.status && q.status.length > 0) conditions.push(inArray(tasks.status, q.status))
  if (q.assigneeUserId) conditions.push(eq(tasks.assigneeUserId, q.assigneeUserId))
  if (q.needsConfirmation) conditions.push(inArray(tasks.status, ['pending', 'reconfirm']))
  if (q.query) {
    const term = q.query.trim()
    const refNumber = /^FL-?(\d+)$/i.exec(term)?.[1]
    const matching = db
      .select({ taskId: taskRevisions.taskId })
      .from(taskRevisions)
      .innerJoin(
        tasks,
        and(eq(tasks.id, taskRevisions.taskId), eq(tasks.currentRevision, taskRevisions.revision)),
      )
      .where(
        or(
          ilike(taskRevisions.action, `%${escapeLike(term)}%`),
          ilike(taskRevisions.location, `%${escapeLike(term)}%`),
        ),
      )
    const byAssignee = db
      .select({ userId: eventMembers.userId })
      .from(eventMembers)
      .where(
        and(eq(eventMembers.eventId, eventId), ilike(eventMembers.displayLabel, `%${escapeLike(term)}%`)),
      )
    conditions.push(
      or(
        inArray(tasks.id, matching),
        inArray(tasks.assigneeUserId, byAssignee),
        refNumber ? eq(tasks.taskNumber, Number(refNumber)) : undefined,
      ),
    )
  }
  if (q.priority || q.overdue) {
    const current = db
      .select({ taskId: taskRevisions.taskId })
      .from(taskRevisions)
      .innerJoin(
        tasks,
        and(eq(tasks.id, taskRevisions.taskId), eq(tasks.currentRevision, taskRevisions.revision)),
      )
      .where(
        and(
          q.priority ? eq(taskRevisions.priority, q.priority) : undefined,
          q.overdue ? lt(taskRevisions.dueAt, core.now()) : undefined,
        ),
      )
    conditions.push(inArray(tasks.id, current))
    if (q.overdue) conditions.push(sql`${tasks.status} not in ('completed','cancelled')`)
  }
  if (q.cursor) {
    const [updatedAt, id] = decodeCursor(q.cursor)
    conditions.push(or(lt(tasks.updatedAt, updatedAt), and(eq(tasks.updatedAt, updatedAt), lt(tasks.id, id))))
  }
  const rows = await db
    .select()
    .from(tasks)
    .where(and(...conditions))
    .orderBy(desc(tasks.updatedAt), desc(tasks.id))
    .limit(limit + 1)
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return {
    items: await buildViews(db, core, access, viewerId, page),
    nextCursor: rows.length > limit && last ? encodeCursor(last.updatedAt, last.id) : null,
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`)
}

function encodeCursor(updatedAt: Date, id: string): string {
  return Buffer.from(JSON.stringify([updatedAt.toISOString(), id])).toString('base64url')
}

function decodeCursor(cursor: string): [Date, string] {
  try {
    const [iso, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as [string, string]
    const date = new Date(iso)
    if (Number.isNaN(date.getTime()) || typeof id !== 'string') throw new Error('bad cursor')
    return [date, id]
  } catch {
    throw new DomainError('INVALID_INPUT', 'Invalid cursor')
  }
}

export async function currentSequence(db: Executor, eventId: string): Promise<number> {
  const [row] = await db
    .select({ seq: sql<number>`coalesce(max(${domainEvents.sequence}), 0)` })
    .from(domainEvents)
    .where(eq(domainEvents.eventId, eventId))
  return Number(row?.seq ?? 0)
}

/** Wearer queue: actionable tasks assigned to the viewer plus offers made to them, in confirmation-first order. */
export async function getQueue(core: Core, viewerId: string, eventId: string) {
  const db = core.db
  const asOfSequence = await currentSequence(db, eventId)
  const access = await resolveEventAccess(db, eventId, viewerId)
  if (!access.member) throw new DomainError('FORBIDDEN', 'You are not a member of this event')
  const offered = db
    .select({ taskId: handoffOffers.taskId })
    .from(handoffOffers)
    .where(
      and(
        eq(handoffOffers.toUserId, viewerId),
        eq(handoffOffers.status, 'pending'),
        gt(handoffOffers.expiresAt, core.now()),
      ),
    )
  const rows = await db
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.eventId, eventId),
        or(
          and(
            eq(tasks.assigneeUserId, viewerId),
            inArray(tasks.status, ['pending', 'reconfirm', 'accepted', 'in_progress']),
          ),
          inArray(tasks.id, offered),
        ),
      ),
    )
  const views = await buildViews(db, core, access, viewerId, rows)
  const ordered = sortQueue(
    views.map((v) => ({
      ...v,
      taskId: v.id,
      priority: v.instruction.priority,
      dueAt: v.instruction.dueAt,
      hasOffer: v.offer?.toUserId === viewerId,
    })),
  )
  return {
    asOfSequence,
    event: {
      id: access.event.id,
      name: access.event.name,
      status: access.event.status,
      timezone: access.event.timezone,
    },
    items: ordered.filter((v) => isActionableForWearer(v.status) || v.hasOffer),
  }
}

/**
 * Changes after `afterSequence` that this viewer may see. Hidden events leave gaps; the returned watermark
 * covers them so clients never wait for numbers they are not allowed to receive.
 */
export async function getSync(core: Core, viewerId: string, eventId: string, afterSequence: number) {
  const db = core.db
  const access = await resolveEventAccess(db, eventId, viewerId)
  const rows = await db
    .select({
      sequence: domainEvents.sequence,
      type: domainEvents.type,
      taskId: domainEvents.taskId,
      revision: domainEvents.revision,
      audience: domainEvents.audience,
      createdAt: domainEvents.createdAt,
    })
    .from(domainEvents)
    .where(and(eq(domainEvents.eventId, eventId), gt(domainEvents.sequence, afterSequence)))
    .orderBy(asc(domainEvents.sequence))
    .limit(501)
  const truncated = rows.length > 500
  const page = rows.slice(0, 500)
  const visible = page.filter((r) => access.canAdminister || (r.audience ?? []).includes(viewerId))
  const watermark = page.at(-1)?.sequence ?? afterSequence
  return {
    snapshotRequired: truncated,
    watermark: Number(watermark),
    changes: visible.map((r) => ({
      sequence: Number(r.sequence),
      type: r.type,
      taskId: r.taskId,
      revision: r.revision,
      occurredAt: r.createdAt.toISOString(),
    })),
  }
}

export async function getActivity(
  core: Core,
  viewerId: string,
  eventId: string,
  cursor: number | null,
  limit = 50,
) {
  const db = core.db
  const access = await resolveEventAccess(db, eventId, viewerId)
  if (!access.canAdminister) throw new DomainError('FORBIDDEN', 'Only coordinators can view event activity')
  const labelMap = await labels(db, eventId)
  const rows = await db
    .select({ e: domainEvents, number: tasks.taskNumber })
    .from(domainEvents)
    .leftJoin(tasks, eq(tasks.id, domainEvents.taskId))
    .where(and(eq(domainEvents.eventId, eventId), cursor ? lt(domainEvents.sequence, cursor) : undefined))
    .orderBy(desc(domainEvents.sequence))
    .limit(Math.min(limit, 100) + 1)
  const page = rows.slice(0, limit)
  return {
    items: page.map(({ e, number }) => ({
      sequence: Number(e.sequence),
      type: e.type,
      reference: number ? formatTaskReference(number) : null,
      taskId: e.taskId,
      revision: e.revision,
      actor: e.actorUserId ? (labelMap.get(e.actorUserId) ?? 'Former member') : 'System',
      source: e.source,
      occurredAt: e.createdAt.toISOString(),
    })),
    nextCursor: rows.length > limit ? Number(page.at(-1)!.e.sequence) : null,
  }
}

export async function getOverview(core: Core, viewerId: string, eventId: string) {
  const db = core.db
  const access = await resolveEventAccess(db, eventId, viewerId)
  if (!access.canAdminister) throw new DomainError('FORBIDDEN', 'Only coordinators can view the overview')
  const counts = await db
    .select({ status: tasks.status, count: sql<number>`count(*)::int` })
    .from(tasks)
    .where(eq(tasks.eventId, eventId))
    .groupBy(tasks.status)
  const overdueRows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(tasks)
    .innerJoin(
      taskRevisions,
      and(eq(taskRevisions.taskId, tasks.id), eq(taskRevisions.revision, tasks.currentRevision)),
    )
    .where(
      and(
        eq(tasks.eventId, eventId),
        lt(taskRevisions.dueAt, core.now()),
        sql`${tasks.status} not in ('completed','cancelled')`,
      ),
    )
  const deliveryIssues = await db
    .select({ status: outbox.status, count: sql<number>`count(*)::int` })
    .from(outbox)
    .where(and(eq(outbox.eventId, eventId), inArray(outbox.status, ['failed', 'unknown', 'blocked'])))
    .groupBy(outbox.status)
  const byStatus = Object.fromEntries(counts.map((c) => [c.status, Number(c.count)])) as Partial<
    Record<TaskStatus, number>
  >
  return {
    asOfSequence: await currentSequence(db, eventId),
    counts: {
      awaitingConfirmation: (byStatus.pending ?? 0) + (byStatus.reconfirm ?? 0),
      needsReconfirmation: byStatus.reconfirm ?? 0,
      accepted: byStatus.accepted ?? 0,
      inProgress: byStatus.in_progress ?? 0,
      declined: byStatus.declined ?? 0,
      completed: byStatus.completed ?? 0,
      cancelled: byStatus.cancelled ?? 0,
      unassigned: byStatus.unassigned ?? 0,
      overdue: Number(overdueRows[0]?.count ?? 0),
    },
    deliveryIssues: Object.fromEntries(deliveryIssues.map((d) => [d.status, Number(d.count)])),
  }
}

export async function getDeliveryAttempts(db: Executor, outboxId: string) {
  return db
    .select()
    .from(deliveryAttempts)
    .where(eq(deliveryAttempts.outboxId, outboxId))
    .orderBy(asc(deliveryAttempts.attemptNo))
}
