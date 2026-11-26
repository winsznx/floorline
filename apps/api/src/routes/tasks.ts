import {
  type Actor,
  cancelInstructionDraft,
  cancelTask,
  cancelVoiceDraft,
  confirmInstructionDraft,
  confirmVoiceDraft,
  consumeRateLimit,
  createInstructionDraft,
  createTask,
  createVoiceDraft,
  getDelivery,
  getInstructionDraft,
  getTaskDetail,
  getTaskView,
  getVoiceDraft,
  listTasks,
  type MutationOutcome,
  performAssigneeAction,
  proposeHandoff,
  reissueTask,
  reopenTask,
  requestHandoff,
  resolveDelivery,
  respondToHandoff,
  reviseTask,
} from '@floorline/core'
import { DomainError, LIMITS, PRIORITIES, TASK_STATUSES } from '@floorline/domain'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import {
  mutationId,
  type Principal,
  parse,
  requireEventScope,
  revision,
  sendError,
  sourceOf,
  uuid,
} from '../http'
import type { ServerDeps } from '../server'

const taskParams = z.object({ eventId: uuid, taskId: uuid })

const isoOrNull = z.iso.datetime({ offset: true }).nullable()

const instructionBody = z
  .object({
    action: z
      .string()
      .min(1)
      .max(LIMITS.action * 4),
    location: z
      .string()
      .max(LIMITS.location * 4)
      .nullable()
      .default(null),
    dueAt: isoOrNull.default(null),
    priority: z.enum(PRIORITIES).default('normal'),
    note: z
      .string()
      .max(LIMITS.note * 4)
      .nullable()
      .default(null),
  })
  .strict()

export function registerTaskRoutes(app: FastifyInstance, { core }: ServerDeps) {
  const actorOf = (p: Principal): Actor => ({
    userId: p.userId,
    source: sourceOf(p),
    deviceSessionId: p.kind === 'device' ? p.sessionId : null,
  })

  const writeLimit = (p: Principal, eventId: string) =>
    consumeRateLimit(core, `write:${p.userId}:${eventId}`, 30, 60)

  /**
   * Runs a task mutation and answers with the authoritative task view. A stale revision returns 409 with the
   * current task so the client can render it and ask for a fresh decision.
   */
  async function respond(
    request: FastifyRequest,
    reply: FastifyReply,
    eventId: string,
    taskIdForConflict: string | null,
    run: (actor: Actor) => Promise<MutationOutcome & { replayed: boolean }>,
  ) {
    const principal = requireEventScope(request, eventId)
    await writeLimit(principal, eventId)
    try {
      const result = await run(actorOf(principal))
      const task = await getTaskView(core, principal.userId, eventId, result.taskId).catch(() => null)
      return reply
        .status(result.replayed ? 200 : result.action === 'create' || result.action === 'reopen' ? 201 : 200)
        .send({
          data: {
            appliedRevision: result.appliedRevision,
            replayed: result.replayed,
            noChange: result.noChange ?? false,
            task,
            delivery: result.effectIds.map((id) => ({ id, state: 'pending' })),
          },
        })
    } catch (error) {
      if (
        error instanceof DomainError &&
        (error.code === 'STALE_REVISION' || error.code === 'OFFER_EXPIRED') &&
        taskIdForConflict
      ) {
        const current = await getTaskView(core, principal.userId, eventId, taskIdForConflict).catch(
          () => null,
        )
        return sendError(reply, request, error, current ? { currentTask: current } : undefined)
      }
      throw error
    }
  }

  app.get('/v1/events/:eventId/tasks', async (request) => {
    const { eventId } = parse(z.object({ eventId: uuid }), request.params)
    const principal = requireEventScope(request, eventId)
    const q = parse(
      z.object({
        status: z
          .string()
          .optional()
          .transform((s) => (s ? s.split(',') : undefined))
          .pipe(z.array(z.enum(TASK_STATUSES)).optional()),
        assignee: uuid.optional(),
        q: z.string().max(80).optional(),
        needsConfirmation: z.enum(['true', 'false']).optional(),
        overdue: z.enum(['true', 'false']).optional(),
        priority: z.enum(PRIORITIES).optional(),
        cursor: z.string().max(200).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      }),
      request.query,
    )
    const result = await listTasks(core, principal.userId, eventId, {
      status: q.status,
      assigneeUserId: q.assignee,
      query: q.q,
      needsConfirmation: q.needsConfirmation === 'true',
      overdue: q.overdue === 'true',
      priority: q.priority,
      cursor: q.cursor ?? null,
      limit: q.limit,
    })
    return { data: result.items, meta: { nextCursor: result.nextCursor } }
  })

  app.post('/v1/events/:eventId/tasks', async (request, reply) => {
    const { eventId } = parse(z.object({ eventId: uuid }), request.params)
    const body = parse(
      z.object({ assigneeUserId: uuid, instruction: instructionBody, mutationId }).strict(),
      request.body,
    )
    return respond(request, reply, eventId, null, (actor) =>
      createTask(core, actor, eventId, {
        assigneeUserId: body.assigneeUserId,
        instruction: body.instruction,
        mutationId: body.mutationId,
      }),
    )
  })

  app.get('/v1/events/:eventId/tasks/:taskId', async (request) => {
    const { eventId, taskId } = parse(taskParams, request.params)
    const principal = requireEventScope(request, eventId)
    return { data: await getTaskDetail(core, principal.userId, eventId, taskId) }
  })

  app.post('/v1/events/:eventId/tasks/:taskId/revisions', async (request, reply) => {
    const { eventId, taskId } = parse(taskParams, request.params)
    const body = parse(
      z
        .object({
          expectedRevision: revision,
          patch: z
            .object({
              action: z
                .string()
                .min(1)
                .max(LIMITS.action * 4),
              location: z
                .string()
                .max(LIMITS.location * 4)
                .nullable(),
              dueAt: isoOrNull,
              priority: z.enum(PRIORITIES),
              note: z
                .string()
                .max(LIMITS.note * 4)
                .nullable(),
            })
            .partial()
            .strict(),
          reason: z.string().max(160).nullable().optional(),
          mutationId,
        })
        .strict(),
      request.body,
    )
    return respond(request, reply, eventId, taskId, (actor) => reviseTask(core, actor, eventId, taskId, body))
  })

  app.post('/v1/events/:eventId/tasks/:taskId/actions', async (request, reply) => {
    const { eventId, taskId } = parse(taskParams, request.params)
    const body = parse(
      z
        .object({
          action: z.enum(['accept', 'decline', 'progress', 'complete', 'request_handoff']),
          expectedRevision: revision,
          note: z
            .string()
            .max(LIMITS.progressNote * 4)
            .nullable()
            .optional(),
          mutationId,
        })
        .strict(),
      request.body,
    )
    return respond(request, reply, eventId, taskId, (actor) =>
      body.action === 'request_handoff'
        ? requestHandoff(core, actor, eventId, taskId, {
            expectedRevision: body.expectedRevision,
            reason: body.note ?? null,
            mutationId: body.mutationId,
          })
        : performAssigneeAction(core, actor, eventId, taskId, {
            action: body.action,
            expectedRevision: body.expectedRevision,
            note: body.note ?? null,
            mutationId: body.mutationId,
          }),
    )
  })

  app.post('/v1/events/:eventId/tasks/:taskId/cancel', async (request, reply) => {
    const { eventId, taskId } = parse(taskParams, request.params)
    const body = parse(
      z.object({ expectedRevision: revision, reason: z.string().min(1).max(640), mutationId }).strict(),
      request.body,
    )
    return respond(request, reply, eventId, taskId, (actor) => cancelTask(core, actor, eventId, taskId, body))
  })

  app.post('/v1/events/:eventId/tasks/:taskId/reissue', async (request, reply) => {
    const { eventId, taskId } = parse(taskParams, request.params)
    const body = parse(
      z.object({ expectedRevision: revision, assigneeUserId: uuid.nullable(), mutationId }).strict(),
      request.body,
    )
    return respond(request, reply, eventId, taskId, (actor) =>
      reissueTask(core, actor, eventId, taskId, body),
    )
  })

  app.post('/v1/events/:eventId/tasks/:taskId/reopen', async (request, reply) => {
    const { eventId, taskId } = parse(taskParams, request.params)
    const body = parse(
      z
        .object({
          expectedRevision: revision,
          assigneeUserId: uuid,
          instruction: instructionBody,
          mutationId,
        })
        .strict(),
      request.body,
    )
    return respond(request, reply, eventId, taskId, (actor) => reopenTask(core, actor, eventId, taskId, body))
  })

  app.post('/v1/events/:eventId/tasks/:taskId/handoffs', async (request, reply) => {
    const { eventId, taskId } = parse(taskParams, request.params)
    const body = parse(
      z.object({ expectedRevision: revision, toUserId: uuid, mutationId }).strict(),
      request.body,
    )
    return respond(request, reply, eventId, taskId, (actor) =>
      proposeHandoff(core, actor, eventId, taskId, body),
    )
  })

  app.post('/v1/events/:eventId/tasks/:taskId/handoffs/:offerId/actions', async (request, reply) => {
    const { eventId, taskId, offerId } = parse(
      z.object({ eventId: uuid, taskId: uuid, offerId: uuid }),
      request.params,
    )
    const body = parse(
      z
        .object({ decision: z.enum(['accept', 'decline', 'cancel']), expectedRevision: revision, mutationId })
        .strict(),
      request.body,
    )
    return respond(request, reply, eventId, taskId, (actor) =>
      respondToHandoff(core, actor, eventId, taskId, offerId, body),
    )
  })

  // ------------------------------------------------------------------ natural-language drafts
  app.post('/v1/events/:eventId/instruction-drafts', async (request, reply) => {
    const { eventId } = parse(z.object({ eventId: uuid }), request.params)
    const principal = requireEventScope(request, eventId)
    await consumeRateLimit(core, `nl:${principal.userId}`, 10, 60)
    const body = parse(
      z
        .object({
          text: z.string().min(3).max(500),
          assigneeUserId: uuid.nullable().default(null),
          taskId: uuid.nullable().default(null),
          expectedRevision: revision.nullable().default(null),
        })
        .strict(),
      request.body,
    )
    const draft = await createInstructionDraft(core, actorOf(principal), eventId, body)
    return reply.status(202).send({ data: { id: draft.id, status: draft.status } })
  })

  app.get('/v1/events/:eventId/instruction-drafts/:draftId', async (request) => {
    const { eventId, draftId } = parse(z.object({ eventId: uuid, draftId: uuid }), request.params)
    return { data: await getInstructionDraft(core, requireEventScope(request, eventId).userId, draftId) }
  })

  app.post('/v1/events/:eventId/instruction-drafts/:draftId/confirm', async (request) => {
    const { eventId, draftId } = parse(z.object({ eventId: uuid, draftId: uuid }), request.params)
    const principal = requireEventScope(request, eventId)
    const body = parse(z.object({ mutationId }).strict(), request.body)
    const result = await confirmInstructionDraft(core, actorOf(principal), draftId, body.mutationId)
    return {
      data: {
        taskId: result.taskId,
        task: result.taskId ? await getTaskView(core, principal.userId, eventId, result.taskId) : null,
      },
    }
  })

  app.delete('/v1/events/:eventId/instruction-drafts/:draftId', async (request) => {
    const { eventId, draftId } = parse(z.object({ eventId: uuid, draftId: uuid }), request.params)
    await cancelInstructionDraft(core, requireEventScope(request, eventId).userId, draftId)
    return { data: { cancelled: true } }
  })

  // ------------------------------------------------------------------ voice drafts
  app.post(
    '/v1/events/:eventId/tasks/:taskId/voice-drafts',
    { bodyLimit: Math.ceil(2.2 * 1024 * 1024) },
    async (request, reply) => {
      const { eventId, taskId } = parse(taskParams, request.params)
      const principal = requireEventScope(request, eventId)
      await consumeRateLimit(core, `stt:${principal.userId}`, 6, 60)
      const q = parse(
        z.object({
          expectedRevision: z.coerce.number().int().min(1),
          clientDraftId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
        }),
        request.query,
      )
      if (request.headers['content-type'] !== 'application/octet-stream' || !Buffer.isBuffer(request.body)) {
        throw new DomainError('AUDIO_INVALID', 'Send raw 16 kHz 16-bit mono PCM as application/octet-stream')
      }
      try {
        const draft = await createVoiceDraft(core, actorOf(principal), eventId, {
          taskId,
          expectedRevision: q.expectedRevision,
          clientDraftId: q.clientDraftId,
          pcm: request.body,
        })
        return reply.status(202).send({ data: draft })
      } catch (error) {
        if (error instanceof DomainError && error.code === 'STALE_REVISION') {
          const current = await getTaskView(core, principal.userId, eventId, taskId).catch(() => null)
          return sendError(reply, request, error, current ? { currentTask: current } : undefined)
        }
        throw error
      }
    },
  )

  app.get('/v1/events/:eventId/voice-drafts/:draftId', async (request) => {
    const { eventId, draftId } = parse(z.object({ eventId: uuid, draftId: uuid }), request.params)
    return { data: await getVoiceDraft(core, requireEventScope(request, eventId).userId, draftId) }
  })

  app.post('/v1/events/:eventId/voice-drafts/:draftId/confirm', async (request, reply) => {
    const { eventId, draftId } = parse(z.object({ eventId: uuid, draftId: uuid }), request.params)
    const body = parse(
      z
        .object({
          expectedRevision: revision,
          intent: z.enum(['progress', 'complete', 'decline', 'handoff_request']),
          mutationId,
        })
        .strict(),
      request.body,
    )
    const draft = await getVoiceDraft(core, requireEventScope(request, eventId).userId, draftId)
    return respond(request, reply, eventId, draft.taskId, (actor) =>
      confirmVoiceDraft(core, actor, eventId, draftId, body),
    )
  })

  app.delete('/v1/events/:eventId/voice-drafts/:draftId', async (request) => {
    const { eventId, draftId } = parse(z.object({ eventId: uuid, draftId: uuid }), request.params)
    await cancelVoiceDraft(core, requireEventScope(request, eventId).userId, draftId)
    return { data: { cancelled: true } }
  })

  // ------------------------------------------------------------------ deliveries
  app.get('/v1/events/:eventId/deliveries/:deliveryId', async (request) => {
    const { eventId, deliveryId } = parse(z.object({ eventId: uuid, deliveryId: uuid }), request.params)
    return { data: await getDelivery(core, requireEventScope(request, eventId).userId, eventId, deliveryId) }
  })

  app.post('/v1/events/:eventId/deliveries/:deliveryId/resolve', async (request) => {
    const { eventId, deliveryId } = parse(z.object({ eventId: uuid, deliveryId: uuid }), request.params)
    const body = parse(
      z
        .object({
          resolution: z.enum(['verified_delivered', 'manual_resend_authorized']),
          confirm: z.literal(true),
        })
        .strict(),
      request.body,
    )
    return {
      data: await resolveDelivery(
        core,
        requireEventScope(request, eventId).userId,
        eventId,
        deliveryId,
        body.resolution,
      ),
    }
  })
}
