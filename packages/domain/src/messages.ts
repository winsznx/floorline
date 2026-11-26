import type { FieldChange, Instruction, TaskStatus } from './model'
import { formatDueLabel } from './time'

export interface MessageTask {
  reference: string
  revision: number
  instruction: Instruction
  assigneeLabel: string | null
  timeZone: string
}

export const STATUS_LABEL: Record<TaskStatus, string> = {
  unassigned: 'Unassigned',
  pending: 'Awaiting acceptance',
  accepted: 'Accepted',
  in_progress: 'In progress',
  reconfirm: 'Needs reconfirmation',
  declined: 'Declined',
  completed: 'Completed (self-reported)',
  cancelled: 'Cancelled',
}

const FIELD_LABEL: Record<FieldChange['field'], string> = {
  action: 'Action',
  location: 'Location',
  dueAt: 'Due',
  priority: 'Priority',
  note: 'Note',
  assignee: 'Assignee',
}

function head(task: MessageTask): string {
  return `${task.reference} · v${task.revision}`
}

function whereWhen(instruction: Instruction, timeZone: string, nowMs: number): string | null {
  const parts: string[] = []
  if (instruction.location) parts.push(instruction.location)
  if (instruction.dueAt) parts.push(formatDueLabel(instruction.dueAt, timeZone, nowMs))
  return parts.length > 0 ? parts.join(' · ') : null
}

export function formatAssignment(task: MessageTask, nowMs: number): string {
  const lines = [head(task), task.instruction.action]
  const ww = whereWhen(task.instruction, task.timeZone, nowMs)
  if (ww) lines.push(ww)
  if (task.instruction.priority === 'high') lines.push('Priority: high')
  if (task.instruction.note) lines.push(`Note: ${task.instruction.note}`)
  lines.push(`Assigned to: ${task.assigneeLabel ?? 'Unassigned'}`)
  lines.push(STATUS_LABEL.pending)
  return lines.join('\n')
}

export function describeChangeValue(
  change: FieldChange,
  timeZone: string,
  nowMs: number,
  labelFor: (userId: string) => string,
): { before: string; after: string } {
  const render = (value: string | null): string => {
    if (value === null) return 'none'
    if (change.field === 'dueAt') return formatDueLabel(value, timeZone, nowMs)
    if (change.field === 'assignee') return labelFor(value)
    return value
  }
  return { before: render(change.before), after: render(change.after) }
}

export function formatRevision(
  task: MessageTask,
  changes: FieldChange[],
  previousAcceptedRevision: number | null,
  nowMs: number,
  labelFor: (userId: string) => string,
): string {
  const lines = [`${head(task)}: instruction changed`]
  for (const change of changes) {
    const { before, after } = describeChangeValue(change, task.timeZone, nowMs, labelFor)
    lines.push(`${FIELD_LABEL[change.field]}: ${before} → ${after}`)
  }
  lines.push(task.instruction.action)
  if (previousAcceptedRevision !== null) {
    lines.push(`Previous acceptance applies to v${previousAcceptedRevision} only.`)
  }
  lines.push(`Awaiting confirmation from ${task.assigneeLabel ?? 'the assignee'}.`)
  return lines.join('\n')
}

export function formatAcceptance(task: MessageTask, actorLabel: string, nowMs: number): string {
  const ww = whereWhen(task.instruction, task.timeZone, nowMs)
  return [`${head(task)} accepted by ${actorLabel} via Floorline.`, task.instruction.action, ww]
    .filter(Boolean)
    .join('\n')
}

export function formatDecline(
  task: MessageTask,
  actorLabel: string,
  reason: string | null,
  relinquished: boolean,
): string {
  const verb = relinquished ? 'handed back' : 'declined'
  const lines = [`${head(task)} ${verb} by ${actorLabel} via Floorline.`]
  if (reason) lines.push(`Reason: ${reason}`)
  lines.push('Needs a coordinator: reissue or hand it off.')
  return lines.join('\n')
}

export function formatProgress(task: MessageTask, actorLabel: string, note: string): string {
  return `${head(task)} update from ${actorLabel} via Floorline:\n${note}`
}

export function formatCompletion(task: MessageTask, actorLabel: string, note: string | null): string {
  const lines = [`${head(task)} completed by ${actorLabel} (self-reported) via Floorline.`]
  if (note) lines.push(note)
  return lines.join('\n')
}

export function formatCancellation(task: MessageTask, actorLabel: string, reason: string): string {
  return `${head(task)} cancelled by ${actorLabel}.\nReason: ${reason}`
}

export function formatHandoffOffer(
  task: MessageTask,
  fromLabel: string,
  toLabel: string,
  expiresInMinutes: number,
): string {
  return [
    `${head(task)} handoff offered to ${toLabel} (from ${fromLabel}).`,
    task.instruction.action,
    `${fromLabel} stays responsible until ${toLabel} accepts. Offer expires in ${expiresInMinutes} min.`,
  ].join('\n')
}

export function formatHandoffAccepted(task: MessageTask, fromLabel: string, toLabel: string): string {
  return `${head(task)} now belongs to ${toLabel}, accepted via Floorline. ${fromLabel} is released.`
}

export function formatHandoffClosed(
  task: MessageTask,
  toLabel: string,
  outcome: 'declined' | 'expired' | 'cancelled',
): string {
  return `${head(task)} handoff to ${toLabel} ${outcome}. Ownership did not change.`
}

export function formatHandoffRequest(task: MessageTask, actorLabel: string, reason: string | null): string {
  const lines = [`${head(task)}: ${actorLabel} asked to hand this off.`]
  if (reason) lines.push(`Reason: ${reason}`)
  lines.push(`Coordinator: /handoff ${task.reference} v${task.revision}; to=@handle`)
  return lines.join('\n')
}

export function formatReminder(task: MessageTask, waitingMinutes: number, status: TaskStatus): string {
  const what = status === 'reconfirm' ? 'reconfirmation' : 'acceptance'
  return `${head(task)} still awaiting ${what} from ${task.assigneeLabel ?? 'the assignee'} (${waitingMinutes} min).`
}

export function formatStatus(
  task: MessageTask,
  status: TaskStatus,
  acceptedRevision: number | null,
  nowMs: number,
): string {
  const lines = [head(task), task.instruction.action]
  const ww = whereWhen(task.instruction, task.timeZone, nowMs)
  if (ww) lines.push(ww)
  lines.push(`Assigned to: ${task.assigneeLabel ?? 'Unassigned'}`)
  const accepted = acceptedRevision === null ? '' : ` (accepted v${acceptedRevision})`
  lines.push(`Status: ${STATUS_LABEL[status]}${accepted}`)
  return lines.join('\n')
}
