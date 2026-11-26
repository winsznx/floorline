/** Shapes of the API responses the glasses read. They mirror `TaskView` in @floorline/core. */

export type TaskStatus =
  | 'unassigned'
  | 'pending'
  | 'accepted'
  | 'in_progress'
  | 'reconfirm'
  | 'declined'
  | 'completed'
  | 'cancelled'

export interface FieldChange {
  field: 'action' | 'location' | 'dueAt' | 'priority' | 'note' | 'assignee'
  before: string | null
  after: string | null
}

export interface TaskView {
  id: string
  reference: string
  eventId: string
  status: TaskStatus
  currentRevision: number
  acceptedRevision: number | null
  lastAcceptedRevision: number | null
  assignee: { id: string; label: string } | null
  instruction: {
    action: string
    location: string | null
    dueAt: string | null
    priority: 'normal' | 'high'
    note: string | null
  }
  change: {
    fromRevision: number
    toRevision: number
    baseline: 'last_accepted' | 'previous'
    fields: FieldChange[]
  } | null
  delivery: {
    state: 'none' | 'pending' | 'sent' | 'failed' | 'unknown' | 'blocked'
    kind: string | null
    effectId: string | null
  }
  attention: { overdue: boolean; requiresConfirmation: boolean }
  offer: {
    id: string
    toUserId: string
    toLabel: string
    fromLabel: string | null
    expiresAt: string
    expectedRevision: number
  } | null
  allowedActions: string[]
}

export interface QueueResponse {
  asOfSequence: number
  event: { id: string; name: string; status: 'draft' | 'active' | 'ended' | 'archived'; timezone: string }
  items: TaskView[]
}

export interface VoiceDraft {
  id: string
  taskId: string
  revision: number
  status:
    | 'uploaded'
    | 'processing'
    | 'ready'
    | 'needs_clarification'
    | 'failed'
    | 'cancelled'
    | 'expired'
    | 'consumed'
  transcript: string | null
  proposedIntent: VoiceIntent | null
  note: string | null
  errorCode: string | null
}

export type VoiceIntent = 'progress' | 'complete' | 'decline' | 'handoff_request'
