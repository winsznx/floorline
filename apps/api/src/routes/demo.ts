import { consumeRateLimit, countRecentDemoSessions, createDemoSession, getDemoFeed } from '@floorline/core'
import { DomainError } from '@floorline/domain'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { parse, requireWeb, uuid } from '../http'
import type { ServerDeps } from '../server'

const MAX_SESSIONS_PER_IP_PER_HOUR = 6

export function registerDemoRoutes(app: FastifyInstance, { core }: ServerDeps) {
  app.post('/v1/demo/sessions', async (request, reply) => {
    if (!core.config.DEMO_ENABLED) throw new DomainError('NOT_FOUND', 'Not found')
    const bucket = `ip:${request.ip}`
    await consumeRateLimit(core, `demo:${bucket}`, 3, 60)
    if ((await countRecentDemoSessions(core, bucket)) >= MAX_SESSIONS_PER_IP_PER_HOUR) {
      throw new DomainError('RATE_LIMITED', 'Demo limit reached for this network. Try again in an hour.', {
        retryAfterSeconds: 3600,
      })
    }
    return reply.status(201).send({ data: await createDemoSession(core, bucket) })
  })

  app.get('/v1/demo/events/:eventId/feed', async (request) => {
    const { eventId } = parse(z.object({ eventId: uuid }), request.params)
    const principal = requireWeb(request)
    if (!principal.isDemo) throw new DomainError('NOT_FOUND', 'Not found')
    await consumeRateLimit(core, `demofeed:${principal.userId}`, 120, 60)
    return { data: await getDemoFeed(core, principal.userId, eventId) }
  })
}
