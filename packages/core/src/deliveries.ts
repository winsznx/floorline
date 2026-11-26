import { schema } from '@floorline/db'
import { DomainError } from '@floorline/domain'
import { and, asc, eq, like } from 'drizzle-orm'
import { requireCoordinator, resolveEventAccess } from './access'
import type { Core } from './context'
import { activeBinding, appendDomainEvent, enqueueTelegram } from './journal'
import { audit } from './organisations'

const { outbox, deliveryAttempts } = schema

export async function getDelivery(core: Core, viewerId: string, eventId: string, deliveryId: string) {
  const access = await resolveEventAccess(core.db, eventId, viewerId)
  const [row] = await core.db
    .select()
    .from(outbox)
    .where(and(eq(outbox.id, deliveryId), eq(outbox.eventId, eventId)))
  if (!row) throw new DomainError('NOT_FOUND', 'Delivery not found')
  if (!access.canAdminister) {
    return { id: row.id, kind: row.kind, status: row.status, revision: row.revision }
  }
  const attempts = await core.db
    .select()
    .from(deliveryAttempts)
    .where(eq(deliveryAttempts.outboxId, row.id))
    .orderBy(asc(deliveryAttempts.attemptNo))
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    revision: row.revision,
    taskId: row.taskId,
    attempts: attempts.map((a) => ({
      attemptNo: a.attemptNo,
      startedAt: a.startedAt.toISOString(),
      endedAt: a.endedAt?.toISOString() ?? null,
      result: a.result,
      providerErrorCode: a.providerErrorCode,
      durationMs: a.durationMs,
      responseMessageId: a.responseMessageId,
    })),
    providerMessageId: row.providerMessageId,
    uncertaintyReason: row.uncertaintyReason,
    resolution: row.resolution,
    text: (row.payload as { text?: string }).text ?? null,
  }
}

/**
 * Human reconciliation for deliveries whose outcome we cannot know. Marking delivered records the coordinator's
 * word, not a provider receipt; authorising a resend queues a new effect and warns about duplicates.
 */
export async function resolveDelivery(
  core: Core,
  actorId: string,
  eventId: string,
  deliveryId: string,
  resolution: 'verified_delivered' | 'manual_resend_authorized',
) {
  return core.db.transaction(async (tx) => {
    const access = await resolveEventAccess(tx, eventId, actorId, { lock: true })
    requireCoordinator(access)
    const [row] = await tx
      .select()
      .from(outbox)
      .where(and(eq(outbox.id, deliveryId), eq(outbox.eventId, eventId)))
      .for('update')
    if (!row) throw new DomainError('NOT_FOUND', 'Delivery not found')
    if (!['unknown', 'failed', 'blocked'].includes(row.status))
      throw new DomainError('INVALID_TRANSITION', `Delivery is ${row.status}; nothing to resolve`)
    let resendId: string | null = null
    if (resolution === 'manual_resend_authorized') {
      const binding = await activeBinding(tx, eventId)
      if (!binding) throw new DomainError('GROUP_NOT_LINKED', 'No linked group to resend to')
      const prior = await tx
        .select({ id: outbox.id })
        .from(outbox)
        .where(like(outbox.effectKey, `${row.effectKey}:resend:%`))
      const payload = row.payload as unknown as Parameters<typeof enqueueTelegram>[1]['payload']
      const resend = await enqueueTelegram(tx, {
        eventId,
        taskId: row.taskId,
        revision: row.revision,
        domainEventId: row.domainEventId,
        effectKey: `${row.effectKey}:resend:${prior.length + 1}`,
        kind: row.kind,
        bindingId: binding.id,
        bindingGeneration: binding.generation,
        payload: { ...payload, chatId: binding.chatId, buttons: undefined, replyToEffectKey: null },
      })
      resendId = resend.id
    }
    await tx
      .update(outbox)
      .set({
        resolution,
        resolvedBy: actorId,
        status: resolution === 'verified_delivered' ? 'sent' : row.status,
      })
      .where(eq(outbox.id, row.id))
    await appendDomainEvent(tx, {
      eventId,
      type: 'delivery.resolved',
      taskId: row.taskId,
      revision: row.revision,
      actorUserId: actorId,
      source: 'web',
      payload: { deliveryId, resolution, resendId },
    })
    await audit(tx, {
      orgId: access.event.orgId,
      eventId,
      actorUserId: actorId,
      source: 'web',
      action: 'delivery.resolve',
      targetRef: deliveryId,
      outcome: resolution,
    })
    return { resolution, resendId }
  })
}

export async function sendGroupTest(core: Core, actorId: string, eventId: string) {
  return core.db.transaction(async (tx) => {
    const access = await resolveEventAccess(tx, eventId, actorId, { lock: true })
    if (!access.canAdminister)
      throw new DomainError('FORBIDDEN', 'Only coordinators can test the integration')
    const binding = await activeBinding(tx, eventId)
    if (!binding) throw new DomainError('GROUP_NOT_LINKED', 'Link a Telegram group first')
    const journal = await appendDomainEvent(tx, {
      eventId,
      type: 'telegram.test',
      actorUserId: actorId,
      source: 'web',
    })
    const effect = await enqueueTelegram(tx, {
      eventId,
      domainEventId: journal.id,
      effectKey: `tg:test:${binding.id}:${journal.sequence}`,
      kind: 'health_test',
      bindingId: binding.id,
      bindingGeneration: binding.generation,
      payload: {
        chatId: binding.chatId,
        text: `Floorline connection check for "${access.event.name}". No action needed.`,
      },
    })
    return { deliveryId: effect.id }
  })
}
