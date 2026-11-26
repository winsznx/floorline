import { randomUUID } from 'node:crypto'
import {
  type Core,
  loadConfig,
  pendingUpdates,
  persistUpdate,
  processStoredUpdate,
  Secrets,
  sweepDemoTenants,
  sweepDrafts,
  sweepRateLimits,
} from '@floorline/core'
import { createDatabase, schema } from '@floorline/db'
import { ALLOWED_UPDATES, TelegramClient, TelegramError } from '@floorline/telegram'
import { and, lt, sql } from 'drizzle-orm'
import pino from 'pino'
import { claimJobs, runJob } from './jobs'
import { claimDue, deliver, recoverLeases } from './outbox'

const config = loadConfig()
const log = pino({ level: config.LOG_LEVEL })
const handle = createDatabase(config.DATABASE_URL, { max: 6, applicationName: 'floorline-worker' })
const core: Core = {
  db: handle.db,
  config,
  secrets: new Secrets(config.TOKEN_HASH_PEPPER, config.SESSION_SECRET),
  now: () => new Date(),
}
const telegram =
  config.telegramEnabled && config.TELEGRAM_BOT_TOKEN
    ? new TelegramClient({ token: config.TELEGRAM_BOT_TOKEN })
    : null
const botId = telegram?.botId ?? null
const workerId = `worker-${randomUUID().slice(0, 8)}`
const logFn = (msg: string, fields?: Record<string, unknown>) => log.warn(fields ?? {}, msg)
let running = true

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Runs a loop body forever, logging failures and backing off instead of dying. */
async function loop(name: string, intervalMs: number, body: () => Promise<boolean | undefined>) {
  while (running) {
    let busy = false
    try {
      busy = (await body()) === true
    } catch (error) {
      log.error({ err: error, loop: name }, 'loop iteration failed')
      await sleep(Math.min(intervalMs * 5, 5000))
    }
    if (!busy) await sleep(intervalMs)
  }
}

async function pollTelegram() {
  if (!telegram || !botId) return
  try {
    await telegram.deleteWebhook(false)
  } catch (error) {
    log.error({ err: error }, 'could not clear webhook before polling')
  }
  let offset: number | undefined
  const [last] = await core.db
    .select({ max: sql<number>`max(${schema.telegramUpdates.updateId})` })
    .from(schema.telegramUpdates)
    .where(sql`${schema.telegramUpdates.botId} = ${botId}`)
  if (last?.max) offset = Number(last.max) + 1
  log.info({ offset }, 'telegram polling started')
  while (running) {
    try {
      const updates = await telegram.getUpdates({ offset, timeout: 25, allowed_updates: ALLOWED_UPDATES })
      for (const update of updates) {
        await persistUpdate(core, botId, update)
        offset = update.update_id + 1
      }
    } catch (error) {
      const wait =
        error instanceof TelegramError && error.retryAfterSeconds ? error.retryAfterSeconds * 1000 : 3000
      log.warn({ code: error instanceof TelegramError ? error.errorCode : null }, 'getUpdates failed')
      await sleep(wait)
    }
  }
}

async function processUpdates(): Promise<boolean> {
  if (!telegram || !botId) return false
  const batch = await pendingUpdates(core, botId)
  for (const item of batch)
    await processStoredUpdate({ core, telegram, log: logFn }, botId, Number(item.updateId))
  return batch.length > 0
}

async function sendOutbox(): Promise<boolean> {
  const rows = await claimDue({ core, telegram, workerId, log: logFn })
  for (const row of rows) await deliver({ core, telegram, workerId, log: logFn }, row)
  return rows.length > 0
}

async function runJobs(): Promise<boolean> {
  const batch = await claimJobs({ core, telegram, workerId, log: logFn })
  for (const job of batch) await runJob({ core, telegram, workerId, log: logFn }, job)
  return batch.length > 0
}

async function heartbeat() {
  await core.db
    .insert(schema.serviceHeartbeats)
    .values({
      name: 'worker',
      beatAt: new Date(),
      buildSha: config.BUILD_SHA,
      details: { workerId, telegram: config.TELEGRAM_TRANSPORT },
    })
    .onConflictDoUpdate({
      target: schema.serviceHeartbeats.name,
      set: {
        beatAt: new Date(),
        buildSha: config.BUILD_SHA,
        details: { workerId, telegram: config.TELEGRAM_TRANSPORT },
      },
    })
}

async function sweep() {
  await recoverLeases(core)
  const drafts = await sweepDrafts(core)
  await sweepRateLimits(core)
  const demos = await sweepDemoTenants(core)
  const now = new Date()
  await core.db.delete(schema.telegramUpdates).where(lt(schema.telegramUpdates.expiresAt, now))
  await core.db.delete(schema.idempotencyRecords).where(lt(schema.idempotencyRecords.expiresAt, now))
  await core.db
    .delete(schema.actionTokens)
    .where(lt(schema.actionTokens.expiresAt, new Date(now.getTime() - 24 * 3_600_000)))
  await core.db
    .update(schema.authChallenges)
    .set({ state: 'expired' })
    .where(
      and(
        lt(schema.authChallenges.expiresAt, now),
        sql`${schema.authChallenges.state} in ('pending','awaiting_approval','approved')`,
      ),
    )
  if (drafts.purgedAudio + drafts.expiredVoice + drafts.expiredInstructions + demos > 0)
    log.info({ ...drafts, demos }, 'retention sweep')
}

process.on('SIGTERM', () => {
  running = false
})
process.on('SIGINT', () => {
  running = false
})

log.info(
  {
    workerId,
    telegram: config.TELEGRAM_TRANSPORT,
    telegramEnabled: config.telegramEnabled,
    build: config.BUILD_SHA,
  },
  'worker starting',
)
await recoverLeases(core)
const loops = [
  loop('heartbeat', 10_000, heartbeat),
  loop('updates', 300, processUpdates),
  loop('outbox', 300, sendOutbox),
  loop('jobs', 1000, runJobs),
  loop('sweep', 60_000, sweep),
]
if (config.TELEGRAM_TRANSPORT === 'polling') loops.push(pollTelegram())
await Promise.all(loops)
await handle.close()
log.info('worker stopped')
