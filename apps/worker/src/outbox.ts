import { appendDomainEvent, type Core, isDemoChat, type TelegramEffectPayload } from '@floorline/core'
import { schema } from '@floorline/db'
import { type TelegramClient, TelegramError } from '@floorline/telegram'
import { and, eq, inArray, lt, sql } from 'drizzle-orm'

const { outbox, deliveryAttempts, telegramBindings, tasks } = schema

type OutboxRow = typeof outbox.$inferSelect

export interface OutboxDeps {
  core: Core
  telegram: TelegramClient | null
  workerId: string
  log: (msg: string, fields?: Record<string, unknown>) => void
}

const RETRY_CAP_SECONDS = 300

/**
 * Leases due effects. An effect waits while an older effect for the same task is still undelivered, so Telegram
 * sees an assignment before its revision and a revision before its acknowledgement.
 */
export async function claimDue(deps: OutboxDeps, limit = 10): Promise<OutboxRow[]> {
  const lease = deps.core.config.JOB_LEASE_SECONDS
  const result = await deps.core.db.execute<{ id: string }>(sql`
    update ${outbox} set status = 'leased', lease_owner = ${deps.workerId}, lease_until = now() + make_interval(secs => ${lease})
    where id in (
      select o.id from ${outbox} o
      where o.status in ('pending', 'retry_scheduled') and o.next_attempt_at <= now()
        and not exists (
          select 1 from ${outbox} p
          where o.task_id is not null and p.task_id = o.task_id and p.id <> o.id
            and (p.created_at, p.id) < (o.created_at, o.id)
            and p.status in ('pending', 'leased', 'sending', 'retry_scheduled')
        )
      order by o.created_at, o.id
      limit ${limit}
      for update skip locked
    )
    returning id`)
  const ids = result.rows.map((r) => r.id)
  if (ids.length === 0) return []
  return deps.core.db
    .select()
    .from(outbox)
    .where(inArray(outbox.id, ids))
    .orderBy(outbox.createdAt, outbox.id)
}

async function notifyDelivery(core: Core, row: OutboxRow, state: string) {
  if (!row.taskId) return
  const [task] = await core.db
    .select({ assignee: tasks.assigneeUserId })
    .from(tasks)
    .where(eq(tasks.id, row.taskId))
  await core.db.transaction(async (tx) => {
    await appendDomainEvent(tx, {
      eventId: row.eventId,
      type: 'delivery.updated',
      taskId: row.taskId,
      revision: row.revision,
      source: 'system',
      audience: task?.assignee ? [task.assignee] : null,
      payload: { deliveryId: row.id, state, kind: row.kind },
    })
  })
}

async function finish(core: Core, row: OutboxRow, set: Partial<typeof outbox.$inferInsert>) {
  await core.db
    .update(outbox)
    .set({ ...set, leaseOwner: null, leaseUntil: null })
    .where(eq(outbox.id, row.id))
}

async function resolveReplyTarget(
  core: Core,
  payload: TelegramEffectPayload,
): Promise<{ messageId: number | null; waiting: boolean }> {
  if (payload.replyToMessageId) return { messageId: Number(payload.replyToMessageId), waiting: false }
  if (!payload.replyToEffectKey) return { messageId: null, waiting: false }
  const [anchor] = await core.db
    .select({ status: outbox.status, providerMessageId: outbox.providerMessageId })
    .from(outbox)
    .where(eq(outbox.effectKey, payload.replyToEffectKey))
  if (!anchor) return { messageId: null, waiting: false }
  if (anchor.status === 'sent' && anchor.providerMessageId && !anchor.providerMessageId.startsWith('demo-')) {
    return { messageId: Number(anchor.providerMessageId), waiting: false }
  }
  if (['pending', 'leased', 'sending', 'retry_scheduled'].includes(anchor.status))
    return { messageId: null, waiting: true }
  return { messageId: null, waiting: false }
}

export async function deliver(deps: OutboxDeps, row: OutboxRow): Promise<void> {
  const { core } = deps
  const payload = row.payload as unknown as TelegramEffectPayload
  const [binding] = row.bindingId
    ? await core.db.select().from(telegramBindings).where(eq(telegramBindings.id, row.bindingId))
    : []
  if (binding?.state !== 'active' || binding.generation !== row.bindingGeneration) {
    await finish(core, row, { status: 'blocked', uncertaintyReason: 'group link changed before delivery' })
    await notifyDelivery(core, row, 'blocked')
    return
  }
  const attemptNo = row.attemptCount + 1
  const started = new Date()
  await core.db
    .update(outbox)
    .set({ status: 'sending', attemptCount: attemptNo })
    .where(eq(outbox.id, row.id))
  const [attempt] = await core.db
    .insert(deliveryAttempts)
    .values({ outboxId: row.id, attemptNo, startedAt: started, result: 'started' })
    .returning({ id: deliveryAttempts.id })
  const endAttempt = (result: string, extra: Partial<typeof deliveryAttempts.$inferInsert> = {}) =>
    core.db
      .update(deliveryAttempts)
      .set({ result, endedAt: new Date(), durationMs: Date.now() - started.getTime(), ...extra })
      .where(eq(deliveryAttempts.id, attempt!.id))

  if (isDemoChat(binding.chatId)) {
    await endAttempt('fixture', { responseMessageId: `demo-${attemptNo}` })
    await finish(core, row, {
      status: 'sent',
      providerMessageId: `demo-${row.id.slice(0, 8)}`,
      sentAt: new Date(),
    })
    await notifyDelivery(core, row, 'sent')
    return
  }
  if (!deps.telegram) {
    await endAttempt('not_configured')
    await finish(core, row, {
      status: 'retry_scheduled',
      nextAttemptAt: new Date(Date.now() + 30_000),
      lastErrorCode: 'telegram_not_configured',
      attemptCount: row.attemptCount,
    })
    return
  }
  const reply = await resolveReplyTarget(core, payload)
  if (reply.waiting) {
    await endAttempt('waiting_for_anchor')
    await finish(core, row, {
      status: 'retry_scheduled',
      nextAttemptAt: new Date(Date.now() + 1000),
      attemptCount: row.attemptCount,
    })
    return
  }
  const markup = payload.buttons?.length
    ? {
        inline_keyboard: payload.buttons.map((r) =>
          r.map((b) => (b.url ? { text: b.text, url: b.url } : { text: b.text, callback_data: b.token! })),
        ),
      }
    : undefined
  try {
    const sent = await deps.telegram.sendMessage({
      chat_id: binding.chatId,
      text: payload.text,
      reply_parameters: reply.messageId
        ? { message_id: reply.messageId, allow_sending_without_reply: true }
        : undefined,
      reply_markup: markup,
      link_preview_options: { is_disabled: true },
    })
    const now = new Date()
    await endAttempt('sent', { responseMessageId: String(sent.message_id) })
    await finish(core, row, {
      status: 'sent',
      providerMessageId: String(sent.message_id),
      sentAt: now,
      lastErrorCode: null,
      uncertaintyReason: null,
    })
    await core.db
      .update(telegramBindings)
      .set({ lastOutboundAt: now, health: 'healthy', lastErrorCode: null })
      .where(eq(telegramBindings.id, binding.id))
    if (payload.recordAsSummary && row.taskId) {
      await core.db
        .update(tasks)
        .set({ summaryMessageId: String(sent.message_id) })
        .where(eq(tasks.id, row.taskId))
    }
    await notifyDelivery(core, row, 'sent')
  } catch (error) {
    if (!(error instanceof TelegramError)) throw error
    const code = error.errorCode === null ? 'network' : String(error.errorCode)
    await endAttempt(error.kind, {
      providerErrorCode: code,
      providerDescription: error.description.slice(0, 200),
    })
    if (error.kind === 'retry' && attemptNo < core.config.OUTBOX_MAX_ATTEMPTS) {
      const wait = Math.min(error.retryAfterSeconds ?? 5, RETRY_CAP_SECONDS) + Math.random()
      await finish(core, row, {
        status: 'retry_scheduled',
        nextAttemptAt: new Date(Date.now() + wait * 1000),
        lastErrorCode: code,
      })
      return
    }
    if (error.kind === 'ambiguous') {
      await finish(core, row, {
        status: 'unknown',
        uncertaintyReason: `request may have reached Telegram (${error.description})`,
        lastErrorCode: code,
      })
      await core.db
        .update(telegramBindings)
        .set({ health: 'degraded', lastErrorCode: code, lastErrorAt: new Date() })
        .where(eq(telegramBindings.id, binding.id))
      await notifyDelivery(core, row, 'unknown')
      deps.log('delivery outcome unknown', { outboxId: row.id, code })
      return
    }
    const blocked = error.errorCode === 403 || error.migrateToChatId !== null
    await finish(core, row, {
      status: blocked ? 'blocked' : 'failed',
      lastErrorCode: code,
      uncertaintyReason: error.description.slice(0, 200),
    })
    await core.db
      .update(telegramBindings)
      .set({ health: blocked ? 'disconnected' : 'degraded', lastErrorCode: code, lastErrorAt: new Date() })
      .where(eq(telegramBindings.id, binding.id))
    await notifyDelivery(core, row, blocked ? 'blocked' : 'failed')
    deps.log('delivery failed', { outboxId: row.id, code, kind: error.kind })
  }
}

/**
 * After a crash: a lease that never started sending is safe to retry; one that was mid-send may have reached
 * Telegram, so it becomes `unknown` for a human to reconcile instead of being resent.
 */
export async function recoverLeases(core: Core): Promise<void> {
  const now = new Date()
  await core.db
    .update(outbox)
    .set({ status: 'pending', leaseOwner: null, leaseUntil: null })
    .where(and(eq(outbox.status, 'leased'), lt(outbox.leaseUntil, now)))
  await core.db
    .update(outbox)
    .set({
      status: 'unknown',
      leaseOwner: null,
      leaseUntil: null,
      uncertaintyReason: 'worker stopped while sending',
    })
    .where(and(eq(outbox.status, 'sending'), lt(outbox.leaseUntil, now)))
}
