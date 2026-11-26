import {
  approveMember,
  changeEventLifecycle,
  confirmGroupLink,
  consumeRateLimit,
  createGroupLinkChallenge,
  createInvitation,
  getActivity,
  getEventSummary,
  getGroupLinkChallenge,
  getOverview,
  getQueue,
  getSync,
  listInvitations,
  listMembers,
  recordVoiceConsent,
  revokeInvitation,
  sendGroupTest,
  unlinkGroup,
  updateEventSettings,
  updateMember,
} from '@floorline/core'
import { DomainError, ROLES } from '@floorline/domain'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { parse, requireEventScope, requireWeb, uuid } from '../http'
import type { ServerDeps } from '../server'

const eventParams = z.object({ eventId: uuid })

export function registerEventRoutes(app: FastifyInstance, { core }: ServerDeps) {
  const webOrigin = core.config.WEB_ORIGIN.replace(/\/$/, '')

  app.get('/v1/events/:eventId', async (request) => {
    const { eventId } = parse(eventParams, request.params)
    const principal = requireEventScope(request, eventId)
    return { data: await getEventSummary(core, principal.userId, eventId) }
  })

  app.patch('/v1/events/:eventId', async (request) => {
    const { eventId } = parse(eventParams, request.params)
    const body = parse(
      z
        .object({
          name: z.string(),
          timezone: z.string(),
          startsAt: z.iso.datetime({ offset: true }).nullable(),
          endsAt: z.iso.datetime({ offset: true }).nullable(),
          remindersEnabled: z.boolean(),
          reminderFirstMinutes: z.number().int(),
          reminderRepeatMinutes: z.number().int(),
          reminderMax: z.number().int(),
          handoffExpiryMinutes: z.number().int(),
          aiEnabled: z.boolean(),
          voiceEnabled: z.boolean(),
        })
        .partial()
        .strict(),
      request.body,
    )
    await updateEventSettings(core, requireWeb(request).userId, eventId, body)
    return { data: await getEventSummary(core, requireWeb(request).userId, eventId) }
  })

  app.post('/v1/events/:eventId/lifecycle', async (request) => {
    const { eventId } = parse(eventParams, request.params)
    const body = parse(
      z.object({ action: z.enum(['start', 'end', 'reopen', 'archive']), confirm: z.literal(true) }).strict(),
      request.body,
    )
    const principal = requireWeb(request)
    await changeEventLifecycle(core, principal.userId, eventId, body.action)
    return { data: await getEventSummary(core, principal.userId, eventId) }
  })

  app.get('/v1/events/:eventId/overview', async (request) => {
    const { eventId } = parse(eventParams, request.params)
    return { data: await getOverview(core, requireEventScope(request, eventId).userId, eventId) }
  })

  app.get('/v1/events/:eventId/activity', async (request) => {
    const { eventId } = parse(eventParams, request.params)
    const q = parse(
      z.object({
        cursor: z.coerce.number().int().positive().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      }),
      request.query,
    )
    return {
      data: await getActivity(
        core,
        requireEventScope(request, eventId).userId,
        eventId,
        q.cursor ?? null,
        q.limit,
      ),
    }
  })

  app.get('/v1/events/:eventId/sync', async (request) => {
    const { eventId } = parse(eventParams, request.params)
    const q = parse(z.object({ afterSequence: z.coerce.number().int().min(0) }), request.query)
    return { data: await getSync(core, requireEventScope(request, eventId).userId, eventId, q.afterSequence) }
  })

  app.get('/v1/events/:eventId/queue', async (request) => {
    const { eventId } = parse(eventParams, request.params)
    return { data: await getQueue(core, requireEventScope(request, eventId).userId, eventId) }
  })

  app.post('/v1/events/:eventId/voice-consent', async (request) => {
    const { eventId } = parse(eventParams, request.params)
    const body = parse(z.object({ consent: z.boolean() }).strict(), request.body)
    await recordVoiceConsent(core, requireEventScope(request, eventId).userId, eventId, body.consent)
    return { data: { consent: body.consent } }
  })

  // ------------------------------------------------------------------ members and invitations
  app.get('/v1/events/:eventId/members', async (request) => {
    const { eventId } = parse(eventParams, request.params)
    return { data: await listMembers(core, requireEventScope(request, eventId).userId, eventId) }
  })

  app.patch('/v1/events/:eventId/members/:memberId', async (request) => {
    const { eventId, memberId } = parse(z.object({ eventId: uuid, memberId: uuid }), request.params)
    const body = parse(
      z
        .object({ role: z.enum(ROLES), status: z.enum(['active', 'removed']), displayLabel: z.string() })
        .partial()
        .strict(),
      request.body,
    )
    const updated = await updateMember(core, requireWeb(request).userId, eventId, memberId, body)
    return {
      data: { id: updated.id, role: updated.role, status: updated.status, label: updated.displayLabel },
    }
  })

  app.post('/v1/events/:eventId/members/:memberId/approve', async (request) => {
    const { eventId, memberId } = parse(z.object({ eventId: uuid, memberId: uuid }), request.params)
    const updated = await approveMember(core, requireWeb(request).userId, eventId, memberId)
    return { data: { id: updated.id, status: updated.status } }
  })

  app.get('/v1/events/:eventId/invitations', async (request) => {
    const { eventId } = parse(eventParams, request.params)
    return { data: await listInvitations(core, requireWeb(request).userId, eventId) }
  })

  app.post('/v1/events/:eventId/invitations', async (request, reply) => {
    const { eventId } = parse(eventParams, request.params)
    const principal = requireWeb(request)
    await consumeRateLimit(core, `invite:${principal.userId}`, 20, 60)
    const body = parse(
      z
        .object({
          role: z.enum(['coordinator', 'staff']),
          maxUses: z.number().int().optional(),
          expiresHours: z.number().optional(),
          targetTelegramUserId: z.string().optional().nullable(),
          requiresApproval: z.boolean().optional(),
        })
        .strict(),
      request.body,
    )
    const { invitation, token } = await createInvitation(core, principal.userId, eventId, body)
    const bot = core.config.TELEGRAM_BOT_USERNAME
    return reply.status(201).send({
      data: {
        id: invitation.id,
        webUrl: `${webOrigin}/invite/${token}`,
        botUrl: bot ? `https://t.me/${bot}?start=inv_${token}` : null,
        expiresAt: invitation.expiresAt.toISOString(),
        maxUses: invitation.maxUses,
        requiresApproval: invitation.requiresApproval,
      },
    })
  })

  app.delete('/v1/events/:eventId/invitations/:invitationId', async (request) => {
    const { eventId, invitationId } = parse(z.object({ eventId: uuid, invitationId: uuid }), request.params)
    await revokeInvitation(core, requireWeb(request).userId, eventId, invitationId)
    return { data: { revoked: true } }
  })

  // ------------------------------------------------------------------ Telegram group binding
  app.get('/v1/events/:eventId/telegram', async (request) => {
    const { eventId } = parse(eventParams, request.params)
    const summary = await getEventSummary(core, requireWeb(request).userId, eventId)
    return {
      data: {
        ...summary.telegram,
        botUsername: core.config.TELEGRAM_BOT_USERNAME,
        transport: core.config.TELEGRAM_TRANSPORT,
      },
    }
  })

  app.post('/v1/events/:eventId/telegram/connect-challenge', async (request, reply) => {
    const { eventId } = parse(eventParams, request.params)
    const principal = requireWeb(request)
    if (principal.isDemo) throw new DomainError('FORBIDDEN', 'The demo uses a staged group')
    await consumeRateLimit(core, `connect:${principal.userId}`, 5, 60)
    return reply.status(201).send({ data: await createGroupLinkChallenge(core, principal.userId, eventId) })
  })

  app.get('/v1/events/:eventId/telegram/connect-challenge/:challengeId', async (request) => {
    const { eventId, challengeId } = parse(z.object({ eventId: uuid, challengeId: uuid }), request.params)
    return { data: await getGroupLinkChallenge(core, requireWeb(request).userId, eventId, challengeId) }
  })

  app.post('/v1/events/:eventId/telegram/confirm-link', async (request) => {
    const { eventId } = parse(eventParams, request.params)
    const body = parse(z.object({ challengeId: uuid }).strict(), request.body)
    const binding = await confirmGroupLink(core, requireWeb(request).userId, eventId, body.challengeId)
    return { data: { title: binding.title, health: binding.health } }
  })

  app.post('/v1/events/:eventId/telegram/test', async (request) => {
    const { eventId } = parse(eventParams, request.params)
    const principal = requireWeb(request)
    await consumeRateLimit(core, `tgtest:${eventId}`, 3, 60)
    return { data: await sendGroupTest(core, principal.userId, eventId) }
  })

  app.delete('/v1/events/:eventId/telegram', async (request) => {
    const { eventId } = parse(eventParams, request.params)
    parse(z.object({ confirm: z.literal('true') }), request.query)
    await unlinkGroup(core, requireWeb(request).userId, eventId)
    return { data: { unlinked: true } }
  })
}
