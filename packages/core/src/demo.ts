import { schema } from '@floorline/db'
import { DomainError } from '@floorline/domain'
import { and, asc, eq, gt, inArray, lt } from 'drizzle-orm'
import { resolveEventAccess } from './access'
import { createWebSession } from './auth'
import type { Core } from './context'
import { minutesFrom } from './context'
import { randomToken } from './crypto'
import { addEventMember } from './organisations'

const { users, organisations, orgMembers, events, telegramBindings, outbox, demoSessions, eventMembers } =
  schema

export const DEMO_CHAT_PREFIX = 'demo:'

/** True for the staged transport. Real Telegram chat ids are numeric, so these can never collide with a real chat. */
export function isDemoChat(chatId: string): boolean {
  return chatId.startsWith(DEMO_CHAT_PREFIX)
}

/**
 * Creates an isolated, expiring tenant for the public browser demo: its own org, event, three staged people and a
 * staged group whose messages are delivered by a fixture transport, never Telegram.
 */
export async function createDemoSession(core: Core, ipBucket: string) {
  if (!core.config.DEMO_ENABLED) throw new DomainError('FORBIDDEN', 'The demo is turned off')
  const tag = randomToken(6)
    .replace(/[^A-Za-z0-9]/g, 'x')
    .toLowerCase()
  const expiresAt = minutesFrom(core.now(), core.config.DEMO_TENANT_TTL_HOURS * 60)
  return core.db.transaction(async (tx) => {
    const person = async (label: string, suffix: string) => {
      const [row] = await tx
        .insert(users)
        .values({
          telegramUserId: `${DEMO_CHAT_PREFIX}${tag}:${suffix}`,
          displayLabel: label,
          usernameSnapshot: `${suffix}_${tag}`,
          isDemo: true,
        })
        .returning()
      return row!
    }
    const coordinator = await person('Maya (coordinator)', 'maya')
    const wearer = await person('Sam (speaker liaison)', 'sam')
    const runner = await person('Lee (floor runner)', 'lee')
    const [org] = await tx
      .insert(organisations)
      .values({ name: 'Staged demo org', slug: `demo-${tag}`, isDemo: true, retentionDays: 7 })
      .returning()
    await tx.insert(orgMembers).values({ orgId: org!.id, userId: coordinator.id, role: 'owner' })
    const [event] = await tx
      .insert(events)
      .values({
        orgId: org!.id,
        name: 'Staged event · browser preview',
        timezone: 'Asia/Dubai',
        status: 'active',
        isDemo: true,
        demoExpiresAt: expiresAt,
        createdBy: coordinator.id,
        reminderFirstMinutes: 2,
      })
      .returning()
    await addEventMember(tx, {
      eventId: event!.id,
      orgId: org!.id,
      userId: coordinator.id,
      role: 'owner',
      label: 'Maya (coordinator)',
    })
    const wearerMember = await addEventMember(tx, {
      eventId: event!.id,
      orgId: org!.id,
      userId: wearer.id,
      role: 'staff',
      label: 'Sam (speaker liaison)',
    })
    await addEventMember(tx, {
      eventId: event!.id,
      orgId: org!.id,
      userId: runner.id,
      role: 'staff',
      label: 'Lee (floor runner)',
    })
    await tx
      .update(eventMembers)
      .set({ voiceConsentAt: core.now() })
      .where(eq(eventMembers.id, wearerMember.id))
    await tx.insert(telegramBindings).values({
      eventId: event!.id,
      chatId: `${DEMO_CHAT_PREFIX}${tag}`,
      chatType: 'demo',
      title: 'Staged event group',
      generation: 1,
      health: 'healthy',
      linkedBy: coordinator.id,
    })
    const coordinatorSession = await createWebSession(tx, core, coordinator.id, 'demo')
    const wearerSession = await createWebSession(tx, core, wearer.id, 'demo')
    const runnerSession = await createWebSession(tx, core, runner.id, 'demo')
    await tx.insert(demoSessions).values({
      tokenHash: core.secrets.hash(coordinatorSession.token),
      eventId: event!.id,
      coordinatorUserId: coordinator.id,
      wearerUserId: wearer.id,
      ipBucket,
      expiresAt,
    })
    return {
      eventId: event!.id,
      expiresAt: expiresAt.toISOString(),
      personas: {
        coordinator: {
          userId: coordinator.id,
          label: coordinator.displayLabel,
          token: coordinatorSession.token,
        },
        wearer: { userId: wearer.id, label: wearer.displayLabel, token: wearerSession.token },
        runner: { userId: runner.id, label: runner.displayLabel, token: runnerSession.token },
      },
    }
  })
}

/** The staged group chat: exactly the texts Floorline would post, as delivered by the fixture transport. */
export async function getDemoFeed(core: Core, viewerId: string, eventId: string) {
  const access = await resolveEventAccess(core.db, eventId, viewerId)
  if (!access.event.isDemo) throw new DomainError('NOT_FOUND', 'Not a demo event')
  const rows = await core.db
    .select()
    .from(outbox)
    .where(eq(outbox.eventId, eventId))
    .orderBy(asc(outbox.createdAt))
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    status: r.status,
    text: (r.payload as { text: string }).text,
    buttons: ((r.payload as { buttons?: { text: string }[][] }).buttons ?? []).flat().map((b) => b.text),
    createdAt: r.createdAt.toISOString(),
    sentAt: r.sentAt?.toISOString() ?? null,
  }))
}

export async function countRecentDemoSessions(core: Core, ipBucket: string): Promise<number> {
  const rows = await core.db
    .select({ id: demoSessions.id })
    .from(demoSessions)
    .where(and(eq(demoSessions.ipBucket, ipBucket), gt(demoSessions.createdAt, minutesFrom(core.now(), -60))))
  return rows.length
}

export async function sweepDemoTenants(core: Core): Promise<number> {
  const expired = await core.db
    .select({ orgId: events.orgId })
    .from(events)
    .where(and(eq(events.isDemo, true), lt(events.demoExpiresAt, core.now())))
  if (expired.length === 0) return 0
  const orgIds = [...new Set(expired.map((e) => e.orgId))]
  await core.db.transaction(async (tx) => {
    const people = await tx
      .select({ userId: orgMembers.userId })
      .from(orgMembers)
      .innerJoin(users, eq(users.id, orgMembers.userId))
      .where(and(inArray(orgMembers.orgId, orgIds), eq(users.isDemo, true)))
    const demoUserIds = [...new Set(people.map((p) => p.userId))]
    const demoEventMembers = await tx
      .select({ userId: eventMembers.userId })
      .from(eventMembers)
      .innerJoin(events, eq(events.id, eventMembers.eventId))
      .where(inArray(events.orgId, orgIds))
    for (const m of demoEventMembers) if (!demoUserIds.includes(m.userId)) demoUserIds.push(m.userId)
    await tx
      .delete(organisations)
      .where(and(inArray(organisations.id, orgIds), eq(organisations.isDemo, true)))
    if (demoUserIds.length > 0) {
      await tx.delete(schema.webSessions).where(inArray(schema.webSessions.userId, demoUserIds))
      await tx.delete(users).where(and(inArray(users.id, demoUserIds), eq(users.isDemo, true)))
    }
  })
  return orgIds.length
}
