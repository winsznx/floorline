export type TaskStatus =
  | 'unassigned'
  | 'pending'
  | 'accepted'
  | 'in_progress'
  | 'reconfirm'
  | 'declined'
  | 'completed'
  | 'cancelled'
export type DeliveryState = 'none' | 'pending' | 'sent' | 'failed' | 'unknown' | 'blocked'
export type Role = 'owner' | 'coordinator' | 'staff'

export interface FieldChange {
  field: 'action' | 'location' | 'dueAt' | 'priority' | 'note' | 'assignee'
  before: string | null
  after: string | null
}

export interface Instruction {
  action: string
  location: string | null
  dueAt: string | null
  priority: 'normal' | 'high'
  note: string | null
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
  instruction: Instruction
  change: {
    fromRevision: number
    toRevision: number
    baseline: 'last_accepted' | 'previous'
    fields: FieldChange[]
  } | null
  delivery: { state: DeliveryState; kind: string | null; effectId: string | null }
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
  createdAt: string
  updatedAt: string
  statusChangedAt: string
}

export interface TaskDetail extends TaskView {
  revisions: {
    revision: number
    instruction: Instruction
    assignee: string | null
    changedFields: FieldChange[]
    actor: string
    source: string
    reason: string | null
    createdAt: string
  }[]
  acknowledgements: {
    revision: number
    action: string
    actor: string
    source: string
    reason: string | null
    createdAt: string
  }[]
  updates: {
    revision: number
    kind: string
    note: string | null
    actor: string
    source: string
    createdAt: string
  }[]
  deliveries: {
    id: string
    kind: string
    revision: number | null
    status: string
    attempts: number
    providerMessageId: string | null
    uncertaintyReason: string | null
    lastErrorCode: string | null
    resolution: string | null
    createdAt: string
    sentAt: string | null
  }[]
  offers: { id: string; to: string; status: string; expiresAt: string; createdAt: string }[]
}

export interface Me {
  user: { id: string; label: string; username: string | null; telegramUserId: string; isDemo: boolean }
  organisations: { id: string; slug: string; name: string; role: Role }[]
  events: {
    id: string
    orgId: string
    name: string
    status: string
    timezone: string
    role: Role
    memberCode: string | null
    label: string | null
  }[]
  session: { kind: 'web'; surface: string } | { kind: 'device'; eventId: string }
  botUsername: string | null
}

export interface EventSummary {
  id: string
  orgId: string
  name: string
  timezone: string
  status: 'draft' | 'active' | 'ended' | 'archived'
  startsAt: string | null
  endsAt: string | null
  isDemo: boolean
  settings: {
    remindersEnabled: boolean
    reminderFirstMinutes: number
    reminderRepeatMinutes: number
    reminderMax: number
    handoffExpiryMinutes: number
    aiEnabled: boolean
    voiceEnabled: boolean
  }
  viewer: {
    role: Role | null
    memberId: string | null
    memberCode: string | null
    isCoordinator: boolean
    canAdminister: boolean
    voiceConsent: boolean
  }
  telegram: {
    linked: boolean
    title: string | null
    health: 'healthy' | 'degraded' | 'disconnected' | 'unknown'
    lastInboundAt: string | null
    lastOutboundAt: string | null
  }
}

export interface Member {
  id: string
  userId: string
  label: string
  memberCode: string
  role: Role
  status?: 'active' | 'pending_approval' | 'removed'
  username?: string | null
  groupVerified?: boolean
  joinedAt?: string
  pairedDevices?: number
}

export interface Overview {
  asOfSequence: number
  counts: {
    awaitingConfirmation: number
    needsReconfirmation: number
    accepted: number
    inProgress: number
    declined: number
    completed: number
    cancelled: number
    unassigned: number
    overdue: number
  }
  deliveryIssues: Record<string, number>
}

export interface ActivityItem {
  sequence: number
  type: string
  reference: string | null
  taskId: string | null
  revision: number | null
  actor: string
  source: string
  occurredAt: string
}

export interface Version {
  build: string
  environment: string
  features: {
    telegram: boolean
    telegramTransport: string
    botUsername: string | null
    naturalLanguage: boolean
    voice: boolean
    demo: boolean
  }
}
