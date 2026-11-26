import {
  type Core,
  draftContext,
  draftPreview,
  expireHandoffOffer,
  extractInstruction,
  fireReminder,
  pcmToWav,
  type ReminderPayload,
  resolveExtraction,
  transcribe,
  transcribeVoiceDraft,
} from '@floorline/core'
import { schema } from '@floorline/db'
import { DomainError } from '@floorline/domain'
import type { TelegramClient } from '@floorline/telegram'
import { eq, inArray, sql } from 'drizzle-orm'

const { jobs, instructionDrafts, telegramBindings } = schema

type JobRow = typeof jobs.$inferSelect

export interface JobDeps {
  core: Core
  telegram: TelegramClient | null
  workerId: string
  log: (msg: string, fields?: Record<string, unknown>) => void
}

export async function claimJobs(deps: JobDeps, limit = 10): Promise<JobRow[]> {
  const lease = deps.core.config.JOB_LEASE_SECONDS
  const result = await deps.core.db.execute<{ id: string }>(sql`
    update ${jobs} set status = 'leased', attempts = attempts + 1, lease_owner = ${deps.workerId}, lease_until = now() + make_interval(secs => ${lease})
    where id in (
      select id from ${jobs}
      where (status = 'scheduled' and scheduled_at <= now()) or (status = 'leased' and lease_until < now())
      order by scheduled_at limit ${limit}
      for update skip locked
    )
    returning id`)
  const ids = result.rows.map((r) => r.id)
  if (ids.length === 0) return []
  return deps.core.db.select().from(jobs).where(inArray(jobs.id, ids))
}

async function complete(
  core: Core,
  job: JobRow,
  status: 'done' | 'failed' | 'cancelled',
  extra: { skippedReason?: string; lastErrorCode?: string } = {},
) {
  await core.db
    .update(jobs)
    .set({ status, finishedAt: new Date(), leaseOwner: null, leaseUntil: null, ...extra })
    .where(eq(jobs.id, job.id))
}

export async function runJob(deps: JobDeps, job: JobRow): Promise<void> {
  const { core } = deps
  try {
    switch (job.kind) {
      case 'reminder': {
        const result = await fireReminder(core, job.payload as unknown as ReminderPayload, job.scheduledAt)
        await complete(core, job, result.outcome === 'sent' ? 'done' : 'cancelled', {
          skippedReason: result.reason,
        })
        return
      }
      case 'handoff_expiry': {
        const expired = await expireHandoffOffer(core, String(job.payload.offerId))
        await complete(core, job, expired ? 'done' : 'cancelled', {
          skippedReason: expired ? undefined : 'offer already resolved',
        })
        return
      }
      case 'voice_transcribe': {
        await transcribeVoiceDraft(
          core,
          String(job.payload.draftId),
          async (pcm) => (await transcribe(core.config, pcmToWav(pcm))).text,
        )
        await complete(core, job, 'done')
        return
      }
      case 'instruction_parse': {
        await parseInstruction(deps, String(job.payload.draftId))
        await complete(core, job, 'done')
        return
      }
      default:
        await complete(core, job, 'failed', { lastErrorCode: 'unknown_kind' })
    }
  } catch (error) {
    const code = error instanceof DomainError ? error.code : error instanceof Error ? error.name : 'error'
    deps.log('job failed', {
      jobId: job.id,
      kind: job.kind,
      code,
      message: error instanceof Error ? error.message : String(error),
    })
    if (job.attempts < 3) {
      await core.db
        .update(jobs)
        .set({
          status: 'scheduled',
          scheduledAt: new Date(Date.now() + 5000 * job.attempts),
          lastErrorCode: code,
          leaseOwner: null,
          leaseUntil: null,
        })
        .where(eq(jobs.id, job.id))
    } else {
      await complete(core, job, 'failed', { lastErrorCode: code })
    }
  }
}

async function parseInstruction(deps: JobDeps, draftId: string) {
  const { core } = deps
  const ctx = await draftContext(core, draftId)
  if (ctx?.draft.status !== 'processing') return
  let status: 'ready' | 'needs_clarification' | 'failed' = 'failed'
  let fields = null
  let ambiguities: string[] = []
  let errorCode: string | null = null
  try {
    const extraction = await extractInstruction(core.config, {
      text: ctx.draft.inputText,
      timeZone: ctx.event.timezone,
      current: ctx.current,
    })
    const resolved = resolveExtraction(
      extraction,
      ctx.event.timezone,
      core.now().getTime(),
      Boolean(ctx.draft.taskId),
    )
    fields = resolved.fields
    ambiguities = resolved.ambiguities
    status = ambiguities.length > 0 ? 'needs_clarification' : 'ready'
  } catch (error) {
    errorCode = error instanceof DomainError ? error.code : 'PROVIDER_UNAVAILABLE'
  }
  const [current] = await core.db
    .select({ status: instructionDrafts.status })
    .from(instructionDrafts)
    .where(eq(instructionDrafts.id, draftId))
  if (current?.status !== 'processing') return
  await core.db
    .update(instructionDrafts)
    .set({ status, parsedFields: fields as Record<string, unknown> | null, ambiguities, errorCode })
    .where(eq(instructionDrafts.id, draftId))
  if (!ctx.draft.replyChatId || !deps.telegram) return
  const [binding] = await core.db
    .select()
    .from(telegramBindings)
    .where(eq(telegramBindings.chatId, ctx.draft.replyChatId))
  if (binding?.state !== 'active' || binding.generation !== ctx.draft.bindingGeneration) return
  const text =
    status === 'ready'
      ? `Draft from your message. Nothing is sent until you confirm:\n${draftPreview(fields!, ctx.event.timezone, core.now().getTime())}`
      : status === 'needs_clarification'
        ? `I need more detail before drafting this:\n${ambiguities.map((a) => `· ${a}`).join('\n')}\nSend it again with action=, location= and due= fields.`
        : 'I could not draft that right now. Send it with action=, location= and due= fields instead.'
  await deps.telegram
    .sendMessage({
      chat_id: ctx.draft.replyChatId,
      text,
      reply_parameters: ctx.draft.replyMessageId
        ? { message_id: Number(ctx.draft.replyMessageId), allow_sending_without_reply: true }
        : undefined,
      reply_markup:
        status === 'ready'
          ? {
              inline_keyboard: [
                [
                  { text: 'Confirm and send', callback_data: `dr:c:${draftId}` },
                  { text: 'Discard', callback_data: `dr:x:${draftId}` },
                ],
              ],
            }
          : undefined,
    })
    .catch((error: unknown) => deps.log('draft preview not sent', { draftId, error: String(error) }))
}
