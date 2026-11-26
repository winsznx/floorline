'use client'

import { type FormEvent, useEffect, useMemo, useState } from 'react'
import useSWR, { SWRConfig } from 'swr'
import { draftFrom, type InstructionDraft, InstructionFields, toInstruction } from '@/components/tasks'
import {
  Button,
  DeliveryText,
  eventTime,
  Field,
  Notice,
  RevisionCell,
  Select,
  StatusText,
} from '@/components/ui'
import { ApiError, api, fetcher, mutationId, setBearer } from '@/lib/api'
import type { EventSummary, Me, Member, TaskView } from '@/lib/types'

interface TelegramWebApp {
  initData: string
  ready: () => void
  expand: () => void
  colorScheme: 'light' | 'dark'
  BackButton: {
    show: () => void
    hide: () => void
    onClick: (cb: () => void) => void
    offClick: (cb: () => void) => void
  }
  HapticFeedback?: { notificationOccurred: (type: 'success' | 'error' | 'warning') => void }
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp }
  }
}

type View =
  | { kind: 'events' }
  | { kind: 'event'; eventId: string }
  | { kind: 'task'; eventId: string; taskId: string }
  | { kind: 'new'; eventId: string }

function useTelegramSession() {
  const [state, setState] = useState<{
    status: 'loading' | 'ready' | 'outside' | 'error'
    message?: string
    startParam?: string | null
  }>({ status: 'loading' })
  useEffect(() => {
    const webApp = window.Telegram?.WebApp
    if (!webApp?.initData) {
      setState({ status: 'outside' })
      return
    }
    webApp.ready()
    webApp.expand()
    api<{ token: string; startParam: string | null }>('/v1/auth/miniapp', {
      method: 'POST',
      body: { initData: webApp.initData },
    })
      .then((res) => {
        setBearer(res.token)
        setState({ status: 'ready', startParam: res.startParam })
      })
      .catch((err: unknown) =>
        setState({ status: 'error', message: err instanceof ApiError ? err.message : 'Sign-in failed' }),
      )
  }, [])
  return state
}

export function MiniApp() {
  const session = useTelegramSession()
  if (session.status === 'loading') return <Shell>Signing you in with Telegram...</Shell>
  if (session.status === 'outside') {
    return (
      <Shell>
        <p className="font-medium">Open this from Telegram</p>
        <p className="mt-2 text-sm text-muted">
          This page is the Floorline Mini App. Open it from the bot’s menu button, or use the web console in a
          browser.
        </p>
        <a href="/app" className="mt-4 inline-block font-medium text-forest underline">
          Go to the web console
        </a>
      </Shell>
    )
  }
  if (session.status === 'error') return <Shell>{session.message}</Shell>
  return (
    <SWRConfig value={{ fetcher, refreshInterval: 4000 }}>
      <Screens startParam={session.startParam ?? null} />
    </SWRConfig>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return <main className="mx-auto max-w-lg px-4 py-6">{children}</main>
}

function Screens({ startParam }: { startParam: string | null }) {
  const initial = useMemo<View>(() => {
    const match = /^e_([0-9a-f-]{36})$/.exec(startParam ?? '')
    return match ? { kind: 'event', eventId: match[1]! } : { kind: 'events' }
  }, [startParam])
  const [view, setView] = useState<View>(initial)

  useEffect(() => {
    const back = window.Telegram?.WebApp?.BackButton
    if (!back) return
    const onBack = () =>
      setView((v) =>
        v.kind === 'task' || v.kind === 'new' ? { kind: 'event', eventId: v.eventId } : { kind: 'events' },
      )
    if (view.kind === 'events') back.hide()
    else back.show()
    back.onClick(onBack)
    return () => back.offClick(onBack)
  }, [view])

  return (
    <Shell>
      {view.kind === 'events' ? <EventList open={(eventId) => setView({ kind: 'event', eventId })} /> : null}
      {view.kind === 'event' ? (
        <EventView
          eventId={view.eventId}
          openTask={(taskId) => setView({ kind: 'task', eventId: view.eventId, taskId })}
          create={() => setView({ kind: 'new', eventId: view.eventId })}
        />
      ) : null}
      {view.kind === 'task' ? <TaskView_ eventId={view.eventId} taskId={view.taskId} /> : null}
      {view.kind === 'new' ? (
        <NewTask
          eventId={view.eventId}
          done={(taskId) => setView({ kind: 'task', eventId: view.eventId, taskId })}
        />
      ) : null}
    </Shell>
  )
}

function EventList({ open }: { open: (id: string) => void }) {
  const { data: me } = useSWR<Me>('/v1/me')
  if (!me) return <p className="text-muted">Loading...</p>
  return (
    <div className="space-y-4">
      <h1 className="display text-2xl">Hi {me.user.label}</h1>
      {me.events.length === 0 ? (
        <p className="text-sm text-muted">
          You are not in any Floorline event. Ask your coordinator for an invitation link.
        </p>
      ) : (
        <ul className="divide-y divide-rule rounded-lg border border-rule bg-sheet">
          {me.events.map((e) => (
            <li key={e.id}>
              <button
                type="button"
                onClick={() => open(e.id)}
                className="flex w-full justify-between gap-2 px-4 py-3 text-left"
              >
                <span className="font-medium">{e.name}</span>
                <span className="text-sm text-muted">{e.role === 'staff' ? 'Staff' : 'Coordinator'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function EventView({
  eventId,
  openTask,
  create,
}: {
  eventId: string
  openTask: (id: string) => void
  create: () => void
}) {
  const { data: event } = useSWR<EventSummary>(`/v1/events/${eventId}`)
  const { data: tasks } = useSWR<TaskView[]>(
    `/v1/events/${eventId}/tasks?status=pending,reconfirm,accepted,in_progress,declined,unassigned&limit=50`,
  )
  if (!event || !tasks) return <p className="text-muted">Loading...</p>
  const waiting = tasks.filter((t) => t.status === 'pending' || t.status === 'reconfirm').length
  return (
    <div className="space-y-4">
      <div>
        <h1 className="display text-2xl">{event.name}</h1>
        <p className="text-sm text-muted">
          {waiting === 0
            ? 'Everyone has confirmed the current version.'
            : `${waiting} waiting for a response`}
        </p>
      </div>
      {event.viewer.isCoordinator && event.status === 'active' ? (
        <Button onClick={create} className="w-full">
          New assignment
        </Button>
      ) : null}
      <ul className="space-y-2">
        {tasks.map((t) => (
          <li key={t.id}>
            <button
              type="button"
              onClick={() => openTask(t.id)}
              className={`w-full rounded-lg border bg-sheet px-4 py-3 text-left ${t.status === 'reconfirm' ? 'rev-bar border-rule' : 'border-rule'}`}
            >
              <span className="flex justify-between text-sm">
                <span className="font-medium">{t.reference}</span>
                <RevisionCell
                  current={t.currentRevision}
                  accepted={t.acceptedRevision}
                  lastAccepted={t.lastAcceptedRevision}
                />
              </span>
              <span className="mt-1 block">{t.instruction.action}</span>
              <span className="mt-1 block text-sm">
                <StatusText status={t.status} acceptedRevision={t.acceptedRevision} />
                <span className="text-muted"> | {t.assignee?.label ?? 'Nobody'}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function TaskView_({ eventId, taskId }: { eventId: string; taskId: string }) {
  const { data: event } = useSWR<EventSummary>(`/v1/events/${eventId}`)
  const { data: members } = useSWR<Member[]>(`/v1/events/${eventId}/members`)
  const { data: task, mutate } = useSWR<TaskView>(`/v1/events/${eventId}/tasks/${taskId}`)
  const [mode, setMode] = useState<'view' | 'revise' | 'handoff'>('view')
  const [draft, setDraft] = useState<InstructionDraft | null>(null)
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ tone: 'success' | 'danger' | 'warning'; text: string } | null>(null)
  if (!task || !event) return <p className="text-muted">Loading...</p>
  const tz = event.timezone
  const allowed = new Set(task.allowedActions)
  const base = `/v1/events/${eventId}/tasks/${taskId}`

  const run = async (path: string, body: Record<string, unknown>, success: string) => {
    setBusy(true)
    setNotice(null)
    try {
      await api(path, { method: 'POST', body: { ...body, mutationId: mutationId() } })
      window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred('success')
      setNotice({ tone: 'success', text: success })
      setMode('view')
      await mutate()
    } catch (err) {
      window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred('error')
      if (err instanceof ApiError && err.code === 'STALE_REVISION') {
        setNotice({
          tone: 'warning',
          text: `It changed while you were looking. Now v${String(err.details.currentRevision)}.`,
        })
        await mutate()
      } else setNotice({ tone: 'danger', text: err instanceof ApiError ? err.message : 'That did not work' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        {task.reference} |{' '}
        <RevisionCell
          current={task.currentRevision}
          accepted={task.acceptedRevision}
          lastAccepted={task.lastAcceptedRevision}
        />
      </p>
      <h1 className="display text-2xl">{task.instruction.action}</h1>
      <p className="text-ink-soft">
        {[task.instruction.location, task.instruction.dueAt ? eventTime(task.instruction.dueAt, tz) : null]
          .filter(Boolean)
          .join(', ')}
      </p>
      <p className="text-sm">
        <StatusText status={task.status} acceptedRevision={task.acceptedRevision} /> |{' '}
        {task.assignee?.label ?? 'Nobody'} | <DeliveryText state={task.delivery.state} />
      </p>
      {notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null}
      {task.change ? (
        <ul className="rev-bar space-y-1 rounded-r-md px-4 py-2 text-sm">
          {task.change.fields.map((f) => (
            <li key={f.field} className="rev-mark ml-3">
              {f.field === 'dueAt' ? 'Time' : f.field}:{' '}
              {f.field === 'dueAt' ? eventTime(f.before, tz) : (f.before ?? 'none')} to{' '}
              {f.field === 'dueAt' ? eventTime(f.after, tz) : (f.after ?? 'none')}
            </li>
          ))}
        </ul>
      ) : null}

      {mode === 'view' ? (
        <div className="grid gap-2">
          {allowed.has('accept') ? (
            <Button
              busy={busy}
              onClick={() =>
                void run(
                  `${base}/actions`,
                  { action: 'accept', expectedRevision: task.currentRevision },
                  `Accepted v${task.currentRevision}`,
                )
              }
            >
              Accept v{task.currentRevision}
            </Button>
          ) : null}
          {allowed.has('complete') ? (
            <Button
              variant="secondary"
              busy={busy}
              onClick={() =>
                void run(
                  `${base}/actions`,
                  { action: 'complete', expectedRevision: task.currentRevision },
                  'Marked complete',
                )
              }
            >
              Mark complete
            </Button>
          ) : null}
          {allowed.has('decline') ? (
            <Button
              variant="secondary"
              busy={busy}
              onClick={() =>
                void run(
                  `${base}/actions`,
                  { action: 'decline', expectedRevision: task.currentRevision },
                  'Declined',
                )
              }
            >
              Decline
            </Button>
          ) : null}
          {allowed.has('revise') ? (
            <Button
              onClick={() => {
                setDraft(draftFrom(task.instruction, tz))
                setMode('revise')
              }}
            >
              Revise
            </Button>
          ) : null}
          {allowed.has('propose_handoff') && !task.offer ? (
            <Button variant="secondary" onClick={() => setMode('handoff')}>
              Hand off
            </Button>
          ) : null}
          {allowed.has('accept_handoff') && task.offer ? (
            <Button
              busy={busy}
              onClick={() =>
                void run(
                  `${base}/handoffs/${task.offer!.id}/actions`,
                  { decision: 'accept', expectedRevision: task.offer!.expectedRevision },
                  'You took over',
                )
              }
            >
              Accept transfer
            </Button>
          ) : null}
        </div>
      ) : null}

      {mode === 'revise' && draft ? (
        <form
          className="space-y-4"
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            const next = toInstruction(draft, tz)
            const patch: Record<string, unknown> = {}
            for (const f of ['action', 'location', 'dueAt', 'priority', 'note'] as const)
              if (next[f] !== task.instruction[f]) patch[f] = next[f]
            void run(
              `${base}/revisions`,
              { expectedRevision: task.currentRevision, patch },
              `Saved v${task.currentRevision + 1}`,
            )
          }}
        >
          <InstructionFields value={draft} onChange={setDraft} timeZone={tz} />
          <div className="grid grid-cols-2 gap-2">
            <Button type="submit" busy={busy}>
              Save v{task.currentRevision + 1}
            </Button>
            <Button variant="secondary" onClick={() => setMode('view')}>
              Keep v{task.currentRevision}
            </Button>
          </div>
        </form>
      ) : null}

      {mode === 'handoff' ? (
        <form
          className="space-y-3"
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            void run(
              `${base}/handoffs`,
              { expectedRevision: task.currentRevision, toUserId: to },
              'Handoff offered',
            )
          }}
        >
          <Field label="Offer it to">
            {(id) => (
              <Select id={id} value={to} onChange={(e) => setTo(e.target.value)} required>
                <option value="">Choose a member</option>
                {(members ?? [])
                  .filter((m) => m.userId !== task.assignee?.id)
                  .map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.label}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          <Button type="submit" busy={busy} disabled={!to} className="w-full">
            Offer handoff
          </Button>
        </form>
      ) : null}
    </div>
  )
}

function NewTask({ eventId, done }: { eventId: string; done: (taskId: string) => void }) {
  const { data: event } = useSWR<EventSummary>(`/v1/events/${eventId}`)
  const { data: members } = useSWR<Member[]>(`/v1/events/${eventId}/members`)
  const [assignee, setAssignee] = useState('')
  const [draft, setDraft] = useState<InstructionDraft | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!event || !members) return <p className="text-muted">Loading...</p>
  const value = draft ?? draftFrom(null, event.timezone)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const res = await api<{ task: TaskView }>(`/v1/events/${eventId}/tasks`, {
        method: 'POST',
        body: {
          assigneeUserId: assignee,
          instruction: toInstruction(value, event.timezone),
          mutationId: mutationId(),
        },
      })
      done(res.task.id)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send')
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      <h1 className="display text-2xl">New assignment</h1>
      <Field label="Assign to">
        {(id) => (
          <Select id={id} value={assignee} onChange={(e) => setAssignee(e.target.value)} required>
            <option value="">Choose a member</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.label} ({m.memberCode})
              </option>
            ))}
          </Select>
        )}
      </Field>
      <InstructionFields value={value} onChange={setDraft} timeZone={event.timezone} />
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Button type="submit" busy={busy} disabled={!assignee} className="w-full">
        Send to the group
      </Button>
    </form>
  )
}
