'use client'

import { use, useState } from 'react'
import useSWR from 'swr'
import { useEvent } from '@/components/event-context'
import { draftFrom, type InstructionDraft, InstructionFields, toInstruction } from '@/components/tasks'
import {
  Button,
  DeliveryText,
  Dialog,
  ErrorState,
  eventTime,
  Field,
  Loading,
  Notice,
  RevisionCell,
  Select,
  StatusText,
  stamp,
  TextArea,
} from '@/components/ui'
import { ApiError, api, mutationId } from '@/lib/api'
import type { FieldChange, TaskDetail, TaskView } from '@/lib/types'

const FIELD_LABEL: Record<FieldChange['field'], string> = {
  action: 'Action',
  location: 'Location',
  dueAt: 'Due',
  priority: 'Priority',
  note: 'Note',
  assignee: 'Assigned to',
}

type DialogKind =
  | null
  | 'revise'
  | 'cancel'
  | 'reissue'
  | 'handoff'
  | 'decline'
  | 'progress'
  | 'complete'
  | 'request_handoff'

export default function TaskPage({ params }: { params: Promise<{ eventId: string; taskId: string }> }) {
  const { taskId } = use(params)
  const { event, members, live } = useEvent()
  const key = `/v1/events/${event.id}/tasks/${taskId}`
  const { data: task, error, mutate } = useSWR<TaskDetail>(key, { refreshInterval: live ? 0 : 4000 })
  const [dialog, setDialog] = useState<DialogKind>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ tone: 'danger' | 'warning' | 'success'; text: string } | null>(null)
  const [draft, setDraft] = useState<InstructionDraft | null>(null)
  const [text, setText] = useState('')
  const [recipient, setRecipient] = useState('')

  if (error) return <ErrorState error={error} retry={() => void mutate()} />
  if (!task) return <Loading />

  const allowed = new Set(task.allowedActions)
  const tz = event.timezone
  const me = event.viewer

  /** Every write carries the revision that was on screen. A 409 means it changed underneath; we show the latest instead. */
  const run = async (path: string, body: Record<string, unknown>, success: string) => {
    setBusy(true)
    setNotice(null)
    try {
      const result = await api<{ task: TaskView | null; noChange: boolean; replayed: boolean }>(path, {
        method: 'POST',
        body: { ...body, mutationId: mutationId() },
      })
      setDialog(null)
      setNotice({
        tone: result.noChange ? 'warning' : 'success',
        text: result.noChange ? 'Nothing material changed, so no reconfirmation was requested.' : success,
      })
      await mutate()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'STALE_REVISION') {
        setDialog(null)
        setNotice({
          tone: 'warning',
          text: `This task changed while you were editing. It is now v${String(err.details.currentRevision)}. Review it and try again.`,
        })
        await mutate()
      } else {
        setNotice({
          tone: 'danger',
          text: err instanceof ApiError ? err.message : 'That did not work. Try again.',
        })
      }
    } finally {
      setBusy(false)
    }
  }

  const base = `/v1/events/${event.id}/tasks/${task.id}`
  const open = (kind: DialogKind) => {
    setText('')
    setRecipient('')
    if (kind === 'revise') setDraft(draftFrom(task.instruction, tz))
    setDialog(kind)
  }
  const changePreview = draft ? previewChanges(task, toInstruction(draft, tz), tz) : []

  return (
    <div className="grid gap-10 lg:grid-cols-[1fr_22rem]">
      <div className="space-y-8">
        <header className="space-y-2">
          <p className="text-sm text-muted">
            {task.reference} |{' '}
            <RevisionCell
              current={task.currentRevision}
              accepted={task.acceptedRevision}
              lastAccepted={task.lastAcceptedRevision}
            />
          </p>
          <h2 className="display text-[2rem]">{task.instruction.action}</h2>
          <p className="text-ink-soft">
            {[
              task.instruction.location,
              task.instruction.dueAt ? `by ${eventTime(task.instruction.dueAt, tz)}` : null,
            ]
              .filter(Boolean)
              .join(', ') || 'No place or time set'}
            {task.instruction.priority === 'high' ? '. High priority' : ''}
          </p>
          {task.instruction.note ? (
            <p className="text-sm text-ink-soft">Note: {task.instruction.note}</p>
          ) : null}
          <p>
            <StatusText status={task.status} acceptedRevision={task.acceptedRevision} />
            <span className="text-muted">
              {' '}
              | {task.assignee ? task.assignee.label : 'Nobody assigned'} |{' '}
            </span>
            <DeliveryText state={task.delivery.state} />
          </p>
        </header>

        {notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null}

        {task.change ? (
          <section className="rev-bar rounded-r-md px-4 py-3" aria-label="Changes awaiting confirmation">
            <p className="text-sm font-medium">
              {task.change.baseline === 'last_accepted'
                ? `Changed since ${task.assignee?.label ?? 'the assignee'} accepted v${task.change.fromRevision}`
                : `Changed from v${task.change.fromRevision} before anyone accepted`}
            </p>
            <ul className="mt-2 space-y-1 text-sm">
              {task.change.fields.map((f) => (
                <li key={f.field} className="rev-mark ml-4">
                  {FIELD_LABEL[f.field]}: {renderValue(f.field, f.before, tz)} to{' '}
                  {renderValue(f.field, f.after, tz)}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <div className="flex flex-wrap gap-2">
          {allowed.has('accept') ? (
            <Button
              busy={busy}
              onClick={() =>
                void run(
                  `${base}/actions`,
                  { action: 'accept', expectedRevision: task.currentRevision },
                  `Accepted v${task.currentRevision}.`,
                )
              }
            >
              Accept v{task.currentRevision}
            </Button>
          ) : null}
          {allowed.has('accept_handoff') && task.offer ? (
            <>
              <Button
                busy={busy}
                onClick={() =>
                  void run(
                    `${base}/handoffs/${task.offer!.id}/actions`,
                    { decision: 'accept', expectedRevision: task.offer!.expectedRevision },
                    'You took over this task.',
                  )
                }
              >
                Accept transfer
              </Button>
              <Button
                variant="secondary"
                busy={busy}
                onClick={() =>
                  void run(
                    `${base}/handoffs/${task.offer!.id}/actions`,
                    { decision: 'decline', expectedRevision: task.offer!.expectedRevision },
                    'Transfer declined.',
                  )
                }
              >
                Decline transfer
              </Button>
            </>
          ) : null}
          {allowed.has('progress') ? (
            <Button variant="secondary" onClick={() => open('progress')}>
              Send update
            </Button>
          ) : null}
          {allowed.has('complete') ? (
            <Button variant="secondary" onClick={() => open('complete')}>
              Mark complete
            </Button>
          ) : null}
          {allowed.has('decline') ? (
            <Button variant="secondary" onClick={() => open('decline')}>
              {task.status === 'accepted' || task.status === 'in_progress' ? 'Hand back' : 'Decline'}
            </Button>
          ) : null}
          {allowed.has('request_handoff') ? (
            <Button variant="quiet" onClick={() => open('request_handoff')}>
              Ask for handoff
            </Button>
          ) : null}
          {allowed.has('revise') ? <Button onClick={() => open('revise')}>Revise</Button> : null}
          {allowed.has('reissue') ? (
            <Button variant="secondary" onClick={() => open('reissue')}>
              Reissue
            </Button>
          ) : null}
          {allowed.has('propose_handoff') && !task.offer ? (
            <Button variant="secondary" onClick={() => open('handoff')}>
              Hand off
            </Button>
          ) : null}
          {allowed.has('propose_handoff') && task.offer ? (
            <Button
              variant="secondary"
              busy={busy}
              onClick={() =>
                void run(
                  `${base}/handoffs/${task.offer!.id}/actions`,
                  { decision: 'cancel', expectedRevision: task.offer!.expectedRevision },
                  'Handoff offer withdrawn.',
                )
              }
            >
              Withdraw handoff to {task.offer.toLabel}
            </Button>
          ) : null}
          {allowed.has('cancel') ? (
            <Button variant="quiet" onClick={() => open('cancel')}>
              Cancel task
            </Button>
          ) : null}
        </div>

        <section className="space-y-3">
          <h3 className="text-lg font-semibold">Versions</h3>
          <ol className="space-y-3">
            {[...task.revisions].reverse().map((r) => {
              const acks = task.acknowledgements.filter((a) => a.revision === r.revision)
              return (
                <li key={r.revision} className="rounded-lg border border-rule bg-sheet p-4">
                  <p className="flex flex-wrap justify-between gap-2 text-sm">
                    <span className="font-semibold">
                      v{r.revision}
                      {r.revision === task.currentRevision ? ' (current)' : ''}
                    </span>
                    <span className="text-muted">
                      {r.actor} via {r.source}, {stamp(r.createdAt, tz)}
                    </span>
                  </p>
                  <p className="mt-1">{r.instruction.action}</p>
                  <p className="text-sm text-ink-soft">
                    {[r.instruction.location, r.instruction.dueAt ? eventTime(r.instruction.dueAt, tz) : null]
                      .filter(Boolean)
                      .join(' | ')}
                    {r.assignee ? ` | ${r.assignee}` : ''}
                  </p>
                  {r.changedFields.length > 0 ? (
                    <ul className="mt-2 space-y-0.5 text-sm">
                      {r.changedFields.map((f) => (
                        <li key={f.field} className="rev-mark ml-4 text-warning">
                          {FIELD_LABEL[f.field as FieldChange['field']] ?? f.field}:{' '}
                          {renderValue(f.field, f.before, tz)} to {renderValue(f.field, f.after, tz)}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {acks.length > 0 ? (
                    <ul className="mt-2 space-y-0.5 text-sm">
                      {acks.map((a) => (
                        <li
                          key={`${a.action}-${a.createdAt}`}
                          className={a.action === 'accept' ? 'text-forest' : 'text-danger'}
                        >
                          {a.action === 'accept'
                            ? 'Accepted'
                            : a.action === 'relinquish'
                              ? 'Handed back'
                              : 'Declined'}{' '}
                          by {a.actor} via {a.source}, {stamp(a.createdAt, tz)}
                          {a.reason ? `: ${a.reason}` : ''}
                          {a.action === 'accept' && a.revision !== task.currentRevision
                            ? ' (applies to this version only)'
                            : ''}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              )
            })}
          </ol>
        </section>

        {task.updates.length > 0 ? (
          <section className="space-y-3">
            <h3 className="text-lg font-semibold">Updates from the floor</h3>
            <ul className="divide-y divide-rule rounded-lg border border-rule bg-sheet">
              {task.updates.map((u) => (
                <li key={u.createdAt} className="px-4 py-3 text-sm">
                  <p>
                    <span className="font-medium">
                      {u.kind === 'complete'
                        ? 'Completed (self-reported)'
                        : u.kind === 'handoff_request'
                          ? 'Asked for a handoff'
                          : 'Update'}
                    </span>
                    <span className="text-muted">
                      {' '}
                      on v{u.revision} by {u.actor} via {u.source}, {stamp(u.createdAt, tz)}
                    </span>
                  </p>
                  {u.note ? <p className="mt-1">{u.note}</p> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>

      <aside className="space-y-4">
        <h3 className="text-lg font-semibold">Telegram messages</h3>
        {me.canAdminister ? (
          task.deliveries.length === 0 ? (
            <p className="text-sm text-muted">
              No group messages for this task. Link a Telegram group to post them.
            </p>
          ) : (
            <ul className="space-y-2">
              {task.deliveries.map((d) => (
                <li key={d.id} className="rounded-md border border-rule bg-sheet p-3 text-sm">
                  <p className="flex justify-between gap-2">
                    <span className="font-medium">
                      {d.kind.replaceAll('_', ' ')}
                      {d.revision ? ` v${d.revision}` : ''}
                    </span>
                    <span
                      className={
                        d.status === 'sent'
                          ? 'text-muted'
                          : ['failed', 'unknown', 'blocked'].includes(d.status)
                            ? 'text-danger'
                            : 'text-muted'
                      }
                    >
                      {d.status.replace('_', ' ')}
                    </span>
                  </p>
                  <p className="text-xs text-muted">
                    {d.attempts} attempt{d.attempts === 1 ? '' : 's'}
                    {d.sentAt ? `, sent ${stamp(d.sentAt, tz)}` : ''}
                    {d.resolution ? `, ${d.resolution.replaceAll('_', ' ')} by a coordinator` : ''}
                  </p>
                  {d.uncertaintyReason ? <p className="mt-1 text-xs">{d.uncertaintyReason}</p> : null}
                  {['unknown', 'failed', 'blocked'].includes(d.status) &&
                  !d.resolution &&
                  me.isCoordinator ? (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        className="min-h-8 px-2 text-xs"
                        busy={busy}
                        onClick={() => void resolveDelivery(d.id, 'verified_delivered')}
                      >
                        I can see it in the group
                      </Button>
                      <Button
                        variant="quiet"
                        className="min-h-8 px-2 text-xs"
                        busy={busy}
                        onClick={() => void resolveDelivery(d.id, 'manual_resend_authorized')}
                      >
                        Send again (may duplicate)
                      </Button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )
        ) : (
          <p className="text-sm text-muted">
            Latest: <DeliveryText state={task.delivery.state} />
          </p>
        )}
        {task.offers.length > 0 ? (
          <div className="space-y-2">
            <h3 className="text-lg font-semibold">Handoffs</h3>
            <ul className="space-y-1 text-sm">
              {task.offers.map((o) => (
                <li key={o.id}>
                  To {o.to}: {o.status}
                  <span className="text-muted"> ({stamp(o.createdAt, tz)})</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </aside>

      <Dialog
        open={dialog === 'revise'}
        title={`Revise ${task.reference} v${task.currentRevision}`}
        onClose={() => setDialog(null)}
      >
        {draft ? (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault()
              const next = toInstruction(draft, tz)
              const patch: Record<string, unknown> = {}
              for (const f of ['action', 'location', 'dueAt', 'priority', 'note'] as const)
                if (next[f] !== task.instruction[f]) patch[f] = next[f]
              void run(
                `${base}/revisions`,
                { expectedRevision: task.currentRevision, patch, reason: text || null },
                `Saved as v${task.currentRevision + 1}. ${task.assignee?.label ?? 'The assignee'} must confirm it.`,
              )
            }}
          >
            <InstructionFields value={draft} onChange={setDraft} timeZone={tz} />
            <Field label="Reason (shown in history)">
              {(id) => (
                <TextArea
                  id={id}
                  rows={2}
                  maxLength={160}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              )}
            </Field>
            {changePreview.length > 0 ? (
              <Notice tone="warning">
                {changePreview.join('; ')}.{' '}
                {task.acceptedRevision
                  ? `The current acceptance of v${task.acceptedRevision} will no longer count; they must confirm v${task.currentRevision + 1}.`
                  : `They will see v${task.currentRevision + 1}.`}
              </Notice>
            ) : (
              <p className="text-sm text-muted">No material change yet.</p>
            )}
            <div className="flex gap-2">
              <Button type="submit" busy={busy} disabled={changePreview.length === 0}>
                Save v{task.currentRevision + 1}
              </Button>
              <Button variant="secondary" onClick={() => setDialog(null)}>
                Keep v{task.currentRevision}
              </Button>
            </div>
          </form>
        ) : null}
      </Dialog>

      <Dialog open={dialog === 'cancel'} title={`Cancel ${task.reference}?`} onClose={() => setDialog(null)}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            void run(
              `${base}/cancel`,
              { expectedRevision: task.currentRevision, reason: text },
              'Task cancelled.',
            )
          }}
        >
          <Field label="Reason" hint="Posted to the group with the cancellation.">
            {(id, d) => (
              <TextArea
                id={id}
                aria-describedby={d}
                rows={2}
                required
                maxLength={160}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            )}
          </Field>
          <div className="flex gap-2">
            <Button type="submit" variant="danger" busy={busy}>
              Cancel task
            </Button>
            <Button variant="secondary" onClick={() => setDialog(null)}>
              Keep it
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={dialog === 'reissue' || dialog === 'handoff'}
        title={dialog === 'handoff' ? `Hand off ${task.reference}` : `Reissue ${task.reference}`}
        onClose={() => setDialog(null)}
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (dialog === 'handoff')
              void run(
                `${base}/handoffs`,
                { expectedRevision: task.currentRevision, toUserId: recipient },
                'Handoff offered. Ownership changes only when they accept.',
              )
            else
              void run(
                `${base}/reissue`,
                { expectedRevision: task.currentRevision, assigneeUserId: recipient || null },
                `Reissued as v${task.currentRevision + 1}.`,
              )
          }}
        >
          <Field
            label={dialog === 'handoff' ? 'Offer it to' : 'Send it to'}
            hint={
              dialog === 'handoff'
                ? `${task.assignee?.label ?? 'The current owner'} keeps it until the new person accepts. Offers expire after ${event.settings.handoffExpiryMinutes} minutes.`
                : 'Creates a new version that must be accepted.'
            }
          >
            {(id, d) => (
              <Select
                id={id}
                aria-describedby={d}
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                required={dialog === 'handoff'}
              >
                <option value="">
                  {dialog === 'handoff'
                    ? 'Choose a member'
                    : `Same person (${task.assignee?.label ?? 'nobody'})`}
                </option>
                {members
                  .filter(
                    (m) =>
                      m.userId !== task.assignee?.id && (m.status === undefined || m.status === 'active'),
                  )
                  .map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.label} ({m.memberCode})
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          <div className="flex gap-2">
            <Button type="submit" busy={busy}>
              {dialog === 'handoff' ? 'Offer handoff' : 'Reissue'}
            </Button>
            <Button variant="secondary" onClick={() => setDialog(null)}>
              Close
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={
          dialog === 'decline' ||
          dialog === 'progress' ||
          dialog === 'complete' ||
          dialog === 'request_handoff'
        }
        title={
          dialog === 'complete'
            ? `Complete v${task.currentRevision}?`
            : dialog === 'progress'
              ? 'Send an update'
              : dialog === 'request_handoff'
                ? 'Ask for a handoff'
                : `Decline v${task.currentRevision}?`
        }
        onClose={() => setDialog(null)}
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            const action = dialog === 'request_handoff' ? 'request_handoff' : dialog
            const label = {
              decline: 'Declined.',
              progress: 'Update sent.',
              complete: `Completed v${task.currentRevision} (self-reported).`,
              request_handoff: 'Handoff requested.',
            }[dialog as 'decline']
            void run(
              `${base}/actions`,
              { action, expectedRevision: task.currentRevision, note: text || null },
              label,
            )
          }}
        >
          <Field
            label={
              dialog === 'progress'
                ? 'Update'
                : dialog === 'complete'
                  ? 'Note (optional)'
                  : 'Reason (optional)'
            }
          >
            {(id) => (
              <TextArea
                id={id}
                rows={3}
                required={dialog === 'progress'}
                maxLength={240}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            )}
          </Field>
          <div className="flex gap-2">
            <Button type="submit" busy={busy}>
              {dialog === 'complete'
                ? 'Mark complete'
                : dialog === 'progress'
                  ? 'Send update'
                  : dialog === 'request_handoff'
                    ? 'Send request'
                    : 'Decline'}
            </Button>
            <Button variant="secondary" onClick={() => setDialog(null)}>
              Close
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  )

  async function resolveDelivery(id: string, resolution: 'verified_delivered' | 'manual_resend_authorized') {
    if (
      resolution === 'manual_resend_authorized' &&
      !window.confirm('If the first message did arrive, the group will see it twice. Send again?')
    )
      return
    setBusy(true)
    try {
      await api(`/v1/events/${event.id}/deliveries/${id}/resolve`, {
        method: 'POST',
        body: { resolution, confirm: true },
      })
      await mutate()
    } catch (err) {
      setNotice({
        tone: 'danger',
        text: err instanceof ApiError ? err.message : 'Could not resolve the delivery',
      })
    } finally {
      setBusy(false)
    }
  }
}

function renderValue(field: string, value: string | null, tz: string): string {
  if (value === null) return 'none'
  if (field === 'dueAt') return eventTime(value, tz)
  return value
}

function previewChanges(task: TaskDetail, next: ReturnType<typeof toInstruction>, tz: string): string[] {
  const out: string[] = []
  const norm = (v: string | null) => (v ?? '').replace(/\s+/g, ' ').trim()
  for (const f of ['action', 'location', 'dueAt', 'priority', 'note'] as const) {
    const before = task.instruction[f]
    const after = next[f]
    const same =
      f === 'dueAt'
        ? (before ? Date.parse(before) : 0) === (after ? Date.parse(after) : 0)
        : norm(before) === norm(after)
    if (!same) out.push(`${FIELD_LABEL[f]} ${renderValue(f, before, tz)} to ${renderValue(f, after, tz)}`)
  }
  return out
}
