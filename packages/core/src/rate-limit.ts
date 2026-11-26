import { schema } from '@floorline/db'
import { DomainError } from '@floorline/domain'
import { lt, sql } from 'drizzle-orm'
import type { Core } from './context'

const { rateLimits } = schema

/**
 * Fixed-window counter stored in Postgres so every API instance shares it.
 * Throws RATE_LIMITED with a retry hint once the window's budget is spent.
 */
export async function consumeRateLimit(
  core: Core,
  bucket: string,
  limit: number,
  windowSeconds: number,
): Promise<void> {
  const nowMs = core.now().getTime()
  const windowMs = windowSeconds * 1000
  const windowStart = new Date(Math.floor(nowMs / windowMs) * windowMs)
  const [row] = await core.db
    .insert(rateLimits)
    .values({ bucket, windowStart, count: 1 })
    .onConflictDoUpdate({
      target: [rateLimits.bucket, rateLimits.windowStart],
      set: { count: sql`${rateLimits.count} + 1` },
    })
    .returning({ count: rateLimits.count })
  if ((row?.count ?? 0) > limit) {
    const retryAfter = Math.ceil((windowStart.getTime() + windowMs - nowMs) / 1000)
    throw new DomainError('RATE_LIMITED', `Too many requests. Try again in ${retryAfter} s.`, {
      retryAfterSeconds: retryAfter,
    })
  }
}

export async function sweepRateLimits(core: Core): Promise<void> {
  await core.db
    .delete(rateLimits)
    .where(lt(rateLimits.windowStart, new Date(core.now().getTime() - 3_600_000)))
}
