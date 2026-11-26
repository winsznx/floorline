import type { Core, DevicePrincipal } from '@floorline/core'
import { DomainError, type ErrorCode } from '@floorline/domain'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'

export const STATUS_BY_CODE: Record<ErrorCode, number> = {
  STALE_REVISION: 409,
  INVALID_INPUT: 400,
  AUTH_REQUIRED: 401,
  FORBIDDEN: 403,
  MEMBERSHIP_REVOKED: 403,
  EVENT_NOT_ACTIVE: 409,
  TASK_NOT_FOUND: 404,
  NOT_ASSIGNEE: 403,
  INVALID_TRANSITION: 409,
  IDEMPOTENCY_CONFLICT: 409,
  AMBIGUOUS_ASSIGNEE: 422,
  AMBIGUOUS_TIME: 422,
  CHALLENGE_EXPIRED: 410,
  OFFER_EXPIRED: 410,
  GROUP_NOT_LINKED: 409,
  PROVIDER_UNAVAILABLE: 503,
  DELIVERY_UNKNOWN: 409,
  AUDIO_INVALID: 422,
  VOICE_DRAFT_EXPIRED: 410,
  RATE_LIMITED: 429,
  SERVICE_UNAVAILABLE: 503,
  NO_MATERIAL_CHANGE: 200,
  NOT_FOUND: 404,
}

const RETRYABLE = new Set<ErrorCode>(['PROVIDER_UNAVAILABLE', 'SERVICE_UNAVAILABLE', 'RATE_LIMITED'])

export type Principal =
  | {
      kind: 'web'
      userId: string
      sessionId: string
      surface: string
      token: string
      viaCookie: boolean
      isDemo: boolean
    }
  | { kind: 'device'; userId: string; sessionId: string; eventId: string; device: DevicePrincipal }

declare module 'fastify' {
  interface FastifyRequest {
    principal: Principal | null
  }
}

export function requirePrincipal(request: FastifyRequest): Principal {
  if (!request.principal) throw new DomainError('AUTH_REQUIRED', 'Sign in to continue')
  return request.principal
}

export function requireWeb(request: FastifyRequest): Extract<Principal, { kind: 'web' }> {
  const p = requirePrincipal(request)
  if (p.kind !== 'web') throw new DomainError('FORBIDDEN', 'This action needs a browser session')
  return p
}

/** Devices are scoped to the single event they were paired for. */
export function requireEventScope(request: FastifyRequest, eventId: string): Principal {
  const p = requirePrincipal(request)
  if (p.kind === 'device' && p.eventId !== eventId) throw new DomainError('NOT_FOUND', 'Event not found')
  return p
}

export function sourceOf(p: Principal): 'web' | 'glasses' | 'miniapp' | 'demo' {
  if (p.kind === 'device') return 'glasses'
  if (p.surface === 'miniapp') return 'miniapp'
  if (p.surface === 'demo') return 'demo'
  return 'web'
}

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw new DomainError(
      'INVALID_INPUT',
      issue ? `${issue.path.join('.') || 'request'}: ${issue.message}` : 'Invalid request',
      {
        field: issue?.path.join('.'),
      },
    )
  }
  return result.data
}

export function sendError(reply: FastifyReply, request: FastifyRequest, error: DomainError, data?: unknown) {
  const status = STATUS_BY_CODE[error.code] ?? 400
  return reply.status(status).send({
    error: {
      code: error.code,
      message: error.message,
      requestId: request.id,
      retryable: RETRYABLE.has(error.code),
      details: error.details,
    },
    ...(data ? { data } : {}),
  })
}

export const uuid = z.uuid()
export const mutationId = z.string().regex(/^[A-Za-z0-9_-]{8,80}$/, 'must be 8 to 80 URL-safe characters')
export const revision = z.number().int().min(1)

export interface AppDeps {
  core: Core
}
