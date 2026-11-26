import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const createdAt = () => ts('created_at').notNull().defaultNow()

export const roleEnum = pgEnum('role', ['owner', 'coordinator', 'staff'])
export const memberStatusEnum = pgEnum('member_status', ['active', 'pending_approval', 'removed'])
export const eventStatusEnum = pgEnum('event_status', ['draft', 'active', 'ended', 'archived'])
export const taskStatusEnum = pgEnum('task_status', [
  'unassigned',
  'pending',
  'accepted',
  'in_progress',
  'reconfirm',
  'declined',
  'completed',
  'cancelled',
])
export const priorityEnum = pgEnum('priority', ['normal', 'high'])
export const sourceEnum = pgEnum('input_source', [
  'telegram',
  'glasses',
  'web',
  'miniapp',
  'voice',
  'system',
  'demo',
])
export const bindingStateEnum = pgEnum('binding_state', ['active', 'revoked', 'blocked'])
export const healthEnum = pgEnum('integration_health', ['healthy', 'degraded', 'disconnected', 'unknown'])
export const challengePurposeEnum = pgEnum('challenge_purpose', ['login', 'group_link'])
export const challengeStateEnum = pgEnum('challenge_state', [
  'pending',
  'awaiting_approval',
  'approved',
  'consumed',
  'rejected',
  'expired',
])
export const pairingStateEnum = pgEnum('pairing_state', [
  'pending',
  'approved',
  'consumed',
  'expired',
  'rejected',
])
export const ackActionEnum = pgEnum('ack_action', ['accept', 'decline', 'relinquish'])
export const updateKindEnum = pgEnum('update_kind', ['progress', 'complete', 'handoff_request'])
export const offerStatusEnum = pgEnum('offer_status', [
  'pending',
  'accepted',
  'declined',
  'expired',
  'cancelled',
])
export const draftStatusEnum = pgEnum('draft_status', [
  'uploaded',
  'processing',
  'ready',
  'needs_clarification',
  'failed',
  'cancelled',
  'expired',
  'consumed',
])
export const outboxStatusEnum = pgEnum('outbox_status', [
  'pending',
  'leased',
  'sending',
  'sent',
  'retry_scheduled',
  'failed',
  'unknown',
  'blocked',
  'cancelled',
])
export const jobStatusEnum = pgEnum('job_status', ['scheduled', 'leased', 'done', 'failed', 'cancelled'])
export const updateStatusEnum = pgEnum('telegram_update_status', [
  'received',
  'processed',
  'ignored',
  'failed',
])

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  telegramUserId: text('telegram_user_id').notNull().unique(),
  displayLabel: text('display_label').notNull(),
  usernameSnapshot: text('username_snapshot'),
  isDemo: boolean('is_demo').notNull().default(false),
  createdAt: createdAt(),
  disabledAt: ts('disabled_at'),
})

export const webSessions = pgTable(
  'web_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    tokenHash: text('token_hash').notNull().unique(),
    surface: text('surface').notNull(),
    createdAt: createdAt(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    revokedAt: ts('revoked_at'),
  },
  (t) => [index('web_sessions_user_idx').on(t.userId)],
)

export const organisations = pgTable('organisations', {
  id: uuid('id').primaryKey().defaultRandom(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  retentionDays: integer('retention_days').notNull().default(90),
  isDemo: boolean('is_demo').notNull().default(false),
  createdAt: createdAt(),
  archivedAt: ts('archived_at'),
})

export const orgMembers = pgTable(
  'org_members',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    role: roleEnum('role').notNull(),
    status: memberStatusEnum('status').notNull().default('active'),
    invitedBy: uuid('invited_by').references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] })],
)

export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    timezone: text('timezone').notNull(),
    startsAt: ts('starts_at'),
    endsAt: ts('ends_at'),
    status: eventStatusEnum('status').notNull().default('draft'),
    reminderFirstMinutes: integer('reminder_first_minutes').notNull().default(2),
    reminderRepeatMinutes: integer('reminder_repeat_minutes').notNull().default(5),
    reminderMax: integer('reminder_max').notNull().default(2),
    remindersEnabled: boolean('reminders_enabled').notNull().default(true),
    handoffExpiryMinutes: integer('handoff_expiry_minutes').notNull().default(5),
    aiEnabled: boolean('ai_enabled').notNull().default(false),
    voiceEnabled: boolean('voice_enabled').notNull().default(true),
    nextTaskNumber: integer('next_task_number').notNull().default(1),
    nextMemberNumber: integer('next_member_number').notNull().default(1),
    nextSequence: bigint('next_sequence', { mode: 'number' }).notNull().default(1),
    isDemo: boolean('is_demo').notNull().default(false),
    demoExpiresAt: ts('demo_expires_at'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    endedAt: ts('ended_at'),
  },
  (t) => [
    index('events_org_idx').on(t.orgId),
    check('events_reminder_bounds', sql`${t.reminderMax} between 0 and 5`),
    check('events_handoff_bounds', sql`${t.handoffExpiryMinutes} between 1 and 30`),
  ],
)

export const eventMembers = pgTable(
  'event_members',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    role: roleEnum('role').notNull(),
    status: memberStatusEnum('status').notNull().default('active'),
    displayLabel: text('display_label').notNull(),
    memberCode: text('member_code').notNull(),
    groupVerified: boolean('group_verified').notNull().default(false),
    voiceConsentAt: ts('voice_consent_at'),
    joinedAt: createdAt(),
    removedAt: ts('removed_at'),
  },
  (t) => [
    uniqueIndex('event_members_event_user_uq').on(t.eventId, t.userId),
    uniqueIndex('event_members_code_uq').on(t.eventId, t.memberCode),
    index('event_members_user_idx').on(t.userId),
  ],
)

export const telegramBindings = pgTable(
  'telegram_bindings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    chatId: text('chat_id').notNull(),
    chatType: text('chat_type').notNull(),
    title: text('title').notNull(),
    generation: integer('generation').notNull(),
    state: bindingStateEnum('state').notNull().default('active'),
    health: healthEnum('health').notNull().default('unknown'),
    permissionSnapshot: jsonb('permission_snapshot').$type<Record<string, unknown>>().notNull().default({}),
    linkedBy: uuid('linked_by')
      .notNull()
      .references(() => users.id),
    linkedAt: createdAt(),
    revokedAt: ts('revoked_at'),
    lastInboundAt: ts('last_inbound_at'),
    lastOutboundAt: ts('last_outbound_at'),
    lastErrorCode: text('last_error_code'),
    lastErrorAt: ts('last_error_at'),
  },
  (t) => [
    uniqueIndex('telegram_bindings_active_chat_uq').on(t.chatId).where(sql`${t.state} = 'active'`),
    uniqueIndex('telegram_bindings_active_event_uq').on(t.eventId).where(sql`${t.state} = 'active'`),
  ],
)

export const authChallenges = pgTable(
  'auth_challenges',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    purpose: challengePurposeEnum('purpose').notNull(),
    codeHash: text('code_hash').notNull().unique(),
    browserBindingHash: text('browser_binding_hash'),
    eventId: uuid('event_id').references(() => events.id, { onDelete: 'cascade' }),
    initiatorUserId: uuid('initiator_user_id').references(() => users.id),
    claimedUserId: uuid('claimed_user_id').references(() => users.id),
    candidate: jsonb('candidate').$type<Record<string, unknown>>(),
    state: challengeStateEnum('state').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: ts('expires_at').notNull(),
    consumedAt: ts('consumed_at'),
    createdAt: createdAt(),
  },
  (t) => [index('auth_challenges_expiry_idx').on(t.expiresAt)],
)

export const invitations = pgTable('invitations', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' }),
  eventId: uuid('event_id')
    .notNull()
    .references(() => events.id, { onDelete: 'cascade' }),
  role: roleEnum('role').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  targetTelegramUserId: text('target_telegram_user_id'),
  requiresApproval: boolean('requires_approval').notNull().default(true),
  maxUses: integer('max_uses').notNull().default(1),
  uses: integer('uses').notNull().default(0),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: createdAt(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
})

export const pairingChallenges = pgTable(
  'pairing_challenges',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    codeHash: text('code_hash').notNull(),
    pollingSecretHash: text('polling_secret_hash').notNull(),
    state: pairingStateEnum('state').notNull().default('pending'),
    approvedUserId: uuid('approved_user_id').references(() => users.id),
    approvedEventId: uuid('approved_event_id').references(() => events.id, { onDelete: 'cascade' }),
    deviceLabel: text('device_label'),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: ts('expires_at').notNull(),
    consumedAt: ts('consumed_at'),
    createdAt: createdAt(),
  },
  (t) => [index('pairing_code_idx').on(t.codeHash)],
)

export const deviceSessions = pgTable(
  'device_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    pairedAt: createdAt(),
    lastSeenAt: ts('last_seen_at'),
    heartbeatAt: ts('heartbeat_at'),
    revokedAt: ts('revoked_at'),
    revokedReason: text('revoked_reason'),
  },
  (t) => [index('device_sessions_user_idx').on(t.userId)],
)

export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => deviceSessions.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    parentId: uuid('parent_id'),
    expiresAt: ts('expires_at').notNull(),
    usedAt: ts('used_at'),
    revokedAt: ts('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [index('refresh_tokens_session_idx').on(t.sessionId)],
)

export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    taskNumber: integer('task_number').notNull(),
    assigneeUserId: uuid('assignee_user_id').references(() => users.id),
    currentRevision: integer('current_revision').notNull().default(1),
    acceptedRevision: integer('accepted_revision'),
    lastAcceptedRevision: integer('last_accepted_revision'),
    status: taskStatusEnum('status').notNull(),
    sourceBindingId: uuid('source_binding_id').references(() => telegramBindings.id),
    sourceMessageId: text('source_message_id'),
    summaryMessageId: text('summary_message_id'),
    reopensTaskId: uuid('reopens_task_id'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    statusChangedAt: ts('status_changed_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('tasks_event_number_uq').on(t.eventId, t.taskNumber),
    uniqueIndex('tasks_source_message_uq')
      .on(t.sourceBindingId, t.sourceMessageId)
      .where(sql`${t.sourceMessageId} is not null`),
    index('tasks_event_status_idx').on(t.eventId, t.status, t.updatedAt, t.id),
    index('tasks_assignee_idx').on(t.eventId, t.assigneeUserId, t.status),
    check('tasks_revision_positive', sql`${t.currentRevision} >= 1`),
    check(
      'tasks_accepted_is_current',
      sql`${t.acceptedRevision} is null or ${t.acceptedRevision} = ${t.currentRevision}`,
    ),
    check(
      'tasks_operational_acceptance',
      sql`(${t.status} in ('accepted','in_progress') and ${t.acceptedRevision} is not null) or ${t.status} not in ('accepted','in_progress')`,
    ),
  ],
)

export const taskRevisions = pgTable(
  'task_revisions',
  {
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull(),
    action: text('action').notNull(),
    location: text('location'),
    dueAt: ts('due_at'),
    priority: priorityEnum('priority').notNull().default('normal'),
    note: text('note'),
    assigneeUserId: uuid('assignee_user_id').references(() => users.id),
    normalizedHash: text('normalized_hash').notNull(),
    sourceKind: sourceEnum('source_kind').notNull(),
    sourceUpdateId: text('source_update_id'),
    sourceMessageId: text('source_message_id'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    changeReason: text('change_reason'),
    changedFields: jsonb('changed_fields')
      .$type<{ field: string; before: string | null; after: string | null }[]>()
      .notNull()
      .default([]),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.taskId, t.revision] })],
)

export const acknowledgements = pgTable(
  'acknowledgements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').notNull(),
    revision: integer('revision').notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    source: sourceEnum('source').notNull(),
    action: ackActionEnum('action').notNull(),
    reason: text('reason'),
    mutationId: text('mutation_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.taskId, t.revision],
      foreignColumns: [taskRevisions.taskId, taskRevisions.revision],
    }).onDelete('cascade'),
    uniqueIndex('acknowledgements_accept_uq')
      .on(t.taskId, t.revision, t.actorUserId)
      .where(sql`${t.action} = 'accept'`),
    index('acknowledgements_task_idx').on(t.taskId),
  ],
)

export const taskUpdates = pgTable(
  'task_updates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: uuid('task_id').notNull(),
    revision: integer('revision').notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    kind: updateKindEnum('kind').notNull(),
    note: text('note'),
    inputSource: sourceEnum('input_source').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.taskId, t.revision],
      foreignColumns: [taskRevisions.taskId, taskRevisions.revision],
    }).onDelete('cascade'),
    index('task_updates_task_idx').on(t.taskId),
  ],
)

export const handoffOffers = pgTable(
  'handoff_offers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    expectedRevision: integer('expected_revision').notNull(),
    fromUserId: uuid('from_user_id').references(() => users.id),
    toUserId: uuid('to_user_id')
      .notNull()
      .references(() => users.id),
    proposedSnapshotHash: text('proposed_snapshot_hash').notNull(),
    status: offerStatusEnum('status').notNull().default('pending'),
    proposedBy: uuid('proposed_by')
      .notNull()
      .references(() => users.id),
    expiresAt: ts('expires_at').notNull(),
    resolvedAt: ts('resolved_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('handoff_offers_pending_uq').on(t.taskId).where(sql`${t.status} = 'pending'`)],
)

export const telegramUpdates = pgTable(
  'telegram_updates',
  {
    botId: text('bot_id').notNull(),
    updateId: bigint('update_id', { mode: 'number' }).notNull(),
    kind: text('kind').notNull(),
    chatId: text('chat_id'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: updateStatusEnum('status').notNull().default('received'),
    errorCode: text('error_code'),
    receivedAt: ts('received_at').notNull().defaultNow(),
    processedAt: ts('processed_at'),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.botId, t.updateId] }),
    index('telegram_updates_status_idx').on(t.status, t.receivedAt),
  ],
)

export const telegramSourceState = pgTable(
  'telegram_source_state',
  {
    bindingId: uuid('binding_id')
      .notNull()
      .references(() => telegramBindings.id, { onDelete: 'cascade' }),
    messageId: text('message_id').notNull(),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    sourceRevision: integer('source_revision').notNull(),
    lastEditAt: ts('last_edit_at'),
    fingerprint: text('fingerprint').notNull(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.bindingId, t.messageId] })],
)

export const actionTokens = pgTable('action_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  tokenHash: text('token_hash').notNull().unique(),
  eventId: uuid('event_id')
    .notNull()
    .references(() => events.id, { onDelete: 'cascade' }),
  taskId: uuid('task_id')
    .notNull()
    .references(() => tasks.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull(),
  actorUserId: uuid('actor_user_id')
    .notNull()
    .references(() => users.id),
  operation: text('operation').notNull(),
  offerId: uuid('offer_id').references(() => handoffOffers.id, { onDelete: 'cascade' }),
  bindingGeneration: integer('binding_generation').notNull(),
  expiresAt: ts('expires_at').notNull(),
  consumedAt: ts('consumed_at'),
  createdAt: createdAt(),
})

export const instructionDrafts = pgTable('instruction_drafts', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id')
    .notNull()
    .references(() => events.id, { onDelete: 'cascade' }),
  taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'cascade' }),
  expectedRevision: integer('expected_revision'),
  actorUserId: uuid('actor_user_id')
    .notNull()
    .references(() => users.id),
  sourceKind: sourceEnum('source_kind').notNull(),
  inputText: text('input_text').notNull(),
  assigneeUserId: uuid('assignee_user_id').references(() => users.id),
  parsedFields: jsonb('parsed_fields').$type<Record<string, unknown>>(),
  ambiguities: jsonb('ambiguities').$type<string[]>().notNull().default([]),
  status: draftStatusEnum('status').notNull().default('processing'),
  replyChatId: text('reply_chat_id'),
  replyMessageId: text('reply_message_id'),
  bindingGeneration: integer('binding_generation'),
  errorCode: text('error_code'),
  expiresAt: ts('expires_at').notNull(),
  consumedAt: ts('consumed_at'),
  createdAt: createdAt(),
})

export const voiceDrafts = pgTable(
  'voice_drafts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    deviceSessionId: uuid('device_session_id').references(() => deviceSessions.id, { onDelete: 'set null' }),
    clientDraftId: text('client_draft_id').notNull(),
    audio: text('audio'),
    durationMs: integer('duration_ms').notNull(),
    transcript: text('transcript'),
    interpretedIntent: text('interpreted_intent'),
    interpretedNote: text('interpreted_note'),
    status: draftStatusEnum('status').notNull().default('uploaded'),
    errorCode: text('error_code'),
    expiresAt: ts('expires_at').notNull(),
    consumedAt: ts('consumed_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('voice_drafts_client_uq').on(t.actorUserId, t.clientDraftId)],
)

export const domainEvents = pgTable(
  'domain_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    sequence: bigint('sequence', { mode: 'number' }).notNull(),
    taskId: uuid('task_id'),
    revision: integer('revision'),
    type: text('type').notNull(),
    actorUserId: uuid('actor_user_id'),
    source: sourceEnum('source').notNull(),
    audience: jsonb('audience').$type<string[] | null>(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('domain_events_sequence_uq').on(t.eventId, t.sequence)],
)

export const outbox = pgTable(
  'outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id'),
    revision: integer('revision'),
    domainEventId: uuid('domain_event_id'),
    effectKey: text('effect_key').notNull().unique(),
    kind: text('kind').notNull(),
    operation: text('operation').notNull(),
    bindingId: uuid('binding_id').references(() => telegramBindings.id),
    bindingGeneration: integer('binding_generation'),
    destination: text('destination').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: outboxStatusEnum('status').notNull().default('pending'),
    attemptCount: integer('attempt_count').notNull().default(0),
    nextAttemptAt: ts('next_attempt_at').notNull().defaultNow(),
    leaseUntil: ts('lease_until'),
    leaseOwner: text('lease_owner'),
    providerMessageId: text('provider_message_id'),
    uncertaintyReason: text('uncertainty_reason'),
    lastErrorCode: text('last_error_code'),
    resolvedBy: uuid('resolved_by'),
    resolution: text('resolution'),
    createdAt: createdAt(),
    sentAt: ts('sent_at'),
  },
  (t) => [index('outbox_due_idx').on(t.status, t.nextAttemptAt), index('outbox_task_idx').on(t.taskId)],
)

export const deliveryAttempts = pgTable('delivery_attempts', {
  id: uuid('id').primaryKey().defaultRandom(),
  outboxId: uuid('outbox_id')
    .notNull()
    .references(() => outbox.id, { onDelete: 'cascade' }),
  attemptNo: integer('attempt_no').notNull(),
  startedAt: ts('started_at').notNull(),
  endedAt: ts('ended_at'),
  result: text('result').notNull(),
  providerErrorCode: text('provider_error_code'),
  providerDescription: text('provider_description'),
  durationMs: integer('duration_ms'),
  responseMessageId: text('response_message_id'),
})

export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    scheduledAt: ts('scheduled_at').notNull(),
    status: jobStatusEnum('status').notNull().default('scheduled'),
    attempts: integer('attempts').notNull().default(0),
    leaseUntil: ts('lease_until'),
    leaseOwner: text('lease_owner'),
    lastErrorCode: text('last_error_code'),
    skippedReason: text('skipped_reason'),
    createdAt: createdAt(),
    finishedAt: ts('finished_at'),
  },
  (t) => [index('jobs_due_idx').on(t.status, t.scheduledAt)],
)

export const idempotencyRecords = pgTable(
  'idempotency_records',
  {
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    actorUserId: uuid('actor_user_id').notNull(),
    mutationId: text('mutation_id').notNull(),
    payloadHash: text('payload_hash').notNull(),
    operation: text('operation').notNull(),
    result: jsonb('result').$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.actorUserId, t.mutationId] })],
)

export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id'),
    eventId: uuid('event_id'),
    actorUserId: uuid('actor_user_id'),
    source: text('source').notNull(),
    action: text('action').notNull(),
    targetRef: text('target_ref'),
    outcome: text('outcome').notNull(),
    correlationId: text('correlation_id'),
    createdAt: createdAt(),
  },
  (t) => [index('audit_events_event_idx').on(t.eventId, t.createdAt)],
)

export const rateLimits = pgTable(
  'rate_limits',
  {
    bucket: text('bucket').notNull(),
    windowStart: ts('window_start').notNull(),
    count: integer('count').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.bucket, t.windowStart] })],
)

export const demoSessions = pgTable('demo_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tokenHash: text('token_hash').notNull().unique(),
  eventId: uuid('event_id')
    .notNull()
    .references(() => events.id, { onDelete: 'cascade' }),
  coordinatorUserId: uuid('coordinator_user_id')
    .notNull()
    .references(() => users.id),
  wearerUserId: uuid('wearer_user_id')
    .notNull()
    .references(() => users.id),
  ipBucket: text('ip_bucket').notNull(),
  createdAt: createdAt(),
  expiresAt: ts('expires_at').notNull(),
})

export const serviceHeartbeats = pgTable('service_heartbeats', {
  name: text('name').primaryKey(),
  beatAt: ts('beat_at').notNull(),
  buildSha: text('build_sha').notNull(),
  details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
})
