'use client'

import Link from 'next/link'
import { type FormEvent, useMemo, useState } from 'react'
import { ApiError, api, mutationId } from '@/lib/api'
import type { Instruction, Member, TaskView } from '@/lib/types'
import {
  Button,
  DeliveryText,
  eventTime,
  Field,
  Input,
  Notice,
  RevisionCell,
  Select,
  StatusText,
  TextArea,
} from './ui'

export function TaskTable({
  tasks,
  eventId,
  timeZone,
}: {
  tasks: TaskView[]
  eventId: string
  timeZone: string
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-rule bg-sheet">
      <table className="w-full min-w-[46rem] border-collapse text-sm">
        <thead>
          <tr className="border-b border-rule text-left text-muted">
            <th scope="col" className="px-3 py-2 font-medium">
              Task
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Assigned to
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Version
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Status
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Telegram
            </th>
          </tr>
        </thead>
        <tbody>
          {tasks.map((task) => (
            <tr key={task.id} className="border-b border-rule last:border-0 align-top hover:bg-paper">
              <td className="px-3 py-3">
                <Link
                  href={`/app/events/${eventId}/tasks/${task.id}`}
                  className="font-medium underline-offset-2 hover:underline"
                >
                  {task.reference}
                </Link>
                <p className="mt-0.5 text-ink-soft">{task.instruction.action}</p>
                <p className="text-xs text-muted">
                  {[
                    task.instruction.location,
                    task.instruction.dueAt ? eventTime(task.instruction.dueAt, timeZone) : null,
                  ]
                    .filter(Boolean)
                    .join(' | ') || 'No place or time'}
                  {task.instruction.priority === 'high' ? ' | High priority' : ''}
                  {task.attention.overdue ? ' | Past due' : ''}
                </p>
              </td>
              <td className="px-3 py-3">
                {task.assignee?.label ?? <span className="text-danger">Nobody</span>}
              </td>
              <td className="px-3 py-3">
                <RevisionCell
                  current={task.currentRevision}
                  accepted={task.acceptedRevision}
                  lastAccepted={task.lastAcceptedRevision}
                />
              </td>
              <td className="px-3 py-3">
                <StatusText status={task.status} acceptedRevision={task.acceptedRevision} />
                {task.offer ? (
                  <p className="text-xs text-muted">Handoff offered to {task.offer.toLabel}</p>
                ) : null}
              </td>
              <td className="px-3 py-3">
                <DeliveryText state={task.delivery.state} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** datetime-local value in the event zone, converted to an ISO instant with the zone's offset. */
export function localInputToIso(value: string, timeZone: string): string | null {
  if (!value) return null
  const [date, time] = value.split('T')
  const [y, m, d] = date!.split('-').map(Number)
  const [hh, mm] = time!.split(':').map(Number)
  const guess = Date.UTC(y!, m! - 1, d!, hh!, mm!)
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(guess))
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value)
  const asLocal = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'))
  return new Date(guess - (asLocal - guess)).toISOString()
}

export function isoToLocalInput(iso: string | null, timeZone: string): string {
  if (!iso) return ''
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(iso))
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00'
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`
}

export interface InstructionDraft {
  action: string
  location: string
  due: string
  priority: 'normal' | 'high'
  note: string
}

export function draftFrom(instruction: Instruction | null, timeZone: string): InstructionDraft {
  return {
    action: instruction?.action ?? '',
    location: instruction?.location ?? '',
    due: isoToLocalInput(instruction?.dueAt ?? null, timeZone),
    priority: instruction?.priority ?? 'normal',
    note: instruction?.note ?? '',
  }
}

export function InstructionFields({
  value,
  onChange,
  timeZone,
  errorField,
}: {
  value: InstructionDraft
  onChange: (v: InstructionDraft) => void
  timeZone: string
  errorField?: string | null
}) {
  const set = (patch: Partial<InstructionDraft>) => onChange({ ...value, ...patch })
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <Field
          label="What to do"
          hint="Short and specific. Shown first on the glasses."
          error={errorField === 'action' ? 'Check this field' : null}
        >
          {(id, d) => (
            <Input
              id={id}
              aria-describedby={d}
              value={value.action}
              onChange={(e) => set({ action: e.target.value })}
              required
              maxLength={120}
              placeholder="Escort next speaker"
            />
          )}
        </Field>
      </div>
      <Field label="Where" error={errorField === 'location' ? 'Check this field' : null}>
        {(id, d) => (
          <Input
            id={id}
            aria-describedby={d}
            value={value.location}
            onChange={(e) => set({ location: e.target.value })}
            maxLength={80}
            placeholder="Room A"
          />
        )}
      </Field>
      <Field label={`By when (${timeZone})`} error={errorField === 'dueAt' ? 'Check this field' : null}>
        {(id, d) => (
          <Input
            id={id}
            aria-describedby={d}
            type="datetime-local"
            value={value.due}
            onChange={(e) => set({ due: e.target.value })}
          />
        )}
      </Field>
      <Field label="Priority">
        {(id) => (
          <Select
            id={id}
            value={value.priority}
            onChange={(e) => set({ priority: e.target.value as 'normal' | 'high' })}
          >
            <option value="normal">Normal</option>
            <option value="high">High</option>
          </Select>
        )}
      </Field>
      <div className="sm:col-span-2">
        <Field
          label="Note for the assignee"
          hint="Optional. Up to 240 characters."
          error={errorField === 'note' ? 'Check this field' : null}
        >
          {(id, d) => (
            <TextArea
              id={id}
              aria-describedby={d}
              rows={2}
              value={value.note}
              onChange={(e) => set({ note: e.target.value })}
              maxLength={240}
            />
          )}
        </Field>
      </div>
    </div>
  )
}

export function toInstruction(draft: InstructionDraft, timeZone: string): Instruction {
  return {
    action: draft.action,
    location: draft.location.trim() || null,
    dueAt: localInputToIso(draft.due, timeZone),
    priority: draft.priority,
    note: draft.note.trim() || null,
  }
}

export function CreateTaskForm({
  eventId,
  timeZone,
  members,
  onCreated,
}: {
  eventId: string
  timeZone: string
  members: Member[]
  onCreated: (task: TaskView) => void
}) {
  const assignable = useMemo(
    () => members.filter((m) => m.status === undefined || m.status === 'active'),
    [members],
  )
  const [assignee, setAssignee] = useState('')
  const [draft, setDraft] = useState<InstructionDraft>(() => draftFrom(null, timeZone))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [key, setKey] = useState(mutationId)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const result = await api<{ task: TaskView }>(`/v1/events/${eventId}/tasks`, {
        method: 'POST',
        body: { assigneeUserId: assignee, instruction: toInstruction(draft, timeZone), mutationId: key },
      })
      setDraft(draftFrom(null, timeZone))
      setKey(mutationId())
      onCreated(result.task)
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, 'ERROR', 'Could not send the assignment'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="Assign to">
        {(id) => (
          <Select id={id} value={assignee} onChange={(e) => setAssignee(e.target.value)} required>
            <option value="" disabled>
              Choose a member
            </option>
            {assignable.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.label} ({m.memberCode})
              </option>
            ))}
          </Select>
        )}
      </Field>
      <InstructionFields
        value={draft}
        onChange={setDraft}
        timeZone={timeZone}
        errorField={(error?.details.field as string) ?? null}
      />
      {error ? <Notice tone="danger">{error.message}</Notice> : null}
      <Button type="submit" busy={busy} disabled={!assignee}>
        Send assignment
      </Button>
      <p className="text-xs text-muted">
        Sent from the console. If a Telegram group is linked, the assignment is posted there too.
      </p>
    </form>
  )
}
