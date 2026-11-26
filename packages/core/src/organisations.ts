import { type Executor, schema } from '@floorline/db'
import { checkText, DomainError, isValidTimeZone, LIMITS, type Role } from '@floorline/domain'
import type { TgUser } from '@floorline/telegram'
import { and, asc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm'
import { requireAdministrator, requireCoordinator, resolveEventAccess } from './access'
import type { Core } from './context'
import { minutesFrom } from './context'
import { randomToken } from './crypto'
import { activeBinding, appendDomainEvent, cancelJobsByPrefix } from './journal'

const {
  users,
  organisations,
  orgMembers,
  events,
  eventMembers,
  invitations,
  tasks,
  handoffOffers,
  deviceSessions,
  jobs,
  auditEvents,
} = schema

export type UserRow = typeof users.$inferSelect

export function telegramLabel(user: Pick<TgUser, 'first_name' | 'last_name'>): string {
  const label = [user.first_name, user.last_name].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim()
  return (label || 'Telegram user').slice(0, LIMITS.displayLabel)
}

/** Users are keyed by the immutable numeric Telegram id. Names and usernames are refreshed labels only. */
export async function upsertTelegramUser(
  db: Executor,
  tg: Pick<TgUser, 'id' | 'first_name' | 'last_name' | 'username'>,
): Promise<UserRow> {
  const [row] = await db
    .insert(users)
    .values({
      telegramUserId: String(tg.id),
      displayLabel: telegramLabel(tg),
      usernameSnapshot: tg.username?.toLowerCase() ?? null,
    })
    .onConflictDoUpdate({
      target: users.telegramUserId,
      set: { displayLabel: telegramLabel(tg), usernameSnapshot: tg.username?.toLowerCase() ?? null },
    })
    .returning()
  return row!
}

export async function findUserByTelegramId(
  db: Executor,
  telegramUserId: string | number,
): Promise<UserRow | null> {
  const [row] = await db
    .select()
    .from(users)
    .where(eq(users.telegramUserId, String(telegramUserId)))
  return row ?? null
}

export async function audit(
  db: Executor,
  input: {
    orgId?: string | null
    eventId?: string | null
    actorUserId?: string | null
    source: string
    action: string
    targetRef?: string | null
    outcome: string
    correlationId?: string | null
  },
): Promise<void> {
  await db.insert(auditEvents).values({
    orgId: input.orgId ?? null,
    eventId: input.eventId ?? null,
    actorUserId: input.actorUserId ?? null,
    source: input.source,
    action: input.action,
    targetRef: input.targetRef ?? null,
    outcome: input.outcome,
    correlationId: input.correlationId ?? null,
  })
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

export async function createOrganisation(
  core: Core,
  userId: string,
  input: { name: string; slug?: string | null },
) {
  const name = checkText('Organisation name', input.name, LIMITS.orgName)
  if (!name.ok || name.value.length < 2)
    throw new DomainError('INVALID_INPUT', name.ok ? 'Organisation name is too short' : name.reason, {
      field: 'name',
    })
  const base = input.slug ? input.slug.toLowerCase() : slugify(name.value)
  if (!/^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/.test(base))
    throw new DomainError('INVALID_INPUT', 'Slug may use lowercase letters, digits and hyphens', {
      field: 'slug',
    })
  return core.db.transaction(async (tx) => {
    let slug = base
    for (let attempt = 0; attempt < 5; attempt++) {
      const [taken] = await tx
        .select({ id: organisations.id })
        .from(organisations)
        .where(eq(organisations.slug, slug))
      if (!taken) break
      if (input.slug) throw new DomainError('INVALID_INPUT', 'That slug is taken', { field: 'slug' })
      slug = `${base}-${randomToken(3)
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .slice(0, 4)}`
    }
    const [org] = await tx
      .insert(organisations)
      .values({ name: name.value, slug, retentionDays: core.config.EVENT_RETENTION_DAYS })
      .returning()
    await tx.insert(orgMembers).values({ orgId: org!.id, userId, role: 'owner' })
    await audit(tx, {
      orgId: org!.id,
      actorUserId: userId,
      source: 'web',
      action: 'org.create',
      outcome: 'ok',
    })
    return org!
  })
}

export async function getMe(core: Core, userId: string) {
  const [user] = await core.db.select().from(users).where(eq(users.id, userId))
  if (!user || user.disabledAt) throw new DomainError('AUTH_REQUIRED', 'Sign in again')
  const orgs = await core.db
    .select({
      id: organisations.id,
      slug: organisations.slug,
      name: organisations.name,
      role: orgMembers.role,
    })
    .from(orgMembers)
    .innerJoin(organisations, eq(organisations.id, orgMembers.orgId))
    .where(
      and(eq(orgMembers.userId, userId), eq(orgMembers.status, 'active'), isNull(organisations.archivedAt)),
    )
    .orderBy(asc(organisations.name))
  const memberEvents = await core.db
    .select({
      id: events.id,
      orgId: events.orgId,
      name: events.name,
      status: events.status,
      timezone: events.timezone,
      role: eventMembers.role,
      memberCode: eventMembers.memberCode,
      label: eventMembers.displayLabel,
    })
    .from(eventMembers)
    .innerJoin(events, eq(events.id, eventMembers.eventId))
    .where(and(eq(eventMembers.userId, userId), eq(eventMembers.status, 'active')))
    .orderBy(asc(events.name))
  const ownedOrgIds = orgs.filter((o) => o.role === 'owner').map((o) => o.id)
  const ownedEvents =
    ownedOrgIds.length > 0
      ? await core.db
          .select({
            id: events.id,
            orgId: events.orgId,
            name: events.name,
            status: events.status,
            timezone: events.timezone,
          })
          .from(events)
          .where(
            and(
              inArray(events.orgId, ownedOrgIds),
              memberEvents.length > 0
                ? notInArray(
                    events.id,
                    memberEvents.map((e) => e.id),
                  )
                : undefined,
            ),
          )
      : []
  return {
    user: {
      id: user.id,
      label: user.displayLabel,
      username: user.usernameSnapshot,
      telegramUserId: user.telegramUserId,
      isDemo: user.isDemo,
    },
    organisations: orgs,
    events: [
      ...memberEvents,
      ...ownedEvents.map((e) => ({ ...e, role: 'owner' as Role, memberCode: null, label: null })),
    ],
  }
}

async function requireOrgRole(db: Executor, orgId: string, userId: string, roles: Role[]): Promise<Role> {
  const [m] = await db
    .select({ role: orgMembers.role })
    .from(orgMembers)
    .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId), eq(orgMembers.status, 'active')))
  if (!m) throw new DomainError('NOT_FOUND', 'Organisation not found')
  if (!roles.includes(m.role))
    throw new DomainError('FORBIDDEN', 'You do not have permission for this organisation')
  return m.role
}

export async function listOrgEvents(core: Core, userId: string, orgId: string) {
  await requireOrgRole(core.db, orgId, userId, ['owner', 'coordinator', 'staff'])
  const me = await getMe(core, userId)
  return me.events.filter((e) => e.orgId === orgId)
}

async function nextMemberCode(tx: Executor, eventId: string): Promise<string> {
  const [row] = await tx
    .update(events)
    .set({ nextMemberNumber: sql`${events.nextMemberNumber} + 1` })
    .where(eq(events.id, eventId))
    .returning({ n: sql<number>`${events.nextMemberNumber} - 1` })
  return `M${Number(row!.n)}`
}

export async function addEventMember(
  tx: Executor,
  input: {
    eventId: string
    orgId: string
    userId: string
    role: Role
    label: string
    status?: 'active' | 'pending_approval'
    groupVerified?: boolean
    invitedBy?: string | null
  },
) {
  await tx
    .insert(orgMembers)
    .values({
      orgId: input.orgId,
      userId: input.userId,
      role: input.role === 'owner' ? 'owner' : input.role,
      invitedBy: input.invitedBy ?? null,
    })
    .onConflictDoNothing()
  const [existing] = await tx
    .select()
    .from(eventMembers)
    .where(and(eq(eventMembers.eventId, input.eventId), eq(eventMembers.userId, input.userId)))
  if (existing) {
    if (existing.status === 'removed') {
      const [row] = await tx
        .update(eventMembers)
        .set({
          status: input.status ?? 'active',
          role: input.role,
          removedAt: null,
          groupVerified: input.groupVerified ?? existing.groupVerified,
        })
        .where(eq(eventMembers.id, existing.id))
        .returning()
      return row!
    }
    return existing
  }
  const [row] = await tx
    .insert(eventMembers)
    .values({
      eventId: input.eventId,
      userId: input.userId,
      role: input.role,
      status: input.status ?? 'active',
      displayLabel: input.label.slice(0, LIMITS.displayLabel),
      memberCode: await nextMemberCode(tx, input.eventId),
      groupVerified: input.groupVerified ?? false,
    })
    .returning()
  return row!
}

export interface EventInput {
  name: string
  timezone: string
  startsAt?: string | null
  endsAt?: string | null
}

export async function createEvent(core: Core, userId: string, orgId: string, input: EventInput) {
  const name = checkText('Event name', input.name, LIMITS.eventName)
  if (!name.ok) throw new DomainError('INVALID_INPUT', name.reason, { field: 'name' })
  if (!isValidTimeZone(input.timezone))
    throw new DomainError('INVALID_INPUT', 'Unknown time zone', { field: 'timezone' })
  const startsAt = input.startsAt ? new Date(input.startsAt) : null
  const endsAt = input.endsAt ? new Date(input.endsAt) : null
  if (startsAt && endsAt && endsAt <= startsAt)
    throw new DomainError('INVALID_INPUT', 'End must be after start', { field: 'endsAt' })
  return core.db.transaction(async (tx) => {
    const role = await requireOrgRole(tx, orgId, userId, ['owner', 'coordinator'])
    const [user] = await tx.select().from(users).where(eq(users.id, userId))
    const [event] = await tx
      .insert(events)
      .values({ orgId, name: name.value, timezone: input.timezone, startsAt, endsAt, createdBy: userId })
      .returning()
    await addEventMember(tx, {
      eventId: event!.id,
      orgId,
      userId,
      role: role === 'owner' ? 'owner' : 'coordinator',
      label: user!.displayLabel,
    })
    await appendDomainEvent(tx, {
      eventId: event!.id,
      type: 'event.created',
      actorUserId: userId,
      source: 'web',
    })
    await audit(tx, {
      orgId,
      eventId: event!.id,
      actorUserId: userId,
      source: 'web',
      action: 'event.create',
      outcome: 'ok',
    })
    return event!
  })
}

export interface EventSettingsPatch {
  name?: string
  timezone?: string
  startsAt?: string | null
  endsAt?: string | null
  remindersEnabled?: boolean
  reminderFirstMinutes?: number
  reminderRepeatMinutes?: number
  reminderMax?: number
  handoffExpiryMinutes?: number
  aiEnabled?: boolean
  voiceEnabled?: boolean
}

export async function updateEventSettings(
  core: Core,
  userId: string,
  eventId: string,
  patch: EventSettingsPatch,
) {
  return core.db.transaction(async (tx) => {
    const access = await resolveEventAccess(tx, eventId, userId, { lock: true })
    requireAdministrator(access)
    if (access.event.status === 'archived')
      throw new DomainError('EVENT_NOT_ACTIVE', 'Archived events are read-only')
    const set: Partial<typeof events.$inferInsert> = {}
    if (patch.name !== undefined) {
      const name = checkText('Event name', patch.name, LIMITS.eventName)
      if (!name.ok) throw new DomainError('INVALID_INPUT', name.reason, { field: 'name' })
      set.name = name.value
    }
    if (patch.timezone !== undefined) {
      if (!isValidTimeZone(patch.timezone))
        throw new DomainError('INVALID_INPUT', 'Unknown time zone', { field: 'timezone' })
      set.timezone = patch.timezone
    }
    if (patch.startsAt !== undefined) set.startsAt = patch.startsAt ? new Date(patch.startsAt) : null
    if (patch.endsAt !== undefined) set.endsAt = patch.endsAt ? new Date(patch.endsAt) : null
    const bounded = (field: string, value: number | undefined, min: number, max: number) => {
      if (value === undefined) return undefined
      if (!Number.isInteger(value) || value < min || value > max) {
        throw new DomainError('INVALID_INPUT', `${field} must be between ${min} and ${max}`, { field })
      }
      return value
    }
    const first = bounded('reminderFirstMinutes', patch.reminderFirstMinutes, 1, 60)
    const repeat = bounded('reminderRepeatMinutes', patch.reminderRepeatMinutes, 1, 120)
    const max = bounded('reminderMax', patch.reminderMax, 0, 5)
    const handoff = bounded('handoffExpiryMinutes', patch.handoffExpiryMinutes, 1, 30)
    if (first !== undefined) set.reminderFirstMinutes = first
    if (repeat !== undefined) set.reminderRepeatMinutes = repeat
    if (max !== undefined) set.reminderMax = max
    if (handoff !== undefined) set.handoffExpiryMinutes = handoff
    if (patch.remindersEnabled !== undefined) set.remindersEnabled = patch.remindersEnabled
    if (patch.aiEnabled !== undefined) set.aiEnabled = patch.aiEnabled
    if (patch.voiceEnabled !== undefined) set.voiceEnabled = patch.voiceEnabled
    if (Object.keys(set).length === 0) return access.event
    const [updated] = await tx.update(events).set(set).where(eq(events.id, eventId)).returning()
    await appendDomainEvent(tx, {
      eventId,
      type: 'event.settings_changed',
      actorUserId: userId,
      source: 'web',
      payload: { fields: Object.keys(set) },
    })
    return updated!
  })
}

export type LifecycleAction = 'start' | 'end' | 'reopen' | 'archive'

export async function changeEventLifecycle(
  core: Core,
  userId: string,
  eventId: string,
  action: LifecycleAction,
) {
  return core.db.transaction(async (tx) => {
    const access = await resolveEventAccess(tx, eventId, userId, { lock: true })
    requireAdministrator(access)
    const status = access.event.status
    const now = core.now()
    let next: typeof status
    switch (action) {
      case 'start': {
        if (status !== 'draft')
          throw new DomainError('INVALID_TRANSITION', `Cannot start an event that is ${status}`)
        const coordinators = await tx
          .select({ id: eventMembers.id })
          .from(eventMembers)
          .where(
            and(
              eq(eventMembers.eventId, eventId),
              eq(eventMembers.status, 'active'),
              inArray(eventMembers.role, ['owner', 'coordinator']),
            ),
          )
        if (coordinators.length === 0)
          throw new DomainError('INVALID_TRANSITION', 'Add at least one coordinator before starting')
        if (!(await activeBinding(tx, eventId)) && !access.event.isDemo) {
          throw new DomainError('GROUP_NOT_LINKED', 'Link a Telegram group before starting the event')
        }
        next = 'active'
        break
      }
      case 'end': {
        if (status !== 'active')
          throw new DomainError('INVALID_TRANSITION', `Cannot end an event that is ${status}`)
        next = 'ended'
        const taskIds = (await tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.eventId, eventId))).map(
          (t) => t.id,
        )
        for (const id of taskIds) await cancelJobsByPrefix(tx, `reminder:${id}:`, 'event ended')
        if (taskIds.length > 0) {
          await tx
            .update(handoffOffers)
            .set({ status: 'cancelled', resolvedAt: now })
            .where(and(inArray(handoffOffers.taskId, taskIds), eq(handoffOffers.status, 'pending')))
        }
        break
      }
      case 'reopen':
        if (status !== 'ended')
          throw new DomainError('INVALID_TRANSITION', 'Only ended events can be reopened')
        next = 'active'
        break
      case 'archive':
        if (status !== 'ended' && status !== 'draft')
          throw new DomainError('INVALID_TRANSITION', 'End the event before archiving it')
        next = 'archived'
        break
    }
    const [updated] = await tx
      .update(events)
      .set({
        status: next,
        endedAt: action === 'end' ? now : action === 'reopen' ? null : access.event.endedAt,
      })
      .where(eq(events.id, eventId))
      .returning()
    await appendDomainEvent(tx, {
      eventId,
      type: `event.${action === 'start' ? 'started' : action === 'end' ? 'ended' : action === 'reopen' ? 'reopened' : 'archived'}`,
      actorUserId: userId,
      source: 'web',
      audience: null,
    })
    await audit(tx, {
      orgId: access.event.orgId,
      eventId,
      actorUserId: userId,
      source: 'web',
      action: `event.${action}`,
      outcome: 'ok',
    })
    return updated!
  })
}

export async function getEventSummary(core: Core, userId: string, eventId: string) {
  const access = await resolveEventAccess(core.db, eventId, userId)
  const binding = await activeBinding(core.db, eventId)
  const e = access.event
  return {
    id: e.id,
    orgId: e.orgId,
    name: e.name,
    timezone: e.timezone,
    status: e.status,
    startsAt: e.startsAt?.toISOString() ?? null,
    endsAt: e.endsAt?.toISOString() ?? null,
    isDemo: e.isDemo,
    settings: {
      remindersEnabled: e.remindersEnabled,
      reminderFirstMinutes: e.reminderFirstMinutes,
      reminderRepeatMinutes: e.reminderRepeatMinutes,
      reminderMax: e.reminderMax,
      handoffExpiryMinutes: e.handoffExpiryMinutes,
      aiEnabled: e.aiEnabled,
      voiceEnabled: e.voiceEnabled,
    },
    viewer: {
      role: access.member?.role ?? access.orgRole,
      memberId: access.member?.id ?? null,
      memberCode: access.member?.memberCode ?? null,
      isCoordinator: access.isCoordinator,
      canAdminister: access.canAdminister,
      voiceConsent: Boolean(access.member?.voiceConsentAt),
    },
    telegram: binding
      ? {
          linked: true,
          title: binding.title,
          health: binding.health,
          lastInboundAt: binding.lastInboundAt?.toISOString() ?? null,
          lastOutboundAt: binding.lastOutboundAt?.toISOString() ?? null,
        }
      : {
          linked: false,
          title: null,
          health: 'disconnected' as const,
          lastInboundAt: null,
          lastOutboundAt: null,
        },
  }
}

export async function listMembers(core: Core, viewerId: string, eventId: string) {
  const access = await resolveEventAccess(core.db, eventId, viewerId)
  const rows = await core.db
    .select({ m: eventMembers, u: users })
    .from(eventMembers)
    .innerJoin(users, eq(users.id, eventMembers.userId))
    .where(
      and(
        eq(eventMembers.eventId, eventId),
        access.canAdminister ? undefined : eq(eventMembers.status, 'active'),
      ),
    )
    .orderBy(asc(eventMembers.joinedAt))
  const devices = access.canAdminister
    ? await core.db
        .select({ userId: deviceSessions.userId, lastSeenAt: deviceSessions.lastSeenAt })
        .from(deviceSessions)
        .where(and(eq(deviceSessions.eventId, eventId), isNull(deviceSessions.revokedAt)))
    : []
  return rows.map(({ m, u }) => ({
    id: m.id,
    userId: m.userId,
    label: m.displayLabel,
    memberCode: m.memberCode,
    role: m.role,
    ...(access.canAdminister
      ? {
          status: m.status,
          username: u.usernameSnapshot,
          groupVerified: m.groupVerified,
          joinedAt: m.joinedAt.toISOString(),
          pairedDevices: devices.filter((d) => d.userId === m.userId).length,
        }
      : {}),
  }))
}

export async function updateMember(
  core: Core,
  actorId: string,
  eventId: string,
  memberId: string,
  patch: { role?: Role; status?: 'active' | 'removed'; displayLabel?: string },
) {
  return core.db.transaction(async (tx) => {
    const access = await resolveEventAccess(tx, eventId, actorId, { lock: true })
    requireAdministrator(access)
    const [member] = await tx
      .select()
      .from(eventMembers)
      .where(and(eq(eventMembers.id, memberId), eq(eventMembers.eventId, eventId)))
      .for('update')
    if (!member) throw new DomainError('NOT_FOUND', 'Member not found')
    const actorIsOwner = access.orgRole === 'owner' || access.member?.role === 'owner'
    if (member.userId === actorId && patch.role && patch.role !== member.role)
      throw new DomainError('FORBIDDEN', 'You cannot change your own role')
    if (patch.role === 'owner' && !actorIsOwner)
      throw new DomainError('FORBIDDEN', 'Only owners can grant the owner role')
    if (member.role === 'owner' && !actorIsOwner)
      throw new DomainError('FORBIDDEN', 'Only owners can change another owner')
    if (patch.status === 'removed' || (patch.role && patch.role !== 'owner' && member.role === 'owner')) {
      const owners = await tx
        .select({ id: orgMembers.userId })
        .from(orgMembers)
        .where(
          and(
            eq(orgMembers.orgId, access.event.orgId),
            eq(orgMembers.role, 'owner'),
            eq(orgMembers.status, 'active'),
          ),
        )
      if (member.role === 'owner' && owners.length <= 1 && owners[0]?.id === member.userId) {
        throw new DomainError('FORBIDDEN', 'An organisation needs at least one owner')
      }
    }
    const set: Partial<typeof eventMembers.$inferInsert> = {}
    if (patch.role) set.role = patch.role
    if (patch.displayLabel !== undefined) {
      const label = checkText('Display name', patch.displayLabel, LIMITS.displayLabel)
      if (!label.ok) throw new DomainError('INVALID_INPUT', label.reason, { field: 'displayLabel' })
      set.displayLabel = label.value
    }
    if (patch.status) {
      set.status = patch.status
      set.removedAt = patch.status === 'removed' ? core.now() : null
    }
    const [updated] = await tx.update(eventMembers).set(set).where(eq(eventMembers.id, memberId)).returning()
    if (patch.status === 'removed') await detachRemovedMember(tx, core, eventId, member.userId, actorId)
    await appendDomainEvent(tx, {
      eventId,
      type: 'member.updated',
      actorUserId: actorId,
      source: 'web',
      audience: [member.userId],
      payload: { memberId, fields: Object.keys(set) },
    })
    return updated!
  })
}

/** A removed assignee's open work becomes visibly unassigned; nothing is silently reassigned. */
async function detachRemovedMember(
  tx: Executor,
  core: Core,
  eventId: string,
  userId: string,
  actorId: string,
) {
  const now = core.now()
  const affected = await tx
    .update(tasks)
    .set({
      status: 'unassigned',
      assigneeUserId: null,
      acceptedRevision: null,
      updatedAt: now,
      statusChangedAt: now,
    })
    .where(
      and(
        eq(tasks.eventId, eventId),
        eq(tasks.assigneeUserId, userId),
        inArray(tasks.status, ['pending', 'accepted', 'in_progress', 'reconfirm', 'declined']),
      ),
    )
    .returning({ id: tasks.id, revision: tasks.currentRevision })
  for (const task of affected) {
    await cancelJobsByPrefix(tx, `reminder:${task.id}:`, 'assignee removed')
    await appendDomainEvent(tx, {
      eventId,
      type: 'task.unassigned',
      taskId: task.id,
      revision: task.revision,
      actorUserId: actorId,
      source: 'system',
      payload: { reason: 'assignee removed' },
    })
  }
  await tx
    .update(handoffOffers)
    .set({ status: 'cancelled', resolvedAt: now })
    .where(and(eq(handoffOffers.toUserId, userId), eq(handoffOffers.status, 'pending')))
  await tx
    .update(deviceSessions)
    .set({ revokedAt: now, revokedReason: 'membership removed' })
    .where(
      and(
        eq(deviceSessions.eventId, eventId),
        eq(deviceSessions.userId, userId),
        isNull(deviceSessions.revokedAt),
      ),
    )
}

export async function recordVoiceConsent(core: Core, userId: string, eventId: string, consent: boolean) {
  const access = await resolveEventAccess(core.db, eventId, userId)
  if (!access.member) throw new DomainError('FORBIDDEN', 'You are not a member of this event')
  await core.db
    .update(eventMembers)
    .set({ voiceConsentAt: consent ? core.now() : null })
    .where(eq(eventMembers.id, access.member.id))
}

// ---------------------------------------------------------------------------------------------- invitations

export async function createInvitation(
  core: Core,
  actorId: string,
  eventId: string,
  input: {
    role: Role
    maxUses?: number
    expiresHours?: number
    targetTelegramUserId?: string | null
    requiresApproval?: boolean
  },
) {
  const access = await resolveEventAccess(core.db, eventId, actorId)
  requireAdministrator(access)
  if (input.role === 'owner')
    throw new DomainError('INVALID_INPUT', 'Invite owners from organisation settings')
  if (input.role === 'coordinator' && !access.canAdminister)
    throw new DomainError('FORBIDDEN', 'Only coordinators can invite coordinators')
  const maxUses = input.maxUses ?? 1
  const hours = input.expiresHours ?? 24
  if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 200)
    throw new DomainError('INVALID_INPUT', 'Uses must be between 1 and 200', { field: 'maxUses' })
  if (!Number.isFinite(hours) || hours <= 0 || hours > 24 * 14)
    throw new DomainError('INVALID_INPUT', 'Expiry must be within 14 days', { field: 'expiresHours' })
  if (input.targetTelegramUserId && !/^\d{1,20}$/.test(input.targetTelegramUserId)) {
    throw new DomainError('INVALID_INPUT', 'Telegram user id must be numeric', {
      field: 'targetTelegramUserId',
    })
  }
  const token = randomToken(24)
  const [row] = await core.db
    .insert(invitations)
    .values({
      orgId: access.event.orgId,
      eventId,
      role: input.role,
      tokenHash: core.secrets.hash(token),
      targetTelegramUserId: input.targetTelegramUserId ?? null,
      requiresApproval: input.targetTelegramUserId ? false : (input.requiresApproval ?? true),
      maxUses,
      createdBy: actorId,
      expiresAt: minutesFrom(core.now(), hours * 60),
    })
    .returning()
  await audit(core.db, {
    orgId: access.event.orgId,
    eventId,
    actorUserId: actorId,
    source: 'web',
    action: 'invitation.create',
    targetRef: row!.id,
    outcome: 'ok',
  })
  return { invitation: row!, token }
}

export async function listInvitations(core: Core, actorId: string, eventId: string) {
  const access = await resolveEventAccess(core.db, eventId, actorId)
  requireAdministrator(access)
  const rows = await core.db
    .select()
    .from(invitations)
    .where(eq(invitations.eventId, eventId))
    .orderBy(asc(invitations.createdAt))
  const now = core.now()
  return rows.map((r) => ({
    id: r.id,
    role: r.role,
    uses: r.uses,
    maxUses: r.maxUses,
    requiresApproval: r.requiresApproval,
    targeted: Boolean(r.targetTelegramUserId),
    expiresAt: r.expiresAt.toISOString(),
    state: r.revokedAt ? 'revoked' : r.expiresAt <= now ? 'expired' : r.uses >= r.maxUses ? 'used' : 'open',
  }))
}

export async function revokeInvitation(core: Core, actorId: string, eventId: string, invitationId: string) {
  const access = await resolveEventAccess(core.db, eventId, actorId)
  requireAdministrator(access)
  await core.db
    .update(invitations)
    .set({ revokedAt: core.now() })
    .where(and(eq(invitations.id, invitationId), eq(invitations.eventId, eventId)))
}

export async function previewInvitation(core: Core, token: string) {
  const [row] = await core.db
    .select({ inv: invitations, eventName: events.name, orgName: organisations.name })
    .from(invitations)
    .innerJoin(events, eq(events.id, invitations.eventId))
    .innerJoin(organisations, eq(organisations.id, invitations.orgId))
    .where(eq(invitations.tokenHash, core.secrets.hash(token)))
  const now = core.now()
  if (!row || row.inv.revokedAt || row.inv.expiresAt <= now || row.inv.uses >= row.inv.maxUses) {
    throw new DomainError(
      'CHALLENGE_EXPIRED',
      'This invitation is no longer valid. Ask your coordinator for a new link.',
    )
  }
  return { eventName: row.eventName, orgName: row.orgName, role: row.inv.role, eventId: row.inv.eventId }
}

/**
 * Redeems an invitation for the signed-in Telegram identity. Open links put the person in pending_approval
 * unless the coordinator targeted their numeric id or the bot verified they are in the linked group.
 */
export async function acceptInvitation(
  core: Core,
  userId: string,
  token: string,
  options: { groupVerified: boolean },
) {
  return core.db.transaction(async (tx) => {
    const [inv] = await tx
      .select()
      .from(invitations)
      .where(eq(invitations.tokenHash, core.secrets.hash(token)))
      .for('update')
    const now = core.now()
    if (!inv || inv.revokedAt || inv.expiresAt <= now || inv.uses >= inv.maxUses) {
      throw new DomainError(
        'CHALLENGE_EXPIRED',
        'This invitation is no longer valid. Ask your coordinator for a new link.',
      )
    }
    const [user] = await tx.select().from(users).where(eq(users.id, userId))
    if (inv.targetTelegramUserId && inv.targetTelegramUserId !== user!.telegramUserId) {
      throw new DomainError('FORBIDDEN', 'This invitation was issued to a different Telegram account')
    }
    const [event] = await tx.select().from(events).where(eq(events.id, inv.eventId))
    if (!event || event.status === 'archived' || event.status === 'ended')
      throw new DomainError('EVENT_NOT_ACTIVE', 'This event is closed')
    const autoApprove = Boolean(inv.targetTelegramUserId) || !inv.requiresApproval || options.groupVerified
    const member = await addEventMember(tx, {
      eventId: inv.eventId,
      orgId: inv.orgId,
      userId,
      role: inv.role,
      label: user!.displayLabel,
      status: autoApprove ? 'active' : 'pending_approval',
      groupVerified: options.groupVerified,
      invitedBy: inv.createdBy,
    })
    await tx
      .update(invitations)
      .set({ uses: sql`${invitations.uses} + 1` })
      .where(eq(invitations.id, inv.id))
    await appendDomainEvent(tx, {
      eventId: inv.eventId,
      type: 'member.joined',
      actorUserId: userId,
      source: 'web',
      audience: [userId],
      payload: { status: member.status },
    })
    return {
      eventId: inv.eventId,
      eventName: event.name,
      status: member.status,
      memberCode: member.memberCode,
    }
  })
}

export async function approveMember(core: Core, actorId: string, eventId: string, memberId: string) {
  return core.db.transaction(async (tx) => {
    const access = await resolveEventAccess(tx, eventId, actorId, { lock: true })
    requireCoordinator(access)
    const [updated] = await tx
      .update(eventMembers)
      .set({ status: 'active' })
      .where(
        and(
          eq(eventMembers.id, memberId),
          eq(eventMembers.eventId, eventId),
          eq(eventMembers.status, 'pending_approval'),
        ),
      )
      .returning()
    if (!updated) throw new DomainError('NOT_FOUND', 'No pending member to approve')
    await appendDomainEvent(tx, {
      eventId,
      type: 'member.approved',
      actorUserId: actorId,
      source: 'web',
      audience: [updated.userId],
      payload: { memberId },
    })
    return updated
  })
}

/** Resolves `@handle` or `M3` among this event's active, linked members. Never guesses between candidates. */
export async function resolveMemberReference(db: Executor, eventId: string, ref: string) {
  const code = /^M\d+$/i.test(ref) ? ref.toUpperCase() : null
  const rows = await db
    .select({ userId: eventMembers.userId, label: eventMembers.displayLabel, code: eventMembers.memberCode })
    .from(eventMembers)
    .innerJoin(users, eq(users.id, eventMembers.userId))
    .where(
      and(
        eq(eventMembers.eventId, eventId),
        eq(eventMembers.status, 'active'),
        code ? eq(eventMembers.memberCode, code) : eq(users.usernameSnapshot, ref.toLowerCase()),
      ),
    )
  if (rows.length === 0) {
    throw new DomainError(
      'AMBIGUOUS_ASSIGNEE',
      `No active event member matches ${code ?? `@${ref}`}. Invite them first or use their member code.`,
    )
  }
  if (rows.length > 1)
    throw new DomainError(
      'AMBIGUOUS_ASSIGNEE',
      `More than one member matches @${ref}. Use the member code instead.`,
    )
  return rows[0]!
}

export async function pendingJobCount(db: Executor): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(jobs)
    .where(eq(jobs.status, 'scheduled'))
  return Number(row?.n ?? 0)
}
