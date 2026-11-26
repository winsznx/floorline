import {
  acceptInvitation,
  approvePairing,
  consumeRateLimit,
  createEvent,
  createLoginChallenge,
  createOrganisation,
  createPairingChallenge,
  exchangeLoginChallenge,
  getLoginChallengeStatus,
  getMe,
  listDevices,
  listOrgEvents,
  miniAppSignIn,
  pollPairing,
  previewInvitation,
  refreshDeviceSession,
  revokeDeviceSession,
  revokeWebSession,
} from '@floorline/core'
import { DomainError } from '@floorline/domain'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { parse, requirePrincipal, requireWeb, uuid } from '../http'
import { SESSION_COOKIE, type ServerDeps } from '../server'

const LOGIN_COOKIE = 'fl_login'

function cookieOptions(core: ServerDeps['core'], maxAgeSeconds: number) {
  const secure = core.config.WEB_ORIGIN.startsWith('https://')
  return { httpOnly: true, secure, sameSite: 'lax' as const, path: '/', maxAge: maxAgeSeconds }
}

function ipBucket(request: FastifyRequest): string {
  return `ip:${request.ip}`
}

export function registerAuthRoutes(app: FastifyInstance, { core }: ServerDeps) {
  const bot = core.config.TELEGRAM_BOT_USERNAME

  // ------------------------------------------------------------------ browser sign-in through the bot
  app.post('/v1/auth/challenges', async (request, reply) => {
    await consumeRateLimit(core, `login:${ipBucket(request)}`, 5, 60)
    if (!core.config.telegramEnabled || !bot)
      throw new DomainError('SERVICE_UNAVAILABLE', 'Telegram sign-in is not configured on this server')
    const challenge = await createLoginChallenge(core)
    reply.setCookie(
      LOGIN_COOKIE,
      `${challenge.challengeId}.${challenge.browserSecret}`,
      cookieOptions(core, 5 * 60),
    )
    return reply.status(201).send({
      data: {
        challengeId: challenge.challengeId,
        code: challenge.code,
        botUrl: `https://t.me/${bot}?start=login_${challenge.code}`,
        botUsername: bot,
        expiresAt: challenge.expiresAt,
      },
    })
  })

  const browserSecret = (request: FastifyRequest, challengeId: string): string => {
    const raw = request.cookies[LOGIN_COOKIE] ?? ''
    const [id, secret] = raw.split('.')
    if (id !== challengeId || !secret)
      throw new DomainError('CHALLENGE_EXPIRED', 'Start sign-in again from this browser')
    return secret
  }

  app.get('/v1/auth/challenges/:id', async (request) => {
    const { id } = parse(z.object({ id: uuid }), request.params)
    return { data: await getLoginChallengeStatus(core, id, browserSecret(request, id)) }
  })

  app.post('/v1/auth/challenges/:id/exchange', async (request, reply) => {
    const { id } = parse(z.object({ id: uuid }), request.params)
    await consumeRateLimit(core, `exchange:${ipBucket(request)}`, 10, 60)
    const session = await exchangeLoginChallenge(core, id, browserSecret(request, id))
    reply.clearCookie(LOGIN_COOKIE, { path: '/' })
    reply.setCookie(SESSION_COOKIE, session.token, cookieOptions(core, 14 * 24 * 3600))
    return { data: { signedIn: true, expiresAt: session.expiresAt } }
  })

  app.post('/v1/auth/miniapp', async (request) => {
    await consumeRateLimit(core, `miniapp:${ipBucket(request)}`, 20, 60)
    const { initData } = parse(z.object({ initData: z.string().min(10).max(8192) }), request.body)
    const session = await miniAppSignIn(core, initData)
    return { data: { token: session.token, expiresAt: session.expiresAt, startParam: session.startParam } }
  })

  app.post('/v1/auth/logout', async (request, reply: FastifyReply) => {
    const principal = requireWeb(request)
    await revokeWebSession(core, principal.token)
    reply.clearCookie(SESSION_COOKIE, { path: '/' })
    return { data: { signedOut: true } }
  })

  app.get('/v1/me', async (request) => {
    const principal = requirePrincipal(request)
    const me = await getMe(core, principal.userId)
    return {
      data: {
        ...me,
        session:
          principal.kind === 'web'
            ? { kind: 'web', surface: principal.surface }
            : { kind: 'device', eventId: principal.eventId },
        botUsername: bot,
      },
    }
  })

  // ------------------------------------------------------------------ devices
  app.get('/v1/devices', async (request) => ({ data: await listDevices(core, requireWeb(request).userId) }))

  app.delete('/v1/devices/:id', async (request) => {
    const { id } = parse(z.object({ id: uuid }), request.params)
    const principal = requirePrincipal(request)
    if (principal.kind === 'device' && principal.sessionId !== id)
      throw new DomainError('FORBIDDEN', 'Devices can only end their own session')
    await revokeDeviceSession(
      core,
      principal.userId,
      id,
      principal.kind === 'device' ? 'signed out on device' : 'revoked from web',
    )
    return { data: { revoked: true } }
  })

  // ------------------------------------------------------------------ glasses pairing
  app.post('/v1/pairing/challenges', async (request, reply) => {
    await consumeRateLimit(core, `pair:${ipBucket(request)}`, 10, 60)
    return reply.status(201).send({ data: await createPairingChallenge(core) })
  })

  app.post('/v1/pairing/poll', async (request) => {
    const body = parse(
      z.object({ challengeId: uuid, pollingSecret: z.string().min(20).max(100) }),
      request.body,
    )
    await consumeRateLimit(core, `pairpoll:${body.challengeId}`, 90, 60)
    return { data: await pollPairing(core, body.challengeId, body.pollingSecret) }
  })

  app.post('/v1/pairing/approve', async (request) => {
    const principal = requireWeb(request)
    await consumeRateLimit(core, `pairapprove:${principal.userId}`, 5, 60)
    const body = parse(
      z.object({
        code: z.string().min(6).max(12),
        eventId: uuid,
        label: z.string().max(40).default('Even G2'),
      }),
      request.body,
    )
    return { data: await approvePairing(core, principal.userId, body) }
  })

  app.post('/v1/auth/refresh', async (request) => {
    const body = parse(z.object({ refreshToken: z.string().min(20).max(100) }), request.body)
    await consumeRateLimit(core, `refresh:${ipBucket(request)}`, 30, 60)
    return { data: await refreshDeviceSession(core, body.refreshToken) }
  })

  // ------------------------------------------------------------------ organisations
  app.get('/v1/orgs', async (request) => {
    const me = await getMe(core, requireWeb(request).userId)
    return { data: me.organisations }
  })

  app.post('/v1/orgs', async (request, reply) => {
    const principal = requireWeb(request)
    if (principal.isDemo) throw new DomainError('FORBIDDEN', 'The demo cannot create organisations')
    const body = parse(z.object({ name: z.string(), slug: z.string().optional().nullable() }), request.body)
    const org = await createOrganisation(core, principal.userId, body)
    return reply.status(201).send({ data: { id: org.id, slug: org.slug, name: org.name } })
  })

  app.get('/v1/orgs/:orgId/events', async (request) => {
    const { orgId } = parse(z.object({ orgId: uuid }), request.params)
    return { data: await listOrgEvents(core, requireWeb(request).userId, orgId) }
  })

  app.post('/v1/orgs/:orgId/events', async (request, reply) => {
    const { orgId } = parse(z.object({ orgId: uuid }), request.params)
    const body = parse(
      z.object({
        name: z.string(),
        timezone: z.string(),
        startsAt: z.iso.datetime({ offset: true }).nullable().optional(),
        endsAt: z.iso.datetime({ offset: true }).nullable().optional(),
      }),
      request.body,
    )
    const event = await createEvent(core, requireWeb(request).userId, orgId, body)
    return reply.status(201).send({ data: { id: event.id, name: event.name, status: event.status } })
  })

  // ------------------------------------------------------------------ invitations
  app.get('/v1/invitations/:token', async (request) => {
    const { token } = parse(z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{20,64}$/) }), request.params)
    await consumeRateLimit(core, `invpreview:${ipBucket(request)}`, 30, 60)
    return {
      data: {
        ...(await previewInvitation(core, token)),
        botJoinUrl: bot ? `https://t.me/${bot}?start=inv_${token}` : null,
      },
    }
  })

  app.post('/v1/invitations/accept', async (request) => {
    const principal = requireWeb(request)
    const { token } = parse(z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{20,64}$/) }), request.body)
    await consumeRateLimit(core, `invaccept:${principal.userId}`, 10, 60)
    return { data: await acceptInvitation(core, principal.userId, token, { groupVerified: false }) }
  })
}
