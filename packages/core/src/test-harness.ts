import { createDatabase, type DatabaseHandle, runMigrations, schema } from '@floorline/db'
import { sql } from 'drizzle-orm'
import { loadConfig } from './config'
import type { Core } from './context'
import { Secrets } from './crypto'
import { addEventMember, createEvent, createOrganisation, upsertTelegramUser } from './organisations'

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://floorline:floorline@localhost:5434/floorline_test'

export interface Harness {
  core: Core
  handle: DatabaseHandle
  clock: { now: Date }
  close: () => Promise<void>
}

export async function createHarness(): Promise<Harness> {
  await runMigrations(TEST_DATABASE_URL)
  const handle = createDatabase(TEST_DATABASE_URL, { max: 8 })
  const config = loadConfig({
    NODE_ENV: 'test',
    APP_ENV: 'test',
    DATABASE_URL: TEST_DATABASE_URL,
    API_PUBLIC_URL: 'http://localhost:4100',
    WEB_ORIGIN: 'http://localhost:3000',
    GLASSES_ORIGIN: 'http://localhost:5173',
    SESSION_SECRET: 'test-session-secret-test-session-secret-0000',
    TOKEN_HASH_PEPPER: 'test-pepper-test-pepper-test-pepper-0000000',
    TELEGRAM_BOT_TOKEN: '123456:AAAbbbCCCdddEEEfffGGGhhhIIIjjjKKKlll',
    TELEGRAM_BOT_USERNAME: 'floorline_test_bot',
    TELEGRAM_TRANSPORT: 'disabled',
    STT_API_KEY: 'test',
  })
  const clock = { now: new Date('2026-11-27T08:00:00Z') }
  const core: Core = {
    db: handle.db,
    config,
    secrets: new Secrets(config.TOKEN_HASH_PEPPER, config.SESSION_SECRET),
    now: () => new Date(clock.now),
  }
  return { core, handle, clock, close: () => handle.close() }
}

export async function resetDatabase(h: Harness): Promise<void> {
  const tables = Object.values(schema)
    .filter(
      (v): v is typeof schema.users => typeof v === 'object' && v !== null && Symbol.for('drizzle:Name') in v,
    )
    .map((t) => (t as unknown as Record<symbol, string>)[Symbol.for('drizzle:Name')])
  await h.handle.db.execute(
    sql.raw(`truncate ${tables.map((t) => `"${t}"`).join(', ')} restart identity cascade`),
  )
}

let telegramIds = 1000

export async function seedEvent(h: Harness, options: { linkGroup?: boolean } = {}) {
  const tg = (name: string, username: string) =>
    upsertTelegramUser(h.core.db, { id: telegramIds++, first_name: name, username })
  const owner = await tg('Ola Coordinator', `coord${telegramIds}`)
  const liaison = await tg('Speaker Liaison', `liaison${telegramIds}`)
  const runner = await tg('Floor Runner', `runner${telegramIds}`)
  const outsider = await tg('Outside Person', `outsider${telegramIds}`)
  const org = await createOrganisation(h.core, owner.id, { name: `Test Org ${telegramIds}` })
  const event = await createEvent(h.core, owner.id, org.id, { name: 'Summit Day 1', timezone: 'Asia/Dubai' })
  await h.core.db.transaction(async (tx) => {
    await addEventMember(tx, {
      eventId: event.id,
      orgId: org.id,
      userId: liaison.id,
      role: 'staff',
      label: 'Speaker Liaison',
    })
    await addEventMember(tx, {
      eventId: event.id,
      orgId: org.id,
      userId: runner.id,
      role: 'staff',
      label: 'Floor Runner',
    })
    if (options.linkGroup) {
      await tx.insert(schema.telegramBindings).values({
        eventId: event.id,
        chatId: `-100${telegramIds}`,
        chatType: 'supergroup',
        title: 'Summit floor team',
        generation: 1,
        health: 'healthy',
        linkedBy: owner.id,
      })
    }
    await tx.update(schema.events).set({ status: 'active' }).where(sql`${schema.events.id} = ${event.id}`)
  })
  return { owner, liaison, runner, outsider, org, event }
}
