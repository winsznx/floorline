export const TASK_STATUSES = [
  'unassigned',
  'pending',
  'accepted',
  'in_progress',
  'reconfirm',
  'declined',
  'completed',
  'cancelled',
] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]

export const TERMINAL_STATUSES: readonly TaskStatus[] = ['completed', 'cancelled']

export const PRIORITIES = ['normal', 'high'] as const
export type Priority = (typeof PRIORITIES)[number]

export const EVENT_STATUSES = ['draft', 'active', 'ended', 'archived'] as const
export type EventStatus = (typeof EVENT_STATUSES)[number]

export const ROLES = ['owner', 'coordinator', 'staff'] as const
export type Role = (typeof ROLES)[number]

export const INPUT_SOURCES = ['telegram', 'glasses', 'web', 'miniapp', 'voice', 'system', 'demo'] as const
export type InputSource = (typeof INPUT_SOURCES)[number]

export interface Instruction {
  action: string
  location: string | null
  dueAt: string | null
  priority: Priority
  note: string | null
  assigneeUserId: string | null
}

export const MATERIAL_FIELDS = ['action', 'location', 'dueAt', 'priority', 'note', 'assignee'] as const
export type MaterialField = (typeof MATERIAL_FIELDS)[number]

export interface FieldChange {
  field: MaterialField
  before: string | null
  after: string | null
}

export const LIMITS = {
  action: 120,
  location: 80,
  note: 240,
  progressNote: 240,
  declineReason: 160,
  cancelReason: 160,
  orgName: 80,
  eventName: 80,
  displayLabel: 40,
} as const

export const ERROR_CODES = [
  'STALE_REVISION',
  'INVALID_INPUT',
  'AUTH_REQUIRED',
  'FORBIDDEN',
  'MEMBERSHIP_REVOKED',
  'EVENT_NOT_ACTIVE',
  'TASK_NOT_FOUND',
  'NOT_ASSIGNEE',
  'INVALID_TRANSITION',
  'IDEMPOTENCY_CONFLICT',
  'AMBIGUOUS_ASSIGNEE',
  'AMBIGUOUS_TIME',
  'CHALLENGE_EXPIRED',
  'OFFER_EXPIRED',
  'GROUP_NOT_LINKED',
  'PROVIDER_UNAVAILABLE',
  'DELIVERY_UNKNOWN',
  'AUDIO_INVALID',
  'VOICE_DRAFT_EXPIRED',
  'RATE_LIMITED',
  'SERVICE_UNAVAILABLE',
  'NO_MATERIAL_CHANGE',
  'NOT_FOUND',
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

export class DomainError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message)
    this.name = 'DomainError'
  }
}

export function formatTaskReference(taskNumber: number): string {
  return `FL-${String(taskNumber).padStart(4, '0')}`
}

export function parseTaskReference(reference: string): number | null {
  const match = /^FL-(\d{1,7})$/i.exec(reference.trim())
  if (!match?.[1]) return null
  const value = Number.parseInt(match[1], 10)
  return value > 0 ? value : null
}

export function isTerminal(status: TaskStatus): boolean {
  return TERMINAL_STATUSES.includes(status)
}
