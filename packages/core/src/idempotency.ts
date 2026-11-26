import { type Executor, schema } from '@floorline/db'
import { DomainError } from '@floorline/domain'
import { and, eq } from 'drizzle-orm'
import { sha256 } from './crypto'

const { idempotencyRecords } = schema

export interface MutationOutcome {
  taskId: string
  appliedRevision: number
  action: string
  effectIds: string[]
  noChange?: boolean
}

export interface IdempotencyKey {
  eventId: string
  actorUserId: string
  mutationId: string
  operation: string
  payload: unknown
}

const RETENTION_MS = 7 * 24 * 3_600_000

/**
 * Runs `work` once per (event, actor, mutationId). A retry with the same payload gets the stored outcome back;
 * the same id with a different payload is a client bug and is refused. Must run inside the event-locked transaction.
 */
export async function withIdempotency(
  tx: Executor,
  key: IdempotencyKey,
  now: Date,
  work: () => Promise<MutationOutcome>,
): Promise<MutationOutcome & { replayed: boolean }> {
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(key.mutationId)) {
    throw new DomainError('INVALID_INPUT', 'mutationId must be 8 to 80 URL-safe characters')
  }
  const payloadHash = sha256(JSON.stringify([key.operation, key.payload]))
  const [existing] = await tx
    .select()
    .from(idempotencyRecords)
    .where(
      and(
        eq(idempotencyRecords.eventId, key.eventId),
        eq(idempotencyRecords.actorUserId, key.actorUserId),
        eq(idempotencyRecords.mutationId, key.mutationId),
      ),
    )
  if (existing) {
    if (existing.payloadHash !== payloadHash || existing.operation !== key.operation) {
      throw new DomainError('IDEMPOTENCY_CONFLICT', 'This request id was already used for a different action')
    }
    return { ...(existing.result as unknown as MutationOutcome), replayed: true }
  }
  const outcome = await work()
  await tx.insert(idempotencyRecords).values({
    eventId: key.eventId,
    actorUserId: key.actorUserId,
    mutationId: key.mutationId,
    payloadHash,
    operation: key.operation,
    result: outcome as unknown as Record<string, unknown>,
    expiresAt: new Date(now.getTime() + RETENTION_MS),
  })
  return { ...outcome, replayed: false }
}
