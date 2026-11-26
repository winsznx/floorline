import { schema } from '@floorline/db'
import { formatReminder, formatTaskReference } from '@floorline/domain'
import { and, eq } from 'drizzle-orm'
import type { Core } from './context'
import { minutesFrom } from './context'
import { activeBinding, appendDomainEvent, enqueueTelegram, scheduleJob } from './journal'
import { loadRevision, revisionToInstruction } from './tasks'

const { tasks, events, eventMembers } = schema

export interface ReminderPayload {
  taskId: string
  eventId: string
  revision: number
  attempt: number
}

export type ReminderOutcome = 'sent' | 'skipped'

/**
 * Re-checks everything at fire time: the event is active, the task still awaits a response to the same revision
 * for the same person, and the job is not so late that it would read as spam after downtime.
 */
export async function fireReminder(
  core: Core,
  payload: ReminderPayload,
  scheduledAt: Date,
): Promise<{ outcome: ReminderOutcome; reason: string }> {
  return core.db.transaction(async (tx) => {
    const [event] = await tx.select().from(events).where(eq(events.id, payload.eventId)).for('update')
    if (event?.status !== 'active') return { outcome: 'skipped', reason: 'event not active' }
    if (!event.remindersEnabled) return { outcome: 'skipped', reason: 'reminders disabled' }
    const [task] = await tx
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, payload.taskId), eq(tasks.eventId, event.id)))
      .for('update')
    if (!task) return { outcome: 'skipped', reason: 'task missing' }
    if (task.currentRevision !== payload.revision)
      return { outcome: 'skipped', reason: 'superseded revision' }
    if (task.status !== 'pending' && task.status !== 'reconfirm')
      return { outcome: 'skipped', reason: `task ${task.status}` }
    const now = core.now()
    const lateMs = now.getTime() - scheduledAt.getTime()
    if (lateMs > event.reminderRepeatMinutes * 2 * 60_000)
      return { outcome: 'skipped', reason: 'too late after downtime' }
    const binding = await activeBinding(tx, event.id)
    const revision = await loadRevision(tx, task.id, task.currentRevision)
    const [member] = task.assigneeUserId
      ? await tx
          .select({ label: eventMembers.displayLabel })
          .from(eventMembers)
          .where(and(eq(eventMembers.eventId, event.id), eq(eventMembers.userId, task.assigneeUserId)))
      : []
    const waitingMinutes = Math.max(1, Math.round((now.getTime() - task.statusChangedAt.getTime()) / 60_000))
    const journal = await appendDomainEvent(tx, {
      eventId: event.id,
      type: 'task.reminder',
      taskId: task.id,
      revision: task.currentRevision,
      source: 'system',
      audience: task.assigneeUserId ? [task.assigneeUserId] : null,
      payload: { attempt: payload.attempt },
    })
    if (binding) {
      await enqueueTelegram(tx, {
        eventId: event.id,
        taskId: task.id,
        revision: task.currentRevision,
        domainEventId: journal.id,
        effectKey: `tg:reminder:${task.id}:${task.currentRevision}:${payload.attempt}`,
        kind: 'reminder',
        bindingId: binding.id,
        bindingGeneration: binding.generation,
        payload: {
          chatId: binding.chatId,
          text: formatReminder(
            {
              reference: formatTaskReference(task.taskNumber),
              revision: task.currentRevision,
              instruction: revisionToInstruction(revision),
              assigneeLabel: member?.label ?? null,
              timeZone: event.timezone,
            },
            waitingMinutes,
            task.status,
          ),
          replyToMessageId: task.sourceMessageId,
          replyToEffectKey: task.sourceMessageId ? null : `tg:assignment:${task.id}:1:create`,
        },
      })
    }
    if (payload.attempt < event.reminderMax) {
      await scheduleJob(tx, {
        kind: 'reminder',
        idempotencyKey: `reminder:${task.id}:${task.currentRevision}:${payload.attempt + 1}`,
        scheduledAt: minutesFrom(now, event.reminderRepeatMinutes),
        payload: { ...payload, attempt: payload.attempt + 1 },
      })
    }
    return { outcome: 'sent', reason: `attempt ${payload.attempt}` }
  })
}
