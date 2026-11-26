import { type Executor, schema } from '@floorline/db'
import type { InputSource } from '@floorline/domain'
import { and, eq, inArray, like, sql } from 'drizzle-orm'

const { events, domainEvents, outbox, jobs, telegramBindings } = schema

export const NOTIFY_CHANNEL = 'floorline_events'

export interface DomainEventInput {
  eventId: string
  type: string
  taskId?: string | null
  revision?: number | null
  actorUserId?: string | null
  source: InputSource
  /** User ids (besides coordinators) allowed to see this change. Null means coordinators only. */
  audience?: string[] | null
  payload?: Record<string, unknown>
}

/**
 * Appends to the per-event journal with a gapless-per-event sequence and queues a NOTIFY that Postgres
 * delivers only if the surrounding transaction commits.
 */
export async function appendDomainEvent(
  tx: Executor,
  input: DomainEventInput,
): Promise<{ id: string; sequence: number }> {
  const [row] = await tx
    .update(events)
    .set({ nextSequence: sql`${events.nextSequence} + 1` })
    .where(eq(events.id, input.eventId))
    .returning({ sequence: sql<number>`${events.nextSequence} - 1` })
  if (!row) throw new Error('event missing while appending journal entry')
  const sequence = Number(row.sequence)
  const [inserted] = await tx
    .insert(domainEvents)
    .values({
      eventId: input.eventId,
      sequence,
      taskId: input.taskId ?? null,
      revision: input.revision ?? null,
      type: input.type,
      actorUserId: input.actorUserId ?? null,
      source: input.source,
      audience: input.audience ?? null,
      payload: input.payload ?? {},
    })
    .returning({ id: domainEvents.id })
  const notice = JSON.stringify({
    eventId: input.eventId,
    sequence,
    taskId: input.taskId ?? null,
    revision: input.revision ?? null,
    type: input.type,
    audience: input.audience ?? null,
  })
  await tx.execute(sql`select pg_notify(${NOTIFY_CHANNEL}, ${notice})`)
  return { id: inserted!.id, sequence }
}

export interface TelegramEffectPayload {
  chatId: string
  text: string
  /** Reply to a known provider message, or to the message another effect produced once it is sent. */
  replyToMessageId?: string | null
  replyToEffectKey?: string | null
  buttons?: { text: string; token?: string; url?: string }[][]
  /** Record the provider message id on the task as its status card. */
  recordAsSummary?: boolean
  /** Edit this bot-owned message instead of sending a new one. */
  editMessageId?: string | null
}

export interface EffectInput {
  eventId: string
  taskId?: string | null
  revision?: number | null
  domainEventId?: string | null
  effectKey: string
  kind: string
  bindingId: string
  bindingGeneration: number
  payload: TelegramEffectPayload
}

export async function enqueueTelegram(
  tx: Executor,
  input: EffectInput,
): Promise<{ id: string; effectKey: string }> {
  const [row] = await tx
    .insert(outbox)
    .values({
      eventId: input.eventId,
      taskId: input.taskId ?? null,
      revision: input.revision ?? null,
      domainEventId: input.domainEventId ?? null,
      effectKey: input.effectKey,
      kind: input.kind,
      operation: input.payload.editMessageId ? 'editMessageText' : 'sendMessage',
      bindingId: input.bindingId,
      bindingGeneration: input.bindingGeneration,
      destination: `telegram:${input.payload.chatId}`,
      payload: input.payload as unknown as Record<string, unknown>,
    })
    .onConflictDoNothing({ target: outbox.effectKey })
    .returning({ id: outbox.id })
  if (row) return { id: row.id, effectKey: input.effectKey }
  const [existing] = await tx
    .select({ id: outbox.id })
    .from(outbox)
    .where(eq(outbox.effectKey, input.effectKey))
  return { id: existing!.id, effectKey: input.effectKey }
}

export async function activeBinding(tx: Executor, eventId: string) {
  const [binding] = await tx
    .select()
    .from(telegramBindings)
    .where(and(eq(telegramBindings.eventId, eventId), eq(telegramBindings.state, 'active')))
  return binding ?? null
}

export async function scheduleJob(
  tx: Executor,
  input: { kind: string; idempotencyKey: string; scheduledAt: Date; payload: Record<string, unknown> },
): Promise<void> {
  await tx
    .insert(jobs)
    .values({
      kind: input.kind,
      idempotencyKey: input.idempotencyKey,
      scheduledAt: input.scheduledAt,
      payload: input.payload,
    })
    .onConflictDoNothing({ target: jobs.idempotencyKey })
}

export async function cancelJobsByPrefix(tx: Executor, prefix: string, reason: string): Promise<void> {
  await tx
    .update(jobs)
    .set({ status: 'cancelled', skippedReason: reason, finishedAt: new Date() })
    .where(and(like(jobs.idempotencyKey, `${prefix}%`), inArray(jobs.status, ['scheduled'])))
}
