import { type Executor, schema } from '@floorline/db'
import { DomainError } from '@floorline/domain'
import { type TgUser, validateInitData } from '@floorline/telegram'
import { and, eq, gt, isNull } from 'drizzle-orm'
import type { Core } from './context'
import { minutesFrom } from './context'
import { humanCode, randomToken } from './crypto'
import { audit, upsertTelegramUser } from './organisations'

const {
  authChallenges,
  webSessions,
  users,
  pairingChallenges,
  deviceSessions,
  refreshTokens,
  eventMembers,
  events,
} = schema

export const WEB_SESSION_DAYS = 14
export const LOGIN_CHALLENGE_MINUTES = 5
export const PAIRING_MINUTES = 5
export const ACCESS_TOKEN_MINUTES = 15
export const REFRESH_TOKEN_DAYS = 7
const MAX_CODE_ATTEMPTS = 5

// ---------------------------------------------------------------------------------------------- browser login via bot

export async function createLoginChallenge(core: Core) {
  const code = humanCode(8)
  const browserSecret = randomToken(32)
  const [row] = await core.db
    .insert(authChallenges)
    .values({
      purpose: 'login',
      codeHash: core.secrets.hash(code),
      browserBindingHash: core.secrets.hash(browserSecret),
      expiresAt: minutesFrom(core.now(), LOGIN_CHALLENGE_MINUTES),
    })
    .returning()
  return { challengeId: row!.id, code, browserSecret, expiresAt: row!.expiresAt.toISOString() }
}

async function loadBrowserChallenge(core: Core, challengeId: string, browserSecret: string) {
  if (!/^[0-9a-f-]{36}$/.test(challengeId))
    throw new DomainError('CHALLENGE_EXPIRED', 'Sign-in request not found')
  const [row] = await core.db
    .select()
    .from(authChallenges)
    .where(and(eq(authChallenges.id, challengeId), eq(authChallenges.purpose, 'login')))
  if (!row?.browserBindingHash || !core.secrets.equals(browserSecret, row.browserBindingHash)) {
    throw new DomainError('CHALLENGE_EXPIRED', 'Sign-in request not found')
  }
  return row
}

export async function getLoginChallengeStatus(core: Core, challengeId: string, browserSecret: string) {
  const row = await loadBrowserChallenge(core, challengeId, browserSecret)
  const expired = row.expiresAt <= core.now() && row.state !== 'consumed'
  let label: string | null = null
  if (row.claimedUserId && (row.state === 'awaiting_approval' || row.state === 'approved')) {
    const [user] = await core.db
      .select({ label: users.displayLabel })
      .from(users)
      .where(eq(users.id, row.claimedUserId))
    label = user?.label ?? null
  }
  return { state: expired ? 'expired' : row.state, claimedBy: label, expiresAt: row.expiresAt.toISOString() }
}

/** Bot side: a private-chat /login CODE (or /start login_CODE) binds the challenge to the sender, awaiting approval. */
export async function claimLoginChallenge(core: Core, code: string, tg: TgUser) {
  return core.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(authChallenges)
      .where(
        and(
          eq(authChallenges.codeHash, core.secrets.hash(code.toUpperCase())),
          eq(authChallenges.purpose, 'login'),
        ),
      )
      .for('update')
    if (!row || row.expiresAt <= core.now())
      throw new DomainError('CHALLENGE_EXPIRED', 'That sign-in code expired. Start again from the website.')
    const user = await upsertTelegramUser(tx, tg)
    if (row.state === 'awaiting_approval' && row.claimedUserId === user.id) return { challengeId: row.id }
    if (row.state !== 'pending')
      throw new DomainError('CHALLENGE_EXPIRED', 'That sign-in code was already used.')
    await tx
      .update(authChallenges)
      .set({ state: 'awaiting_approval', claimedUserId: user.id })
      .where(eq(authChallenges.id, row.id))
    return { challengeId: row.id }
  })
}

/** Bot side: the Approve/Reject button. Only the Telegram account that claimed the code can decide. */
export async function decideLoginChallenge(
  core: Core,
  challengeId: string,
  telegramUserId: string,
  approve: boolean,
) {
  return core.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(authChallenges)
      .where(eq(authChallenges.id, challengeId))
      .for('update')
    if (row?.purpose !== 'login' || row.expiresAt <= core.now())
      throw new DomainError('CHALLENGE_EXPIRED', 'This sign-in request expired.')
    const [user] = await tx
      .select()
      .from(users)
      .where(eq(users.id, row.claimedUserId ?? '00000000-0000-0000-0000-000000000000'))
    if (!user || user.telegramUserId !== telegramUserId)
      throw new DomainError('FORBIDDEN', 'Only the account that sent the code can approve it.')
    if (row.state !== 'awaiting_approval')
      throw new DomainError('CHALLENGE_EXPIRED', `This request is already ${row.state}.`)
    await tx
      .update(authChallenges)
      .set({ state: approve ? 'approved' : 'rejected' })
      .where(eq(authChallenges.id, row.id))
    await audit(tx, {
      actorUserId: user.id,
      source: 'telegram',
      action: 'login.decide',
      outcome: approve ? 'approved' : 'rejected',
    })
    return { approved: approve }
  })
}

export async function exchangeLoginChallenge(core: Core, challengeId: string, browserSecret: string) {
  const challenge = await loadBrowserChallenge(core, challengeId, browserSecret)
  return core.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(authChallenges)
      .where(eq(authChallenges.id, challenge.id))
      .for('update')
    if (row?.state !== 'approved' || row.expiresAt <= core.now() || !row.claimedUserId) {
      throw new DomainError('CHALLENGE_EXPIRED', 'Sign-in is not approved yet or has expired')
    }
    await tx
      .update(authChallenges)
      .set({ state: 'consumed', consumedAt: core.now() })
      .where(eq(authChallenges.id, row.id))
    return createWebSession(tx, core, row.claimedUserId, 'web')
  })
}

// ---------------------------------------------------------------------------------------------- web sessions

export async function createWebSession(
  db: Executor,
  core: Core,
  userId: string,
  surface: 'web' | 'miniapp' | 'demo',
) {
  const token = randomToken(32)
  const expiresAt = minutesFrom(core.now(), WEB_SESSION_DAYS * 24 * 60)
  await db.insert(webSessions).values({ userId, tokenHash: core.secrets.hash(token), surface, expiresAt })
  return { token, expiresAt: expiresAt.toISOString(), userId }
}

export async function authenticateWebSession(core: Core, token: string) {
  const [row] = await core.db
    .select({ session: webSessions, user: users })
    .from(webSessions)
    .innerJoin(users, eq(users.id, webSessions.userId))
    .where(
      and(
        eq(webSessions.tokenHash, core.secrets.hash(token)),
        isNull(webSessions.revokedAt),
        gt(webSessions.expiresAt, core.now()),
      ),
    )
  if (!row || row.user.disabledAt) return null
  const now = core.now()
  if (now.getTime() - row.session.lastSeenAt.getTime() > 60_000) {
    await core.db.update(webSessions).set({ lastSeenAt: now }).where(eq(webSessions.id, row.session.id))
  }
  return {
    sessionId: row.session.id,
    userId: row.user.id,
    surface: row.session.surface,
    isDemo: row.user.isDemo,
  }
}

export async function revokeWebSession(core: Core, token: string) {
  await core.db
    .update(webSessions)
    .set({ revokedAt: core.now() })
    .where(eq(webSessions.tokenHash, core.secrets.hash(token)))
}

/** Telegram Mini App sign-in: identity comes from initData signed with the bot token, checked server-side. */
export async function miniAppSignIn(core: Core, initData: string) {
  if (!core.config.TELEGRAM_BOT_TOKEN)
    throw new DomainError('SERVICE_UNAVAILABLE', 'Telegram is not configured')
  const result = validateInitData(
    initData,
    core.config.TELEGRAM_BOT_TOKEN,
    Math.floor(core.now().getTime() / 1000),
    24 * 3600,
  )
  if (!result.ok) throw new DomainError('AUTH_REQUIRED', `Telegram sign-in failed: ${result.reason}`)
  const user = await upsertTelegramUser(core.db, result.data.user)
  const session = await createWebSession(core.db, core, user.id, 'miniapp')
  await audit(core.db, { actorUserId: user.id, source: 'miniapp', action: 'login.miniapp', outcome: 'ok' })
  return { ...session, startParam: result.data.startParam }
}

// ---------------------------------------------------------------------------------------------- G2 pairing

function formatPairCode(code: string): string {
  return `${code.slice(0, 3)}-${code.slice(3)}`
}

export async function createPairingChallenge(core: Core) {
  const code = humanCode(6)
  const pollingSecret = randomToken(32)
  const [row] = await core.db
    .insert(pairingChallenges)
    .values({
      codeHash: core.secrets.hash(code),
      pollingSecretHash: core.secrets.hash(pollingSecret),
      expiresAt: minutesFrom(core.now(), PAIRING_MINUTES),
    })
    .returning()
  return {
    challengeId: row!.id,
    code: formatPairCode(code),
    pollingSecret,
    expiresAt: row!.expiresAt.toISOString(),
  }
}

/** Web side: a signed-in member types the code shown on the glasses and approves it for one event. */
export async function approvePairing(
  core: Core,
  userId: string,
  input: { code: string; eventId: string; label: string },
) {
  const normalized = input.code.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (normalized.length !== 6)
    throw new DomainError('INVALID_INPUT', 'Enter the six-character code shown on the glasses', {
      field: 'code',
    })
  const label = input.label.trim().slice(0, 40) || 'Even G2'
  return core.db.transaction(async (tx) => {
    const [member] = await tx
      .select()
      .from(eventMembers)
      .where(
        and(
          eq(eventMembers.eventId, input.eventId),
          eq(eventMembers.userId, userId),
          eq(eventMembers.status, 'active'),
        ),
      )
    if (!member) throw new DomainError('FORBIDDEN', 'You are not an active member of that event')
    const [event] = await tx.select().from(events).where(eq(events.id, input.eventId))
    if (!event || event.status === 'archived')
      throw new DomainError('EVENT_NOT_ACTIVE', 'That event is closed')
    const candidates = await tx
      .select()
      .from(pairingChallenges)
      .where(
        and(
          eq(pairingChallenges.codeHash, core.secrets.hash(normalized)),
          eq(pairingChallenges.state, 'pending'),
          gt(pairingChallenges.expiresAt, core.now()),
        ),
      )
      .for('update')
    const row = candidates[0]
    if (!row || row.attempts >= MAX_CODE_ATTEMPTS) {
      throw new DomainError(
        'CHALLENGE_EXPIRED',
        'That code is not valid. Refresh the code on the glasses and try again.',
      )
    }
    await tx
      .update(pairingChallenges)
      .set({ state: 'approved', approvedUserId: userId, approvedEventId: input.eventId, deviceLabel: label })
      .where(eq(pairingChallenges.id, row.id))
    await audit(tx, {
      eventId: input.eventId,
      actorUserId: userId,
      source: 'web',
      action: 'pairing.approve',
      outcome: 'ok',
    })
    return { approved: true, eventName: event.name }
  })
}

async function loadPairing(core: Core, tx: Executor, challengeId: string, pollingSecret: string) {
  if (!/^[0-9a-f-]{36}$/.test(challengeId))
    throw new DomainError('CHALLENGE_EXPIRED', 'Pairing request not found')
  const [row] = await tx
    .select()
    .from(pairingChallenges)
    .where(eq(pairingChallenges.id, challengeId))
    .for('update')
  if (!row || !core.secrets.equals(pollingSecret, row.pollingSecretHash))
    throw new DomainError('CHALLENGE_EXPIRED', 'Pairing request not found')
  return row
}

/** Glasses side: poll with the secret only the device holds; on approval exchange it once for tokens. */
export async function pollPairing(core: Core, challengeId: string, pollingSecret: string) {
  return core.db.transaction(async (tx) => {
    const row = await loadPairing(core, tx, challengeId, pollingSecret)
    const now = core.now()
    if (row.state === 'pending' && row.expiresAt <= now) {
      await tx.update(pairingChallenges).set({ state: 'expired' }).where(eq(pairingChallenges.id, row.id))
      return { state: 'expired' as const }
    }
    if (row.state !== 'approved') return { state: row.state }
    const tokens = await issueDeviceSession(
      tx,
      core,
      row.approvedUserId!,
      row.approvedEventId!,
      row.deviceLabel ?? 'Even G2',
    )
    await tx
      .update(pairingChallenges)
      .set({ state: 'consumed', consumedAt: now })
      .where(eq(pairingChallenges.id, row.id))
    return { state: 'paired' as const, ...tokens }
  })
}

function signAccessToken(core: Core, sessionId: string, expiresAtSeconds: number): string {
  const payload = `fa1.${sessionId}.${expiresAtSeconds}`
  return `${payload}.${core.secrets.sign(payload)}`
}

async function issueDeviceSession(tx: Executor, core: Core, userId: string, eventId: string, label: string) {
  const [session] = await tx
    .insert(deviceSessions)
    .values({ userId, eventId, label, lastSeenAt: core.now() })
    .returning()
  return { ...(await issueTokenPair(tx, core, session!.id, null)), eventId }
}

async function issueTokenPair(tx: Executor, core: Core, sessionId: string, parentId: string | null) {
  const now = core.now()
  const accessExpires = Math.floor(minutesFrom(now, ACCESS_TOKEN_MINUTES).getTime() / 1000)
  const refresh = randomToken(32)
  await tx.insert(refreshTokens).values({
    sessionId,
    tokenHash: core.secrets.hash(refresh),
    parentId,
    expiresAt: minutesFrom(now, REFRESH_TOKEN_DAYS * 24 * 60),
  })
  return {
    accessToken: signAccessToken(core, sessionId, accessExpires),
    accessExpiresAt: new Date(accessExpires * 1000).toISOString(),
    refreshToken: refresh,
  }
}

/** Rotates a refresh token. Presenting an already-used token revokes the whole session (replay detection). */
export async function refreshDeviceSession(core: Core, refreshToken: string) {
  return core.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, core.secrets.hash(refreshToken)))
      .for('update')
    if (!row) throw new DomainError('AUTH_REQUIRED', 'Pair the glasses again')
    const [session] = await tx.select().from(deviceSessions).where(eq(deviceSessions.id, row.sessionId))
    const now = core.now()
    if (row.usedAt || row.revokedAt) {
      await tx
        .update(deviceSessions)
        .set({ revokedAt: now, revokedReason: 'refresh token reuse' })
        .where(eq(deviceSessions.id, row.sessionId))
      await audit(tx, {
        eventId: session?.eventId,
        actorUserId: session?.userId,
        source: 'glasses',
        action: 'refresh.reuse',
        outcome: 'revoked',
      })
      throw new DomainError('AUTH_REQUIRED', 'This session was revoked. Pair the glasses again.')
    }
    if (!session || session.revokedAt || row.expiresAt <= now)
      throw new DomainError('AUTH_REQUIRED', 'Pair the glasses again')
    const [member] = await tx
      .select()
      .from(eventMembers)
      .where(
        and(
          eq(eventMembers.eventId, session.eventId),
          eq(eventMembers.userId, session.userId),
          eq(eventMembers.status, 'active'),
        ),
      )
    if (!member) {
      await tx
        .update(deviceSessions)
        .set({ revokedAt: now, revokedReason: 'membership removed' })
        .where(eq(deviceSessions.id, session.id))
      throw new DomainError('MEMBERSHIP_REVOKED', 'You are no longer a member of this event')
    }
    await tx.update(refreshTokens).set({ usedAt: now }).where(eq(refreshTokens.id, row.id))
    await tx.update(deviceSessions).set({ lastSeenAt: now }).where(eq(deviceSessions.id, session.id))
    return { ...(await issueTokenPair(tx, core, session.id, row.id)), eventId: session.eventId }
  })
}

export interface DevicePrincipal {
  sessionId: string
  userId: string
  eventId: string
}

export async function authenticateDevice(core: Core, accessToken: string): Promise<DevicePrincipal | null> {
  const parts = accessToken.split('.')
  if (parts.length !== 4 || parts[0] !== 'fa1') return null
  const [prefix, sessionId, expires, signature] = parts as [string, string, string, string]
  if (!core.secrets.verifySignature(`${prefix}.${sessionId}.${expires}`, signature)) return null
  if (Number(expires) * 1000 <= core.now().getTime()) return null
  const [row] = await core.db
    .select({ session: deviceSessions, memberStatus: eventMembers.status })
    .from(deviceSessions)
    .innerJoin(
      eventMembers,
      and(eq(eventMembers.eventId, deviceSessions.eventId), eq(eventMembers.userId, deviceSessions.userId)),
    )
    .where(eq(deviceSessions.id, sessionId))
  if (!row || row.session.revokedAt || row.memberStatus !== 'active') return null
  return { sessionId, userId: row.session.userId, eventId: row.session.eventId }
}

export async function revokeDeviceSession(core: Core, actorId: string, sessionId: string, reason: string) {
  const [session] = await core.db.select().from(deviceSessions).where(eq(deviceSessions.id, sessionId))
  if (!session) throw new DomainError('NOT_FOUND', 'Device not found')
  if (session.userId !== actorId) {
    const [member] = await core.db
      .select()
      .from(eventMembers)
      .where(
        and(
          eq(eventMembers.eventId, session.eventId),
          eq(eventMembers.userId, actorId),
          eq(eventMembers.status, 'active'),
        ),
      )
    if (!member || (member.role !== 'owner' && member.role !== 'coordinator'))
      throw new DomainError('NOT_FOUND', 'Device not found')
  }
  await core.db
    .update(deviceSessions)
    .set({ revokedAt: core.now(), revokedReason: reason })
    .where(eq(deviceSessions.id, sessionId))
  await audit(core.db, {
    eventId: session.eventId,
    actorUserId: actorId,
    source: 'web',
    action: 'device.revoke',
    targetRef: sessionId,
    outcome: 'ok',
  })
}

export async function listDevices(core: Core, userId: string) {
  const rows = await core.db
    .select({ s: deviceSessions, eventName: events.name })
    .from(deviceSessions)
    .innerJoin(events, eq(events.id, deviceSessions.eventId))
    .where(eq(deviceSessions.userId, userId))
  return rows.map(({ s, eventName }) => ({
    id: s.id,
    label: s.label,
    eventId: s.eventId,
    eventName,
    pairedAt: s.pairedAt.toISOString(),
    lastSeenAt: s.lastSeenAt?.toISOString() ?? null,
    revokedAt: s.revokedAt?.toISOString() ?? null,
  }))
}

export async function recordHeartbeat(core: Core, sessionId: string) {
  const now = core.now()
  await core.db
    .update(deviceSessions)
    .set({ heartbeatAt: now, lastSeenAt: now })
    .where(eq(deviceSessions.id, sessionId))
}
