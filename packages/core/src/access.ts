import { type Executor, schema } from '@floorline/db'
import { DomainError, type Role } from '@floorline/domain'
import { and, eq } from 'drizzle-orm'

const { events, eventMembers, orgMembers } = schema

export type EventRow = typeof events.$inferSelect
export type MemberRow = typeof eventMembers.$inferSelect

export interface EventAccess {
  event: EventRow
  member: MemberRow | null
  orgRole: Role | null
  isCoordinator: boolean
  canAdminister: boolean
}

export function isCoordinatorRole(role: Role | null | undefined): boolean {
  return role === 'owner' || role === 'coordinator'
}

/**
 * Resolves what a user may do in an event. Reads go through here on every request; nothing is cached across
 * requests, so a removed member loses access immediately.
 */
export async function resolveEventAccess(
  db: Executor,
  eventId: string,
  userId: string,
  options: { lock?: boolean } = {},
): Promise<EventAccess> {
  const base = db.select().from(events).where(eq(events.id, eventId))
  const [event] = options.lock ? await base.for('update') : await base
  if (!event) throw new DomainError('NOT_FOUND', 'Event not found')
  const [member] = await db
    .select()
    .from(eventMembers)
    .where(
      and(
        eq(eventMembers.eventId, eventId),
        eq(eventMembers.userId, userId),
        eq(eventMembers.status, 'active'),
      ),
    )
  const [org] = await db
    .select({ role: orgMembers.role })
    .from(orgMembers)
    .where(
      and(eq(orgMembers.orgId, event.orgId), eq(orgMembers.userId, userId), eq(orgMembers.status, 'active')),
    )
  const orgRole = org?.role ?? null
  if (!member && orgRole !== 'owner') throw new DomainError('NOT_FOUND', 'Event not found')
  return {
    event,
    member: member ?? null,
    orgRole,
    isCoordinator: isCoordinatorRole(member?.role),
    canAdminister: orgRole === 'owner' || isCoordinatorRole(member?.role),
  }
}

export function requireCoordinator(access: EventAccess): MemberRow {
  if (!access.member || !access.isCoordinator) {
    throw new DomainError('FORBIDDEN', 'Only coordinators of this event can do that')
  }
  return access.member
}

export function requireAdministrator(access: EventAccess): void {
  if (!access.canAdminister)
    throw new DomainError('FORBIDDEN', 'Only owners or coordinators can change this event')
}

export function requireActiveEvent(access: EventAccess): void {
  if (access.event.status !== 'active') {
    throw new DomainError(
      'EVENT_NOT_ACTIVE',
      `This event is ${access.event.status}. Start it before sending instructions.`,
    )
  }
}
