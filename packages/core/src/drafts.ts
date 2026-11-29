import { schema } from '@floorline/db'
import {
  checkText,
  DomainError,
  formatDueLabel,
  formatTaskReference,
  LIMITS,
  resolveDue,
} from '@floorline/domain'
import { and, eq, inArray, isNotNull, lt, or } from 'drizzle-orm'
import { requireActiveEvent, requireCoordinator, resolveEventAccess } from './access'
import type { Actor, Core } from './context'
import { minutesFrom } from './context'
import { activeBinding, scheduleJob } from './journal'
import { type Extraction, interpretVoice, pcmDurationMs, pcmLevel, type VoiceIntent } from './providers'
import {
  createTask,
  loadRevision,
  performAssigneeAction,
  requestHandoff,
  reviseTask,
  revisionToInstruction,
} from './tasks'

const { instructionDrafts, voiceDrafts, tasks, events, eventMembers } = schema

export const DRAFT_TTL_MINUTES = 10
export const AUDIO_TTL_MINUTES = 15
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024
export const MAX_AUDIO_MS = 20_000
export const MIN_AUDIO_MS = 400

// ---------------------------------------------------------------------------------------------- instruction drafts

export interface DraftFields {
  action: string | null
  location: string | null
  dueAt: string | null
  priority: 'normal' | 'high'
  note: string | null
  clears: ('location' | 'due' | 'note')[]
}

export async function createInstructionDraft(
  core: Core,
  actor: Actor,
  eventId: string,
  input: {
    text: string
    assigneeUserId: string | null
    taskId: string | null
    expectedRevision: number | null
    reply?: { chatId: string; messageId: string; bindingGeneration: number } | null
  },
) {
  const text = checkText('Instruction', input.text, 500)
  if (!text.ok) throw new DomainError('INVALID_INPUT', text.reason)
  const access = await resolveEventAccess(core.db, eventId, actor.userId)
  requireActiveEvent(access)
  requireCoordinator(access)
  if (!access.event.aiEnabled || !core.config.aiReady) {
    throw new DomainError(
      'PROVIDER_UNAVAILABLE',
      'Natural-language drafts are off for this event. Use action=, location= and due= fields instead.',
    )
  }
  if (!input.taskId && !input.assigneeUserId)
    throw new DomainError('INVALID_INPUT', 'Choose who the instruction is for')
  const [draft] = await core.db
    .insert(instructionDrafts)
    .values({
      eventId,
      taskId: input.taskId,
      expectedRevision: input.expectedRevision,
      actorUserId: actor.userId,
      sourceKind: actor.source,
      inputText: text.value,
      assigneeUserId: input.assigneeUserId,
      replyChatId: input.reply?.chatId ?? null,
      replyMessageId: input.reply?.messageId ?? null,
      bindingGeneration: input.reply?.bindingGeneration ?? null,
      status: 'processing',
      expiresAt: minutesFrom(core.now(), DRAFT_TTL_MINUTES),
    })
    .returning()
  await scheduleJob(core.db, {
    kind: 'instruction_parse',
    idempotencyKey: `instruction_parse:${draft!.id}`,
    scheduledAt: core.now(),
    payload: { draftId: draft!.id },
  })
  return draft!
}

/** Turns model output into checked fields. Times and assignees are resolved by code, never by the model. */
export function resolveExtraction(
  extraction: Extraction,
  timeZone: string,
  nowMs: number,
  isRevision: boolean,
): { fields: DraftFields; ambiguities: string[] } {
  const ambiguities = [...extraction.ambiguities]
  let dueAt: string | null = null
  if (extraction.fields.dueText) {
    const due = resolveDue(clockTime(extraction.fields.dueText), timeZone, nowMs)
    if (due.ok) dueAt = due.dueAt
    else ambiguities.push(`When exactly? "${extraction.fields.dueText}" could not be read as a time today.`)
  }
  if (extraction.intent === 'unknown') ambiguities.push('This does not read as an instruction.')
  if (!isRevision && !extraction.fields.action) ambiguities.push('What should they do?')
  return {
    fields: {
      action: extraction.fields.action,
      location: extraction.fields.location,
      dueAt,
      priority: extraction.fields.priority ?? 'normal',
      note: extraction.fields.note,
      clears: extraction.explicitClears,
    },
    ambiguities,
  }
}

/** Pulls a 24-hour clock time out of phrases like "by 14:20" or "at 9.05"; anything else is passed through unchanged. */
export function clockTime(text: string): string {
  if (/\d{4}-\d{2}-\d{2}T/.test(text)) return text.trim()
  const match = /\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/.exec(text)
  return match ? `${match[1]!.padStart(2, '0')}:${match[2]}` : text.trim()
}

export function draftPreview(fields: DraftFields, timeZone: string, nowMs: number): string {
  const lines: string[] = []
  if (fields.action) lines.push(`Action: ${fields.action}`)
  if (fields.location) lines.push(`Location: ${fields.location}`)
  if (fields.dueAt) lines.push(`Due: ${formatDueLabel(fields.dueAt, timeZone, nowMs)}`)
  if (fields.priority === 'high') lines.push('Priority: high')
  if (fields.note) lines.push(`Note: ${fields.note}`)
  for (const cleared of fields.clears) lines.push(`Clear: ${cleared}`)
  return lines.join('\n')
}

export async function getInstructionDraft(core: Core, userId: string, draftId: string) {
  const [draft] = await core.db.select().from(instructionDrafts).where(eq(instructionDrafts.id, draftId))
  if (!draft || draft.actorUserId !== userId) throw new DomainError('NOT_FOUND', 'Draft not found')
  const expired = draft.expiresAt <= core.now() && !['consumed', 'cancelled'].includes(draft.status)
  return {
    id: draft.id,
    status: expired ? 'expired' : draft.status,
    inputText: draft.inputText,
    fields: (draft.parsedFields as DraftFields | null) ?? null,
    ambiguities: draft.ambiguities,
    errorCode: draft.errorCode,
    taskId: draft.taskId,
    expectedRevision: draft.expectedRevision,
  }
}

export async function confirmInstructionDraft(core: Core, actor: Actor, draftId: string, mutationId: string) {
  const [draft] = await core.db.select().from(instructionDrafts).where(eq(instructionDrafts.id, draftId))
  if (!draft || draft.actorUserId !== actor.userId) throw new DomainError('NOT_FOUND', 'Draft not found')
  if (draft.status === 'consumed') return { taskId: draft.taskId, replayed: true }
  if (draft.status !== 'ready' || draft.expiresAt <= core.now()) {
    throw new DomainError(
      'VOICE_DRAFT_EXPIRED',
      draft.status === 'needs_clarification'
        ? 'This draft needs clarification. Send the instruction with fields instead.'
        : 'This draft is no longer available.',
    )
  }
  const fields = draft.parsedFields as unknown as DraftFields
  let taskId: string
  if (draft.taskId) {
    const result = await reviseTask(core, actor, draft.eventId, draft.taskId, {
      expectedRevision: draft.expectedRevision!,
      patch: {
        ...(fields.action ? { action: fields.action } : {}),
        ...(fields.location
          ? { location: fields.location }
          : fields.clears.includes('location')
            ? { location: null }
            : {}),
        ...(fields.dueAt ? { dueAt: fields.dueAt } : fields.clears.includes('due') ? { dueAt: null } : {}),
        ...(fields.note ? { note: fields.note } : fields.clears.includes('note') ? { note: null } : {}),
        ...(fields.priority === 'high' ? { priority: 'high' as const } : {}),
      },
      reason: 'natural-language draft',
      mutationId,
    })
    taskId = result.taskId
  } else {
    const binding = draft.replyChatId ? await activeBinding(core.db, draft.eventId) : null
    const result = await createTask(core, actor, draft.eventId, {
      assigneeUserId: draft.assigneeUserId!,
      instruction: {
        action: fields.action!,
        location: fields.location,
        dueAt: fields.dueAt,
        priority: fields.priority,
        note: fields.note,
      },
      mutationId,
      telegram:
        binding && draft.replyChatId === binding.chatId && draft.replyMessageId
          ? {
              bindingId: binding.id,
              bindingGeneration: binding.generation,
              chatId: binding.chatId,
              messageId: draft.replyMessageId,
              updateId: `draft:${draft.id}`,
            }
          : null,
    })
    taskId = result.taskId
  }
  await core.db
    .update(instructionDrafts)
    .set({ status: 'consumed', consumedAt: core.now(), taskId })
    .where(eq(instructionDrafts.id, draftId))
  return { taskId, replayed: false }
}

export async function cancelInstructionDraft(core: Core, userId: string, draftId: string) {
  const updated = await core.db
    .update(instructionDrafts)
    .set({ status: 'cancelled' })
    .where(
      and(
        eq(instructionDrafts.id, draftId),
        eq(instructionDrafts.actorUserId, userId),
        inArray(instructionDrafts.status, ['processing', 'ready', 'needs_clarification']),
      ),
    )
    .returning({ id: instructionDrafts.id })
  if (updated.length === 0) throw new DomainError('NOT_FOUND', 'Draft not found or already closed')
}

/** Context sent to the model for a revision draft: the current fields only, nothing else from the event. */
export async function draftContext(core: Core, draftId: string) {
  const [draft] = await core.db.select().from(instructionDrafts).where(eq(instructionDrafts.id, draftId))
  if (!draft) return null
  const [event] = await core.db.select().from(events).where(eq(events.id, draft.eventId))
  let current: {
    action: string
    location: string | null
    due: string | null
    priority: string
    note: string | null
  } | null = null
  if (draft.taskId) {
    const [task] = await core.db.select().from(tasks).where(eq(tasks.id, draft.taskId))
    const instruction = revisionToInstruction(await loadRevision(core.db, task!.id, task!.currentRevision))
    current = {
      action: instruction.action,
      location: instruction.location,
      due: instruction.dueAt
        ? formatDueLabel(instruction.dueAt, event!.timezone, core.now().getTime())
        : null,
      priority: instruction.priority,
      note: instruction.note,
    }
  }
  return { draft, event: event!, current }
}

// ---------------------------------------------------------------------------------------------- voice drafts

export interface VoiceUpload {
  taskId: string
  expectedRevision: number
  clientDraftId: string
  pcm: Buffer
}

export async function createVoiceDraft(core: Core, actor: Actor, eventId: string, input: VoiceUpload) {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(input.clientDraftId))
    throw new DomainError('INVALID_INPUT', 'Invalid draft id')
  if (input.pcm.length === 0 || input.pcm.length % 2 !== 0)
    throw new DomainError('AUDIO_INVALID', 'Audio must be 16-bit PCM')
  if (input.pcm.length > MAX_AUDIO_BYTES) throw new DomainError('AUDIO_INVALID', 'Recording is too large')
  const durationMs = pcmDurationMs(input.pcm.length)
  if (durationMs > MAX_AUDIO_MS) throw new DomainError('AUDIO_INVALID', 'Recording is longer than 20 seconds')
  if (durationMs < MIN_AUDIO_MS) throw new DomainError('AUDIO_INVALID', 'Recording is too short')
  if (!core.config.sttReady)
    throw new DomainError(
      'PROVIDER_UNAVAILABLE',
      'Voice is not available right now. Use touch options instead.',
    )
  const access = await resolveEventAccess(core.db, eventId, actor.userId)
  requireActiveEvent(access)
  if (!access.member) throw new DomainError('FORBIDDEN', 'You are not a member of this event')
  if (!access.event.voiceEnabled)
    throw new DomainError('FORBIDDEN', 'Voice updates are turned off for this event')
  if (!access.member.voiceConsentAt) throw new DomainError('FORBIDDEN', 'Allow voice updates first')
  const [task] = await core.db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, input.taskId), eq(tasks.eventId, eventId)))
  if (!task) throw new DomainError('TASK_NOT_FOUND', 'Task not found')
  if (task.assigneeUserId !== actor.userId)
    throw new DomainError('NOT_ASSIGNEE', 'This task is assigned to someone else')
  if (task.currentRevision !== input.expectedRevision) {
    throw new DomainError('STALE_REVISION', 'This instruction changed. Review the latest version.', {
      expectedRevision: input.expectedRevision,
      currentRevision: task.currentRevision,
    })
  }
  const level = pcmLevel(input.pcm)
  const silent = level < 0.003
  const [draft] = await core.db
    .insert(voiceDrafts)
    .values({
      eventId,
      taskId: task.id,
      revision: task.currentRevision,
      actorUserId: actor.userId,
      deviceSessionId: actor.deviceSessionId ?? null,
      clientDraftId: input.clientDraftId,
      audio: silent ? null : core.secrets.encrypt(input.pcm),
      durationMs,
      status: silent ? 'failed' : 'uploaded',
      errorCode: silent ? 'NO_SPEECH' : null,
      expiresAt: minutesFrom(core.now(), DRAFT_TTL_MINUTES),
    })
    .onConflictDoNothing({ target: [voiceDrafts.actorUserId, voiceDrafts.clientDraftId] })
    .returning()
  if (!draft) {
    const [existing] = await core.db
      .select()
      .from(voiceDrafts)
      .where(
        and(eq(voiceDrafts.actorUserId, actor.userId), eq(voiceDrafts.clientDraftId, input.clientDraftId)),
      )
    return voiceDraftView(existing!)
  }
  if (!silent) {
    await scheduleJob(core.db, {
      kind: 'voice_transcribe',
      idempotencyKey: `voice_transcribe:${draft.id}`,
      scheduledAt: core.now(),
      payload: { draftId: draft.id },
    })
  }
  return voiceDraftView(draft)
}

type VoiceRow = typeof voiceDrafts.$inferSelect

function voiceDraftView(row: VoiceRow) {
  return {
    id: row.id,
    taskId: row.taskId,
    revision: row.revision,
    status: row.status,
    transcript: row.transcript,
    proposedIntent: row.interpretedIntent as VoiceIntent | null,
    note: row.interpretedNote,
    errorCode: row.errorCode,
    durationMs: row.durationMs,
    expiresAt: row.expiresAt.toISOString(),
  }
}

export async function getVoiceDraft(core: Core, userId: string, draftId: string) {
  const [row] = await core.db.select().from(voiceDrafts).where(eq(voiceDrafts.id, draftId))
  if (!row || row.actorUserId !== userId) throw new DomainError('NOT_FOUND', 'Draft not found')
  const [task] = await core.db
    .select({ currentRevision: tasks.currentRevision })
    .from(tasks)
    .where(eq(tasks.id, row.taskId))
  const view = voiceDraftView(row)
  if (task && task.currentRevision !== row.revision && !['consumed', 'cancelled'].includes(row.status)) {
    return { ...view, status: 'expired' as const, errorCode: 'REVISION_CHANGED' }
  }
  if (row.expiresAt <= core.now() && !['consumed', 'cancelled'].includes(row.status))
    return { ...view, status: 'expired' as const }
  return view
}

/** Worker: decrypts, transcribes, deletes the audio and proposes an intent. */
export async function transcribeVoiceDraft(
  core: Core,
  draftId: string,
  run: (wavPcm: Buffer) => Promise<string>,
) {
  const [row] = await core.db.select().from(voiceDrafts).where(eq(voiceDrafts.id, draftId))
  if (row?.status !== 'uploaded' || !row.audio) return
  await core.db.update(voiceDrafts).set({ status: 'processing' }).where(eq(voiceDrafts.id, draftId))
  let transcript: string
  try {
    transcript = await run(core.secrets.decrypt(row.audio))
  } catch (error) {
    await core.db
      .update(voiceDrafts)
      .set({
        status: 'failed',
        audio: null,
        errorCode: error instanceof DomainError ? error.code : 'PROVIDER_UNAVAILABLE',
      })
      .where(eq(voiceDrafts.id, draftId))
    return
  }
  const cleaned = transcript.replace(/\s+/g, ' ').trim()
  const [current] = await core.db.select().from(voiceDrafts).where(eq(voiceDrafts.id, draftId))
  if (current?.status !== 'processing') {
    await core.db.update(voiceDrafts).set({ audio: null }).where(eq(voiceDrafts.id, draftId))
    return
  }
  if (cleaned.length < 2) {
    await core.db
      .update(voiceDrafts)
      .set({ status: 'failed', audio: null, transcript: '', errorCode: 'NO_SPEECH' })
      .where(eq(voiceDrafts.id, draftId))
    return
  }
  const tooLong = [...cleaned].length > LIMITS.progressNote
  await core.db
    .update(voiceDrafts)
    .set({
      status: tooLong ? 'needs_clarification' : 'ready',
      audio: null,
      transcript: cleaned,
      interpretedIntent: interpretVoice(cleaned),
      interpretedNote: tooLong ? null : cleaned,
      errorCode: tooLong ? 'TOO_LONG' : null,
    })
    .where(eq(voiceDrafts.id, draftId))
}

export async function confirmVoiceDraft(
  core: Core,
  actor: Actor,
  eventId: string,
  draftId: string,
  input: { expectedRevision: number; intent: VoiceIntent; mutationId: string },
) {
  const [row] = await core.db
    .select()
    .from(voiceDrafts)
    .where(and(eq(voiceDrafts.id, draftId), eq(voiceDrafts.eventId, eventId)))
  if (!row || row.actorUserId !== actor.userId) throw new DomainError('NOT_FOUND', 'Draft not found')
  if (row.status !== 'ready' && row.status !== 'consumed')
    throw new DomainError('VOICE_DRAFT_EXPIRED', 'This recording is not ready to send')
  if (row.expiresAt <= core.now() && row.status !== 'consumed')
    throw new DomainError('VOICE_DRAFT_EXPIRED', 'This recording expired. Record it again.')
  if (row.revision !== input.expectedRevision) {
    await core.db
      .update(voiceDrafts)
      .set({ status: 'expired', errorCode: 'REVISION_CHANGED' })
      .where(eq(voiceDrafts.id, draftId))
    throw new DomainError(
      'STALE_REVISION',
      'The instruction changed while you were recording. Review it and record again.',
      { expectedRevision: input.expectedRevision },
    )
  }
  const note = row.interpretedNote
  const result =
    input.intent === 'handoff_request'
      ? await requestHandoff(core, { ...actor, source: 'voice' }, eventId, row.taskId, {
          expectedRevision: row.revision,
          reason: note,
          mutationId: input.mutationId,
        })
      : await performAssigneeAction(core, { ...actor, source: 'voice' }, eventId, row.taskId, {
          action: input.intent,
          expectedRevision: row.revision,
          note,
          mutationId: input.mutationId,
        })
  await core.db
    .update(voiceDrafts)
    .set({ status: 'consumed', consumedAt: core.now(), transcript: null })
    .where(eq(voiceDrafts.id, draftId))
  return result
}

export async function cancelVoiceDraft(core: Core, userId: string, draftId: string) {
  await core.db
    .update(voiceDrafts)
    .set({ status: 'cancelled', audio: null, transcript: null })
    .where(
      and(
        eq(voiceDrafts.id, draftId),
        eq(voiceDrafts.actorUserId, userId),
        inArray(voiceDrafts.status, ['uploaded', 'processing', 'ready', 'needs_clarification', 'failed']),
      ),
    )
}

/** Retention: no raw audio older than the TTL survives, and unconfirmed drafts expire. */
export async function sweepDrafts(core: Core) {
  const now = core.now()
  const audioCutoff = minutesFrom(now, -AUDIO_TTL_MINUTES)
  const purgedAudio = await core.db
    .update(voiceDrafts)
    .set({ audio: null })
    .where(and(isNotNull(voiceDrafts.audio), lt(voiceDrafts.createdAt, audioCutoff)))
    .returning({ id: voiceDrafts.id })
  const expiredVoice = await core.db
    .update(voiceDrafts)
    .set({ status: 'expired', audio: null, transcript: null })
    .where(
      and(
        lt(voiceDrafts.expiresAt, now),
        inArray(voiceDrafts.status, ['uploaded', 'processing', 'ready', 'needs_clarification', 'failed']),
      ),
    )
    .returning({ id: voiceDrafts.id })
  const expiredInstructions = await core.db
    .update(instructionDrafts)
    .set({ status: 'expired' })
    .where(
      and(
        lt(instructionDrafts.expiresAt, now),
        inArray(instructionDrafts.status, ['processing', 'ready', 'needs_clarification']),
      ),
    )
    .returning({ id: instructionDrafts.id })
  await core.db
    .update(voiceDrafts)
    .set({ transcript: null })
    .where(
      and(
        isNotNull(voiceDrafts.transcript),
        or(eq(voiceDrafts.status, 'expired'), eq(voiceDrafts.status, 'cancelled')),
      ),
    )
  return {
    purgedAudio: purgedAudio.length,
    expiredVoice: expiredVoice.length,
    expiredInstructions: expiredInstructions.length,
  }
}

export async function memberHasVoiceConsent(core: Core, eventId: string, userId: string) {
  const [m] = await core.db
    .select({ at: eventMembers.voiceConsentAt })
    .from(eventMembers)
    .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, userId)))
  return Boolean(m?.at)
}

export function referenceFor(taskNumber: number) {
  return formatTaskReference(taskNumber)
}
