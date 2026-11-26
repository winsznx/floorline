import cookie from '@fastify/cookie'
import cors from '@fastify/cors'
import websocket from '@fastify/websocket'
import { authenticateDevice, authenticateWebSession, type Core } from '@floorline/core'
import { DomainError } from '@floorline/domain'
import Fastify, { type FastifyInstance } from 'fastify'
import { type Principal, sendError } from './http'
import type { Realtime } from './realtime'
import { registerAuthRoutes } from './routes/auth'
import { registerDemoRoutes } from './routes/demo'
import { registerEventRoutes } from './routes/events'
import { registerGlassesRoutes } from './routes/glasses'
import { registerHealthRoutes } from './routes/health'
import { registerTaskRoutes } from './routes/tasks'
import { registerTelegramRoutes } from './routes/telegram'

export const SESSION_COOKIE = 'fl_session'
export const CSRF_HEADER = 'x-floorline-csrf'

export interface ServerDeps {
  core: Core
  realtime: Realtime
  logger?: boolean | object
}

function bearer(header: string | undefined): string | null {
  if (!header) return null
  const match = /^Bearer\s+(\S+)$/i.exec(header)
  return match?.[1] ?? null
}

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const { core } = deps
  const app = Fastify({
    logger: deps.logger ?? false,
    bodyLimit: 256 * 1024,
    trustProxy: true,
    genReqId: () => crypto.randomUUID(),
    requestIdHeader: false,
  })

  app.decorateRequest('principal', null)
  await app.register(cookie)
  // Browser sessions (cookies) are only honoured from our own origins. Glasses and the Mini App use bearer tokens,
  // which carry no ambient authority, so any origin may call with them but never with credentials.
  await app.register(cors, {
    delegator: (request, cb) => {
      const origin = request.headers.origin?.replace(/\/$/, '')
      const trusted = origin ? core.config.allowedOrigins.includes(origin) : false
      cb(null, {
        origin: origin ? true : false,
        credentials: trusted,
        methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['content-type', 'authorization', CSRF_HEADER],
        maxAge: 600,
      })
    },
  })
  await app.register(websocket, { options: { maxPayload: 16 * 1024 } })

  app.addContentTypeParser(
    'application/octet-stream',
    { parseAs: 'buffer', bodyLimit: 2.2 * 1024 * 1024 },
    (_req, body, done) => {
      done(null, body)
    },
  )

  app.addHook('onRequest', async (request) => {
    request.principal = null
    const token = bearer(request.headers.authorization)
    if (token?.startsWith('fa1.')) {
      const device = await authenticateDevice(core, token)
      if (device)
        request.principal = {
          kind: 'device',
          userId: device.userId,
          sessionId: device.sessionId,
          eventId: device.eventId,
          device,
        }
      return
    }
    const webToken = token ?? request.cookies[SESSION_COOKIE] ?? null
    if (webToken) {
      const session = await authenticateWebSession(core, webToken)
      if (session) {
        request.principal = {
          kind: 'web',
          userId: session.userId,
          sessionId: session.sessionId,
          surface: session.surface,
          token: webToken,
          viaCookie: !token,
          isDemo: session.isDemo,
        } satisfies Principal
      }
    }
  })

  // Cookie-authenticated writes must come from our own origin with the custom header (CSRF defence).
  app.addHook('preHandler', async (request) => {
    const p = request.principal
    if (p?.kind !== 'web' || !p.viaCookie) return
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return
    const origin = request.headers.origin
    if (request.headers[CSRF_HEADER] !== '1') throw new DomainError('FORBIDDEN', 'Missing request header')
    if (origin && !core.config.allowedOrigins.includes(origin.replace(/\/$/, '')))
      throw new DomainError('FORBIDDEN', 'Origin not allowed')
  })

  app.addHook('onSend', async (_request, reply) => {
    reply.header('x-content-type-options', 'nosniff')
    reply.header('referrer-policy', 'no-referrer')
    reply.header('cache-control', reply.getHeader('cache-control') ?? 'no-store')
  })

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof DomainError) {
      if (error.code === 'RATE_LIMITED' && typeof error.details.retryAfterSeconds === 'number') {
        reply.header('retry-after', String(error.details.retryAfterSeconds))
      }
      return sendError(reply, request, error)
    }
    const status = (error as { statusCode?: number }).statusCode
    if (status && status >= 400 && status < 500) {
      const code = status === 413 ? 'AUDIO_INVALID' : status === 415 ? 'INVALID_INPUT' : 'INVALID_INPUT'
      return sendError(
        reply,
        request,
        new DomainError(code, status === 413 ? 'Request body too large' : 'Invalid request'),
      )
    }
    request.log.error({ err: error }, 'unhandled error')
    return sendError(
      reply,
      request,
      new DomainError('SERVICE_UNAVAILABLE', 'Something went wrong. Try again.'),
    )
  })

  app.setNotFoundHandler((request, reply) =>
    sendError(reply, request, new DomainError('NOT_FOUND', 'Not found')),
  )

  registerHealthRoutes(app, deps)
  registerTelegramRoutes(app, deps)
  registerAuthRoutes(app, deps)
  registerEventRoutes(app, deps)
  registerTaskRoutes(app, deps)
  registerGlassesRoutes(app, deps)
  registerDemoRoutes(app, deps)
  deps.realtime.register(app)
  return app
}
