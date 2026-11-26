import { recordHeartbeat } from '@floorline/core'
import { DomainError } from '@floorline/domain'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { parse, requireEventScope, requirePrincipal, uuid } from '../http'
import type { ServerDeps } from '../server'

export function registerGlassesRoutes(app: FastifyInstance, { core }: ServerDeps) {
  /** Marks an open glasses session. It says the app is in the foreground and connected, never that anyone read anything. */
  app.post('/v1/events/:eventId/session/heartbeat', async (request) => {
    const { eventId } = parse(z.object({ eventId: uuid }), request.params)
    const principal = requireEventScope(request, eventId)
    if (principal.kind !== 'device') throw new DomainError('FORBIDDEN', 'Heartbeats come from paired glasses')
    await recordHeartbeat(core, principal.sessionId)
    return { data: { at: core.now().toISOString() } }
  })

  app.get('/v1/session', async (request) => {
    const principal = requirePrincipal(request)
    if (principal.kind !== 'device') throw new DomainError('FORBIDDEN', 'Not a device session')
    return { data: { sessionId: principal.sessionId, eventId: principal.eventId, userId: principal.userId } }
  })
}
