import { type Executor, schema } from '@floorline/db'
import {
  DomainError,
  formatStatus,
  formatTaskReference,
  HELP_TEXT,
  type InstructionFieldInput,
  type InstructionPatch,
  type ParsedCommand,
  parseCommand,
  resolveDue,
  STATUS_LABEL,
} from '@floorline/domain'
import {
  type TelegramClient,
  TelegramError,
  type TgCallbackQuery,
  type TgMessage,
  type TgUpdate,
  type TgUser,
} from '@floorline/telegram'
import { and, desc, eq, gt, inArray, isNull } from 'drizzle-orm'
import { resolveEventAccess } from './access'
import { claimLoginChallenge, decideLoginChallenge } from './auth'
import type { Actor, Core, TelegramSource } from './context'
import { minutesFrom } from './context'
import { humanCode } from './crypto'
import { cancelInstructionDraft, confirmInstructionDraft, createInstructionDraft } from './drafts'
import { appendDomainEvent, enqueueTelegram } from './journal'
import {
  acceptInvitation,
  audit,
  findUserByTelegramId,
  resolveMemberReference,
  upsertTelegramUser,
} from './organisations'
import {
  cancelTask,
  createTask,
  loadRevision,
  performAssigneeAction,
  proposeHandoff,
  reissueTask,
  respondToHandoff,
  reviseTask,
  revisionToInstruction,
} from './tasks'

const {
  telegramBindings,
  telegramUpdates,
  authChallenges,
  actionTokens,
  tasks,
  events,
  eventMembers,
  telegramSourceState,
} = schema

export type BindingRow = typeof telegramBindings.$inferSelect

const UPDATE_TTL_HOURS = 24

/** Minimal normalised copy of an update. Unaddressed group text is never stored (privacy mode should not deliver it). */
export function normaliseUpdate(
  update: TgUpdate,
  botUsername: string,
): { kind: string; chatId: string | null; payload: Record<string, unknown> } {
  const message = update.message ?? update.edited_message
  if (message) {
    const text = message.text ?? ''
    const addressed = message.chat.type === 'private' || parseCommand(text, botUsername) !== null
    return {
      kind: update.message ? 'message' : 'edited_message',
      chatId: String(message.chat.id),
      payload:
        addressed || message.migrate_to_chat_id
          ? (update as unknown as Record<string, unknown>)
          : { update_id: update.update_id, redacted: true },
    }
  }
  if (update.callback_query) {
    return {
      kind: 'callback_query',
      chatId: update.callback_query.message ? String(update.callback_query.message.chat.id) : null,
      payload: update as unknown as Record<string, unknown>,
    }
  }
  if (update.my_chat_member) {
    return {
      kind: 'my_chat_member',
      chatId: String(update.my_chat_member.chat.id),
      payload: update as unknown as Record<string, unknown>,
    }
  }
  return { kind: 'other', chatId: null, payload: { update_id: update.update_id, redacted: true } }
}

/** Durable, deduplicated persistence. Returns false when Telegram re-delivered an update we already hold. */
export async function persistUpdate(core: Core, botId: string, update: TgUpdate): Promise<boolean> {
  if (!core.config.TELEGRAM_BOT_USERNAME) throw new Error('telegram not configured')
  const normalised = normaliseUpdate(update, core.config.TELEGRAM_BOT_USERNAME)
  const inserted = await core.db
    .insert(telegramUpdates)
    .values({
      botId,
      updateId: update.update_id,
      kind: normalised.kind,
      chatId: normalised.chatId,
      payload: normalised.payload,
      expiresAt: minutesFrom(core.now(), UPDATE_TTL_HOURS * 60),
    })
    .onConflictDoNothing()
    .returning({ id: telegramUpdates.updateId })
  return inserted.length > 0
}

export interface IngestDeps {
  core: Core
  telegram: TelegramClient
  log: (message: string, fields?: Record<string, unknown>) => void
}

export async function processStoredUpdate(deps: IngestDeps, botId: string, updateId: number): Promise<void> {
  const { core } = deps
  const [row] = await core.db
    .select()
    .from(telegramUpdates)
    .where(and(eq(telegramUpdates.botId, botId), eq(telegramUpdates.updateId, updateId)))
  if (row?.status !== 'received') return
  let status: 'processed' | 'ignored' | 'failed' = 'processed'
  let errorCode: string | null = null
  try {
    const update = row.payload as unknown as TgUpdate
    if ((row.payload as { redacted?: boolean }).redacted) status = 'ignored'
    else if (update.callback_query) await handleCallback(deps, update.callback_query)
    else if (update.message) await handleMessage(deps, update.message, String(update.update_id), false)
    else if (update.edited_message)
      await handleMessage(deps, update.edited_message, String(update.update_id), true)
    else if (update.my_chat_member) await handleMembership(deps, update)
    else status = 'ignored'
  } catch (error) {
    status = 'failed'
    errorCode = error instanceof DomainError ? error.code : error instanceof Error ? error.name : 'unknown'
    deps.log('telegram update failed', {
      updateId,
      errorCode,
      message: error instanceof Error ? error.message : String(error),
    })
  }
  await core.db
    .update(telegramUpdates)
    .set({ status, errorCode, processedAt: core.now(), payload: { update_id: updateId, processed: true } })
    .where(and(eq(telegramUpdates.botId, botId), eq(telegramUpdates.updateId, updateId)))
}

// ---------------------------------------------------------------------------------------------- replies

async function reply(
  deps: IngestDeps,
  message: TgMessage,
  text: string,
  buttons?: { text: string; callback_data: string }[][],
): Promise<number | null> {
  try {
    const sent = await deps.telegram.sendMessage({
      chat_id: message.chat.id,
      text: text.slice(0, 4000),
      reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
      link_preview_options: { is_disabled: true },
      reply_markup: buttons ? { inline_keyboard: buttons } : undefined,
    })
    await markOutbound(deps.core, String(message.chat.id), null)
    return sent.message_id
  } catch (error) {
    const code = error instanceof TelegramError ? String(error.errorCode ?? error.kind) : 'network'
    await markOutbound(deps.core, String(message.chat.id), code)
    deps.log('telegram direct reply failed', { chatId: message.chat.id, code })
    return null
  }
}

async function markOutbound(core: Core, chatId: string, errorCode: string | null) {
  const now = core.now()
  await core.db
    .update(telegramBindings)
    .set(
      errorCode
        ? { lastErrorCode: errorCode, lastErrorAt: now, health: 'degraded' }
        : { lastOutboundAt: now, health: 'healthy' },
    )
    .where(and(eq(telegramBindings.chatId, chatId), eq(telegramBindings.state, 'active')))
}

function describeError(error: unknown): string {
  if (error instanceof DomainError) {
    if (error.code === 'STALE_REVISION') {
      const current = error.details.currentRevision
      return `That instruction changed. The current version is v${current}. Review it before responding.`
    }
    return error.message
  }
  return 'Something went wrong on our side. The action was not applied.'
}

// ---------------------------------------------------------------------------------------------- messages

async function bindingForChat(db: Executor, chatId: string): Promise<BindingRow | null> {
  const [binding] = await db
    .select()
    .from(telegramBindings)
    .where(and(eq(telegramBindings.chatId, chatId), eq(telegramBindings.state, 'active')))
  return binding ?? null
}

async function handleMessage(
  deps: IngestDeps,
  message: TgMessage,
  updateId: string,
  edited: boolean,
): Promise<void> {
  const { core } = deps
  if (message.migrate_to_chat_id) {
    await handleMigration(deps, String(message.chat.id), String(message.migrate_to_chat_id))
    return
  }
  const text = message.text
  if (!text || !message.from || message.from.is_bot) return
  const parsed = parseCommand(text, core.config.TELEGRAM_BOT_USERNAME!)
  const isPrivate = message.chat.type === 'private'
  const binding = isPrivate ? null : await bindingForChat(core.db, String(message.chat.id))
  if (binding) {
    await core.db
      .update(telegramBindings)
      .set({ lastInboundAt: core.now() })
      .where(eq(telegramBindings.id, binding.id))
  }
  if (edited) {
    if (binding && parsed?.ok) await handleSourceEdit(deps, binding, message, parsed.command, updateId)
    return
  }
  if (parsed === null) {
    if (isPrivate) await reply(deps, message, 'Send /help to see what Floorline can do.')
    return
  }
  if (!parsed.ok) {
    if (isPrivate || binding || /^\/floorline_connect/i.test(text))
      await reply(deps, message, `${parsed.error}\nUsage: ${parsed.usage}`)
    return
  }
  const command = parsed.command
  if (isPrivate) {
    await handlePrivateCommand(deps, message, command)
    return
  }
  if (command.kind === 'connect') {
    await handleConnect(deps, message, command.code)
    return
  }
  if (command.kind === 'help' || command.kind === 'start') {
    await reply(
      deps,
      message,
      binding
        ? HELP_TEXT
        : 'This group is not linked to a Floorline event yet. A coordinator can link it from the Floorline console.',
    )
    return
  }
  if (!binding) return
  const source: TelegramSource = {
    bindingId: binding.id,
    bindingGeneration: binding.generation,
    chatId: String(message.chat.id),
    messageId: String(message.message_id),
    updateId,
  }
  const user = await upsertTelegramUser(core.db, message.from)
  const actor: Actor = { userId: user.id, source: 'telegram' }
  try {
    await runGroupCommand(deps, binding, actor, message, command, source)
  } catch (error) {
    await reply(deps, message, describeError(error))
    if (!(error instanceof DomainError)) throw error
  }
}

async function taskByNumber(db: Executor, eventId: string, taskNumber: number) {
  const [task] = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.eventId, eventId), eq(tasks.taskNumber, taskNumber)))
  if (!task)
    throw new DomainError('TASK_NOT_FOUND', `${formatTaskReference(taskNumber)} does not exist in this event`)
  return task
}

async function fieldsToPatch(
  core: Core,
  eventId: string,
  fields: InstructionFieldInput,
): Promise<InstructionPatch> {
  const [event] = await core.db.select().from(events).where(eq(events.id, eventId))
  const patch: InstructionPatch = {}
  if (fields.action !== undefined) patch.action = fields.action
  if (fields.location !== undefined) patch.location = fields.location
  if (fields.note !== undefined) patch.note = fields.note
  if (fields.priority !== undefined) patch.priority = fields.priority
  if (fields.due !== undefined) {
    if (fields.due === null) patch.dueAt = null
    else {
      const due = resolveDue(fields.due, event!.timezone, core.now().getTime())
      if (!due.ok) throw new DomainError(due.code, due.message, { field: 'due' })
      patch.dueAt = due.dueAt
    }
  }
  return patch
}

function mutationIdFor(source: TelegramSource): string {
  return `tg_${source.chatId.replace('-', 'n')}_${source.messageId}`
}

async function runGroupCommand(
  deps: IngestDeps,
  binding: BindingRow,
  actor: Actor,
  message: TgMessage,
  command: ParsedCommand,
  source: TelegramSource,
) {
  const { core } = deps
  const eventId = binding.eventId
  const mutationId = mutationIdFor(source)
  switch (command.kind) {
    case 'assign': {
      const access = await resolveEventAccess(core.db, eventId, actor.userId).catch(() => null)
      if (!access?.isCoordinator)
        throw new DomainError('FORBIDDEN', 'Only coordinators of this event can assign work.')
      const assignee = await resolveMemberReference(core.db, eventId, command.to)
      if (command.text) {
        await createInstructionDraft(core, actor, eventId, {
          text: command.text,
          assigneeUserId: assignee.userId,
          taskId: null,
          expectedRevision: null,
          reply: {
            chatId: source.chatId,
            messageId: source.messageId,
            bindingGeneration: binding.generation,
          },
        })
        return
      }
      const patch = await fieldsToPatch(core, eventId, command.fields)
      await createTask(core, actor, eventId, {
        assigneeUserId: assignee.userId,
        instruction: {
          action: patch.action!,
          location: patch.location ?? null,
          dueAt: patch.dueAt ?? null,
          priority: patch.priority ?? 'normal',
          note: patch.note ?? null,
        },
        mutationId,
        telegram: source,
      })
      return
    }
    case 'revise': {
      const task = await taskByNumber(core.db, eventId, command.taskNumber)
      const patch = await fieldsToPatch(core, eventId, command.fields)
      const result = await reviseTask(core, actor, eventId, task.id, {
        expectedRevision: command.expectedRevision,
        patch,
        mutationId,
        telegram: source,
      })
      if (result.noChange)
        await reply(
          deps,
          message,
          `${formatTaskReference(task.taskNumber)} v${task.currentRevision}: nothing material changed, no reconfirmation needed.`,
        )
      return
    }
    case 'cancel': {
      const task = await taskByNumber(core.db, eventId, command.taskNumber)
      await cancelTask(core, actor, eventId, task.id, {
        expectedRevision: command.expectedRevision,
        reason: command.reason,
        mutationId,
        telegram: source,
      })
      return
    }
    case 'reissue': {
      const task = await taskByNumber(core.db, eventId, command.taskNumber)
      const to = command.to ? (await resolveMemberReference(core.db, eventId, command.to)).userId : null
      await reissueTask(core, actor, eventId, task.id, {
        expectedRevision: command.expectedRevision,
        assigneeUserId: to,
        mutationId,
        telegram: source,
      })
      return
    }
    case 'handoff': {
      const task = await taskByNumber(core.db, eventId, command.taskNumber)
      const to = await resolveMemberReference(core.db, eventId, command.to)
      await proposeHandoff(core, actor, eventId, task.id, {
        expectedRevision: command.expectedRevision,
        toUserId: to.userId,
        mutationId,
        telegram: source,
      })
      return
    }
    case 'accept':
    case 'decline':
    case 'progress':
    case 'complete': {
      const task = await taskByNumber(core.db, eventId, command.taskNumber)
      const note =
        command.kind === 'decline'
          ? command.reason
          : command.kind === 'progress' || command.kind === 'complete'
            ? command.note
            : null
      const result = await performAssigneeAction(core, actor, eventId, task.id, {
        action: command.kind,
        expectedRevision: command.expectedRevision,
        note,
        mutationId,
        telegram: source,
      })
      if (result.noChange)
        await reply(
          deps,
          message,
          `${formatTaskReference(task.taskNumber)} v${command.expectedRevision} is already accepted.`,
        )
      return
    }
    case 'status': {
      const access = await resolveEventAccess(core.db, eventId, actor.userId).catch(() => null)
      if (!access) throw new DomainError('FORBIDDEN', 'You are not a member of this event.')
      const task = await taskByNumber(core.db, eventId, command.taskNumber)
      if (!access.canAdminister && task.assigneeUserId !== actor.userId)
        throw new DomainError('FORBIDDEN', 'You can only check your own tasks.')
      const revision = await loadRevision(core.db, task.id, task.currentRevision)
      const [member] = task.assigneeUserId
        ? await core.db
            .select({ label: eventMembers.displayLabel })
            .from(eventMembers)
            .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, task.assigneeUserId)))
        : []
      await reply(
        deps,
        message,
        formatStatus(
          {
            reference: formatTaskReference(task.taskNumber),
            revision: task.currentRevision,
            instruction: revisionToInstruction(revision),
            assigneeLabel: member?.label ?? null,
            timeZone: access.event.timezone,
          },
          task.status,
          task.acceptedRevision,
          core.now().getTime(),
        ),
      )
      return
    }
    case 'mytasks': {
      const lines = await myTaskLines(core, eventId, actor.userId)
      try {
        await deps.telegram.sendMessage({ chat_id: message.from!.id, text: lines })
        await reply(deps, message, 'Sent your tasks in a private message.')
      } catch {
        await reply(
          deps,
          message,
          `Open a private chat with @${core.config.TELEGRAM_BOT_USERNAME} and press Start, then send /mytasks here again.`,
        )
      }
      return
    }
    default:
      await reply(deps, message, HELP_TEXT)
  }
}

async function myTaskLines(core: Core, eventId: string, userId: string): Promise<string> {
  const rows = await core.db
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.eventId, eventId),
        eq(tasks.assigneeUserId, userId),
        inArray(tasks.status, ['pending', 'reconfirm', 'accepted', 'in_progress']),
      ),
    )
    .orderBy(desc(tasks.updatedAt))
    .limit(10)
  if (rows.length === 0) return 'You have no open Floorline tasks.'
  const lines = ['Your open tasks:']
  for (const task of rows) {
    const revision = await loadRevision(core.db, task.id, task.currentRevision)
    lines.push(
      `${formatTaskReference(task.taskNumber)} v${task.currentRevision} · ${STATUS_LABEL[task.status]} · ${revision.action}`,
    )
  }
  return lines.join('\n')
}

async function handlePrivateCommand(deps: IngestDeps, message: TgMessage, command: ParsedCommand) {
  const { core } = deps
  const from = message.from!
  try {
    if (command.kind === 'start' && command.payload?.startsWith('login_')) {
      await startLogin(deps, message, from, command.payload.slice('login_'.length))
      return
    }
    if (command.kind === 'login') {
      await startLogin(deps, message, from, command.code)
      return
    }
    if (command.kind === 'start' && command.payload?.startsWith('inv_')) {
      const user = await upsertTelegramUser(core.db, from)
      const token = command.payload.slice('inv_'.length)
      const groupVerified = await isInLinkedGroup(deps, token, from.id)
      const result = await acceptInvitation(core, user.id, token, { groupVerified })
      await reply(
        deps,
        message,
        result.status === 'active'
          ? `You joined ${result.eventName} as ${result.memberCode}. Assignments will appear in the event group and on your glasses once paired.`
          : `Request sent to join ${result.eventName}. A coordinator needs to approve you.`,
      )
      return
    }
    if (command.kind === 'mytasks') {
      const user = await findUserByTelegramId(core.db, from.id)
      if (!user) {
        await reply(deps, message, 'You are not in any Floorline event yet.')
        return
      }
      const memberships = await core.db
        .select({ eventId: eventMembers.eventId, name: events.name })
        .from(eventMembers)
        .innerJoin(events, eq(events.id, eventMembers.eventId))
        .where(
          and(
            eq(eventMembers.userId, user.id),
            eq(eventMembers.status, 'active'),
            eq(events.status, 'active'),
          ),
        )
      if (memberships.length === 0) {
        await reply(deps, message, 'You are not in any active Floorline event.')
        return
      }
      const sections: string[] = []
      for (const m of memberships) sections.push(`${m.name}\n${await myTaskLines(core, m.eventId, user.id)}`)
      await reply(deps, message, sections.join('\n\n'))
      return
    }
    await reply(
      deps,
      message,
      `${HELP_TEXT}\n\nTo sign in to the Floorline console, start from the website and send the code here.`,
    )
  } catch (error) {
    await reply(deps, message, describeError(error))
    if (!(error instanceof DomainError)) throw error
  }
}

async function isInLinkedGroup(
  deps: IngestDeps,
  inviteToken: string,
  telegramUserId: number,
): Promise<boolean> {
  const { core } = deps
  const [inv] = await core.db
    .select({ eventId: schema.invitations.eventId })
    .from(schema.invitations)
    .where(eq(schema.invitations.tokenHash, core.secrets.hash(inviteToken)))
  if (!inv) return false
  const [binding] = await core.db
    .select()
    .from(telegramBindings)
    .where(and(eq(telegramBindings.eventId, inv.eventId), eq(telegramBindings.state, 'active')))
  if (!binding) return false
  try {
    const member = await deps.telegram.getChatMember(binding.chatId, telegramUserId)
    return (
      ['creator', 'administrator', 'member', 'restricted'].includes(member.status) &&
      member.is_member !== false
    )
  } catch {
    return false
  }
}

async function startLogin(deps: IngestDeps, message: TgMessage, from: TgUser, code: string) {
  const { challengeId } = await claimLoginChallenge(deps.core, code, from)
  await reply(
    deps,
    message,
    'Sign in to the Floorline console in your browser?\nOnly approve if you started this sign-in yourself.',
    [
      [
        { text: 'Approve sign-in', callback_data: `lg:a:${challengeId}` },
        { text: 'Reject', callback_data: `lg:r:${challengeId}` },
      ],
    ],
  )
}

// ---------------------------------------------------------------------------------------------- group linking

export async function createGroupLinkChallenge(core: Core, userId: string, eventId: string) {
  const access = await resolveEventAccess(core.db, eventId, userId)
  if (!access.canAdminister)
    throw new DomainError('FORBIDDEN', 'Only owners or coordinators can link a group')
  if (!core.config.telegramEnabled)
    throw new DomainError('SERVICE_UNAVAILABLE', 'Telegram is not configured on this server')
  const code = `${humanCode(4)}-${humanCode(4)}`
  const [row] = await core.db
    .insert(authChallenges)
    .values({
      purpose: 'group_link',
      codeHash: core.secrets.hash(code),
      eventId,
      initiatorUserId: userId,
      expiresAt: minutesFrom(core.now(), 10),
    })
    .returning()
  return {
    challengeId: row!.id,
    code,
    command: `/floorline_connect@${core.config.TELEGRAM_BOT_USERNAME} ${code}`,
    addBotUrl: `https://t.me/${core.config.TELEGRAM_BOT_USERNAME}?startgroup=link`,
    expiresAt: row!.expiresAt.toISOString(),
  }
}

async function handleConnect(deps: IngestDeps, message: TgMessage, code: string) {
  const { core } = deps
  const from = message.from!
  if (message.chat.type !== 'group' && message.chat.type !== 'supergroup') {
    await reply(deps, message, 'Send this command inside the group you want to link.')
    return
  }
  const [challenge] = await core.db
    .select()
    .from(authChallenges)
    .where(
      and(eq(authChallenges.codeHash, core.secrets.hash(code)), eq(authChallenges.purpose, 'group_link')),
    )
  if (!challenge || challenge.expiresAt <= core.now() || challenge.state !== 'pending') {
    await reply(
      deps,
      message,
      'That link code is not valid or has expired. Create a new one in the Floorline console.',
    )
    return
  }
  const user = await findUserByTelegramId(core.db, from.id)
  if (!user || user.id !== challenge.initiatorUserId) {
    await reply(deps, message, 'Only the coordinator who created this code can use it.')
    await audit(core.db, {
      eventId: challenge.eventId,
      source: 'telegram',
      action: 'group.link',
      outcome: 'wrong_actor',
    })
    return
  }
  let senderIsAdmin = false
  let botCanPost = true
  try {
    const admins = await deps.telegram.getChatAdministrators(message.chat.id)
    senderIsAdmin = admins.some(
      (a) => a.user.id === from.id && (a.status === 'creator' || a.status === 'administrator'),
    )
  } catch (error) {
    deps.log('getChatAdministrators failed', {
      code: error instanceof TelegramError ? error.errorCode : null,
    })
  }
  if (!senderIsAdmin) {
    await reply(
      deps,
      message,
      'Only a Telegram admin of this group can link it. Ask an admin to make you one, then send the command again.',
    )
    await audit(core.db, {
      eventId: challenge.eventId,
      actorUserId: user.id,
      source: 'telegram',
      action: 'group.link',
      outcome: 'not_admin',
    })
    return
  }
  const sent = await reply(
    deps,
    message,
    'Link request received. Confirm it in the Floorline console to finish.',
  )
  if (sent === null) botCanPost = false
  await core.db
    .update(authChallenges)
    .set({
      state: 'awaiting_approval',
      claimedUserId: user.id,
      candidate: {
        chatId: String(message.chat.id),
        chatType: message.chat.type,
        title: message.chat.title ?? 'Telegram group',
        senderIsAdmin,
        botCanPost,
        checkedAt: core.now().toISOString(),
      },
    })
    .where(and(eq(authChallenges.id, challenge.id), eq(authChallenges.state, 'pending')))
}

export async function getGroupLinkChallenge(
  core: Core,
  userId: string,
  eventId: string,
  challengeId: string,
) {
  const [row] = await core.db
    .select()
    .from(authChallenges)
    .where(
      and(
        eq(authChallenges.id, challengeId),
        eq(authChallenges.eventId, eventId),
        eq(authChallenges.purpose, 'group_link'),
      ),
    )
  if (!row || row.initiatorUserId !== userId) throw new DomainError('NOT_FOUND', 'Link request not found')
  const expired = row.expiresAt <= core.now() && row.state !== 'consumed'
  return {
    state: expired ? 'expired' : row.state,
    candidate: row.candidate as { title?: string; chatType?: string; botCanPost?: boolean } | null,
  }
}

/** Web side: the initiating coordinator confirms the verified group. Replaces nothing silently: an old binding must be unlinked first. */
export async function confirmGroupLink(core: Core, userId: string, eventId: string, challengeId: string) {
  return core.db.transaction(async (tx) => {
    const access = await resolveEventAccess(tx, eventId, userId, { lock: true })
    if (!access.canAdminister)
      throw new DomainError('FORBIDDEN', 'Only owners or coordinators can link a group')
    const [row] = await tx
      .select()
      .from(authChallenges)
      .where(eq(authChallenges.id, challengeId))
      .for('update')
    if (!row || row.eventId !== eventId || row.initiatorUserId !== userId || row.purpose !== 'group_link')
      throw new DomainError('NOT_FOUND', 'Link request not found')
    if (row.state !== 'awaiting_approval' || row.expiresAt <= core.now())
      throw new DomainError('CHALLENGE_EXPIRED', 'This link request expired. Start again.')
    const candidate = row.candidate as {
      chatId: string
      chatType: string
      title: string
      senderIsAdmin: boolean
      botCanPost: boolean
    }
    const existing = await tx
      .select()
      .from(telegramBindings)
      .where(and(eq(telegramBindings.state, 'active'), eq(telegramBindings.eventId, eventId)))
    if (existing.length > 0)
      throw new DomainError('INVALID_TRANSITION', 'This event already has a linked group. Unlink it first.')
    const [chatTaken] = await tx
      .select()
      .from(telegramBindings)
      .where(and(eq(telegramBindings.state, 'active'), eq(telegramBindings.chatId, candidate.chatId)))
    if (chatTaken)
      throw new DomainError(
        'INVALID_TRANSITION',
        'That group is linked to another event. Unlink it there first.',
      )
    const [last] = await tx
      .select({ generation: telegramBindings.generation })
      .from(telegramBindings)
      .where(eq(telegramBindings.chatId, candidate.chatId))
      .orderBy(desc(telegramBindings.generation))
      .limit(1)
    const now = core.now()
    const [binding] = await tx
      .insert(telegramBindings)
      .values({
        eventId,
        chatId: candidate.chatId,
        chatType: candidate.chatType,
        title: candidate.title,
        generation: (last?.generation ?? 0) + 1,
        health: candidate.botCanPost ? 'healthy' : 'degraded',
        permissionSnapshot: {
          senderIsAdmin: candidate.senderIsAdmin,
          botCanPost: candidate.botCanPost,
          checkedAt: now.toISOString(),
        },
        linkedBy: userId,
        lastInboundAt: now,
      })
      .returning()
    await tx
      .update(authChallenges)
      .set({ state: 'consumed', consumedAt: now })
      .where(eq(authChallenges.id, row.id))
    const journal = await appendDomainEvent(tx, {
      eventId,
      type: 'telegram.linked',
      actorUserId: userId,
      source: 'web',
      payload: { title: candidate.title },
    })
    await enqueueTelegram(tx, {
      eventId,
      domainEventId: journal.id,
      effectKey: `tg:linked:${binding!.id}`,
      kind: 'group_notice',
      bindingId: binding!.id,
      bindingGeneration: binding!.generation,
      payload: {
        chatId: candidate.chatId,
        text: `This group is now linked to "${access.event.name}" on Floorline.\nThe bot reads only commands addressed to it and posts task status here. Send /help@${core.config.TELEGRAM_BOT_USERNAME} for commands.`,
      },
    })
    await audit(tx, {
      orgId: access.event.orgId,
      eventId,
      actorUserId: userId,
      source: 'web',
      action: 'group.link',
      outcome: 'ok',
    })
    return binding!
  })
}

export async function unlinkGroup(core: Core, userId: string, eventId: string) {
  return core.db.transaction(async (tx) => {
    const access = await resolveEventAccess(tx, eventId, userId, { lock: true })
    if (!access.canAdminister)
      throw new DomainError('FORBIDDEN', 'Only owners or coordinators can unlink a group')
    const now = core.now()
    const revoked = await tx
      .update(telegramBindings)
      .set({ state: 'revoked', revokedAt: now, health: 'disconnected' })
      .where(and(eq(telegramBindings.eventId, eventId), eq(telegramBindings.state, 'active')))
      .returning({ id: telegramBindings.id })
    if (revoked.length === 0) throw new DomainError('GROUP_NOT_LINKED', 'No group is linked')
    await tx
      .update(schema.outbox)
      .set({ status: 'blocked', uncertaintyReason: 'group unlinked before delivery' })
      .where(
        and(
          inArray(
            schema.outbox.bindingId,
            revoked.map((r) => r.id),
          ),
          inArray(schema.outbox.status, ['pending', 'retry_scheduled']),
        ),
      )
    await appendDomainEvent(tx, { eventId, type: 'telegram.unlinked', actorUserId: userId, source: 'web' })
    await audit(tx, {
      orgId: access.event.orgId,
      eventId,
      actorUserId: userId,
      source: 'web',
      action: 'group.unlink',
      outcome: 'ok',
    })
  })
}

/** Telegram moved the group to a new supergroup id. We never retarget silently; the coordinator relinks. */
async function handleMigration(deps: IngestDeps, oldChatId: string, newChatId: string) {
  const { core } = deps
  const binding = await bindingForChat(core.db, oldChatId)
  if (!binding) return
  await core.db
    .update(telegramBindings)
    .set({
      state: 'blocked',
      health: 'disconnected',
      lastErrorCode: 'chat_migrated',
      lastErrorAt: core.now(),
      permissionSnapshot: { ...binding.permissionSnapshot, migratedTo: newChatId },
    })
    .where(eq(telegramBindings.id, binding.id))
  await core.db.transaction(async (tx) => {
    await appendDomainEvent(tx, {
      eventId: binding.eventId,
      type: 'telegram.migrated',
      source: 'system',
      payload: { reason: 'group upgraded to supergroup; relink required' },
    })
  })
}

async function handleMembership(deps: IngestDeps, update: TgUpdate) {
  const { core } = deps
  const change = update.my_chat_member!
  const binding = await bindingForChat(core.db, String(change.chat.id))
  if (!binding) return
  const status = change.new_chat_member.status
  const removed = status === 'left' || status === 'kicked'
  const restricted = status === 'restricted' && change.new_chat_member.can_post_messages === false
  await core.db
    .update(telegramBindings)
    .set({
      health: removed ? 'disconnected' : restricted ? 'degraded' : 'healthy',
      state: removed ? 'blocked' : 'active',
      lastErrorCode: removed ? 'bot_removed' : restricted ? 'bot_restricted' : null,
      lastErrorAt: removed || restricted ? core.now() : null,
      permissionSnapshot: {
        ...binding.permissionSnapshot,
        botStatus: status,
        checkedAt: core.now().toISOString(),
      },
    })
    .where(eq(telegramBindings.id, binding.id))
  await core.db.transaction(async (tx) => {
    await appendDomainEvent(tx, {
      eventId: binding.eventId,
      type: 'telegram.health_changed',
      source: 'system',
      payload: { botStatus: status },
    })
    if (removed) {
      await tx
        .update(schema.outbox)
        .set({ status: 'blocked', uncertaintyReason: 'bot removed from group' })
        .where(
          and(
            eq(schema.outbox.bindingId, binding.id),
            inArray(schema.outbox.status, ['pending', 'retry_scheduled']),
          ),
        )
    }
  })
}

// ---------------------------------------------------------------------------------------------- source edits

/**
 * An edited /assign or /revise command can propose a revision, but only against the revision that command produced.
 * If the task moved on independently, the coordinator must reconcile with an explicit /revise.
 */
async function handleSourceEdit(
  deps: IngestDeps,
  binding: BindingRow,
  message: TgMessage,
  command: ParsedCommand,
  updateId: string,
) {
  const { core } = deps
  const [state] = await core.db
    .select()
    .from(telegramSourceState)
    .where(
      and(
        eq(telegramSourceState.bindingId, binding.id),
        eq(telegramSourceState.messageId, String(message.message_id)),
      ),
    )
  if (!state) return
  const editAt = new Date((message.edit_date ?? message.date) * 1000)
  if (state.lastEditAt && editAt <= state.lastEditAt) return
  if (command.kind !== 'assign' && command.kind !== 'revise') return
  if (command.kind === 'assign' && command.text) {
    await reply(
      deps,
      message,
      'Edits to natural-language assignments are not applied. Send /revise with the fields to change.',
    )
    return
  }
  const [task] = await core.db.select().from(tasks).where(eq(tasks.id, state.taskId))
  if (!task) return
  const reference = formatTaskReference(task.taskNumber)
  if (task.currentRevision !== state.sourceRevision) {
    await reply(
      deps,
      message,
      `${reference} changed after this message (now v${task.currentRevision}). Your edit was not applied. Use /revise ${reference} v${task.currentRevision}; ... to change it.`,
    )
    await core.db
      .update(telegramSourceState)
      .set({ lastEditAt: editAt, updatedAt: core.now() })
      .where(
        and(
          eq(telegramSourceState.bindingId, binding.id),
          eq(telegramSourceState.messageId, state.messageId),
        ),
      )
    return
  }
  if (command.kind === 'assign') {
    const current = revisionToInstruction(await loadRevision(core.db, task.id, task.currentRevision))
    const assignee = await resolveMemberReference(core.db, binding.eventId, command.to).catch(() => null)
    if (!assignee || assignee.userId !== current.assigneeUserId) {
      await reply(
        deps,
        message,
        `Editing who ${reference} is for is not supported. Use /handoff or /reissue.`,
      )
      return
    }
  }
  const user = await upsertTelegramUser(core.db, message.from!)
  const patch = await fieldsToPatch(core, binding.eventId, command.fields).catch(async (error: unknown) => {
    await reply(deps, message, describeError(error))
    return null
  })
  if (!patch) return
  if (command.kind === 'assign') {
    patch.location = command.fields.location === undefined ? null : patch.location
    patch.note = command.fields.note === undefined ? null : patch.note
    patch.dueAt = command.fields.due === undefined ? null : patch.dueAt
    patch.priority = command.fields.priority ?? 'normal'
  }
  try {
    const result = await reviseTask(core, { userId: user.id, source: 'telegram' }, binding.eventId, task.id, {
      expectedRevision: state.sourceRevision,
      patch,
      reason: 'source message edited',
      mutationId: `tgedit_${binding.chatId.replace('-', 'n')}_${message.message_id}_${message.edit_date ?? 0}`,
      telegram: {
        bindingId: binding.id,
        bindingGeneration: binding.generation,
        chatId: binding.chatId,
        messageId: String(message.message_id),
        updateId,
      },
    })
    await core.db
      .update(telegramSourceState)
      .set({ lastEditAt: editAt, sourceRevision: result.appliedRevision, updatedAt: core.now() })
      .where(
        and(
          eq(telegramSourceState.bindingId, binding.id),
          eq(telegramSourceState.messageId, state.messageId),
        ),
      )
    if (result.noChange)
      await reply(deps, message, `${reference}: the edit did not change anything material.`)
  } catch (error) {
    await reply(deps, message, describeError(error))
    if (!(error instanceof DomainError)) throw error
  }
}

// ---------------------------------------------------------------------------------------------- callbacks

async function answer(deps: IngestDeps, query: TgCallbackQuery, text: string, alert = false) {
  try {
    await deps.telegram.answerCallbackQuery({
      callback_query_id: query.id,
      text: text.slice(0, 200),
      show_alert: alert,
    })
  } catch (error) {
    deps.log('answerCallbackQuery failed', { code: error instanceof TelegramError ? error.errorCode : null })
  }
}

async function handleCallback(deps: IngestDeps, query: TgCallbackQuery) {
  const { core } = deps
  const data = query.data ?? ''
  try {
    if (data.startsWith('lg:')) {
      const [, verdict, challengeId] = data.split(':')
      const result = await decideLoginChallenge(
        core,
        challengeId ?? '',
        String(query.from.id),
        verdict === 'a',
      )
      await answer(deps, query, result.approved ? 'Approved. Return to your browser.' : 'Sign-in rejected.')
      if (query.message) {
        await deps.telegram
          .editMessageText({
            chat_id: query.message.chat.id,
            message_id: query.message.message_id,
            text: result.approved ? 'Sign-in approved. You can return to your browser.' : 'Sign-in rejected.',
          })
          .catch(() => undefined)
      }
      return
    }
    if (data.startsWith('dr:')) {
      const [, verdict, draftId] = data.split(':')
      const user = await findUserByTelegramId(core.db, query.from.id)
      if (!user) throw new DomainError('FORBIDDEN', 'Not allowed')
      if (verdict === 'c') {
        await confirmInstructionDraft(
          core,
          { userId: user.id, source: 'telegram' },
          draftId ?? '',
          `cbq_${query.id}`,
        )
        await answer(deps, query, 'Sent.')
      } else {
        await cancelInstructionDraft(core, user.id, draftId ?? '')
        await answer(deps, query, 'Draft discarded.')
      }
      return
    }
    if (data.startsWith('fl:')) {
      await handleActionToken(deps, query, data.slice(3))
      return
    }
    await answer(deps, query, 'This button is no longer active.')
  } catch (error) {
    await answer(deps, query, describeError(error), true)
    if (!(error instanceof DomainError)) throw error
  }
}

async function handleActionToken(deps: IngestDeps, query: TgCallbackQuery, token: string) {
  const { core } = deps
  const [row] = await core.db
    .select()
    .from(actionTokens)
    .where(eq(actionTokens.tokenHash, core.secrets.hash(token)))
  if (!row) {
    await answer(deps, query, 'This button is no longer active.', true)
    return
  }
  const user = await findUserByTelegramId(core.db, query.from.id)
  if (!user || user.id !== row.actorUserId) {
    const [owner] = await core.db
      .select({ label: eventMembers.displayLabel })
      .from(eventMembers)
      .where(and(eq(eventMembers.eventId, row.eventId), eq(eventMembers.userId, row.actorUserId)))
    await answer(deps, query, `This button is for ${owner?.label ?? 'someone else'}.`, true)
    return
  }
  const [binding] = await core.db
    .select()
    .from(telegramBindings)
    .where(and(eq(telegramBindings.eventId, row.eventId), eq(telegramBindings.state, 'active')))
  if (!binding || binding.generation !== row.bindingGeneration) {
    await answer(deps, query, 'This group link changed. Use the latest message.', true)
    return
  }
  if (row.expiresAt <= core.now()) {
    const [task] = await core.db.select().from(tasks).where(eq(tasks.id, row.taskId))
    await answer(
      deps,
      query,
      `This button expired. Send /accept ${formatTaskReference(task!.taskNumber)} v${task!.currentRevision} or use your glasses.`,
      true,
    )
    return
  }
  const actor: Actor = { userId: user.id, source: 'telegram' }
  const mutationId = `cb_${row.id.replaceAll('-', '')}`
  const op = row.operation
  if (op === 'accept' || op === 'decline') {
    const result = await performAssigneeAction(core, actor, row.eventId, row.taskId, {
      action: op,
      expectedRevision: row.revision,
      mutationId,
    })
    await core.db
      .update(actionTokens)
      .set({ consumedAt: core.now() })
      .where(and(eq(actionTokens.id, row.id), isNull(actionTokens.consumedAt)))
    await answer(
      deps,
      query,
      result.replayed || result.noChange
        ? `Already recorded for v${row.revision}.`
        : op === 'accept'
          ? `Accepted v${row.revision}.`
          : 'Declined.',
    )
    return
  }
  if ((op === 'handoff_accept' || op === 'handoff_decline') && row.offerId) {
    const result = await respondToHandoff(core, actor, row.eventId, row.taskId, row.offerId, {
      decision: op === 'handoff_accept' ? 'accept' : 'decline',
      expectedRevision: row.revision,
      mutationId,
    })
    await answer(
      deps,
      query,
      result.replayed
        ? 'Already recorded.'
        : op === 'handoff_accept'
          ? 'Transfer accepted.'
          : 'Transfer declined.',
    )
    return
  }
  await answer(deps, query, 'This button is no longer active.', true)
}

export async function pendingUpdates(core: Core, botId: string, limit = 25) {
  return core.db
    .select({ updateId: telegramUpdates.updateId, chatId: telegramUpdates.chatId })
    .from(telegramUpdates)
    .where(
      and(
        eq(telegramUpdates.botId, botId),
        eq(telegramUpdates.status, 'received'),
        gt(telegramUpdates.expiresAt, core.now()),
      ),
    )
    .orderBy(telegramUpdates.updateId)
    .limit(limit)
}
