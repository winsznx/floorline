'use client'

import { bootScreen, emptyScreen, type QueueResponse, type TaskView, taskScreen } from '@floorline/g2-ui'
import { type FormEvent, useCallback, useEffect, useState } from 'react'
import useSWR from 'swr'
import { LensPreview } from '@/components/lens-preview'
import { ChatMessage } from '@/components/site'
import { Button, Field, Input, Notice } from '@/components/ui'

type PersonaKey = 'coordinator' | 'wearer' | 'runner'

interface DemoSession {
  eventId: string
  expiresAt: string
  personas: Record<PersonaKey, { userId: string; label: string; token: string }>
}

interface FeedItem {
  id: string
  kind: string
  status: string
  text: string
  buttons: string[]
  createdAt: string
}

interface LogLine {
  at: string
  who: string
  what: string
  outcome: string
  ok: boolean
}

const STORAGE_KEY = 'floorline.demo'

function readStored(): DemoSession | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as DemoSession
    return Date.parse(parsed.expiresAt) > Date.now() ? parsed : null
  } catch {
    return null
  }
}

function store(session: DemoSession | null) {
  try {
    if (session) window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session))
    else window.sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    // Storage can be unavailable in private windows; the demo still works for this page view.
  }
}

async function call<T>(
  token: string,
  path: string,
  method = 'GET',
  body?: unknown,
): Promise<{ ok: boolean; status: number; data: T | null; error: { code: string; message: string } | null }> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = (await res.json().catch(() => null)) as {
    data?: T
    error?: { code: string; message: string }
  } | null
  return { ok: res.ok, status: res.status, data: json?.data ?? null, error: json?.error ?? null }
}

const mid = () => `demo_${crypto.randomUUID().replaceAll('-', '')}`

function dueIn(minutes: number): string {
  const d = new Date(Date.now() + minutes * 60_000)
  d.setSeconds(0, 0)
  d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5)
  return d.toISOString()
}

export function Demo() {
  const [session, setSession] = useState<DemoSession | null>(null)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [log, setLog] = useState<LogLine[]>([])
  const [busy, setBusy] = useState(false)
  const [page, setPage] = useState(0)
  const [pairCode, setPairCode] = useState('')

  useEffect(() => {
    setSession(readStored())
  }, [])

  const start = async () => {
    setStarting(true)
    setError(null)
    try {
      const res = await fetch('/api/v1/demo/sessions', { method: 'POST' })
      const json = (await res.json()) as { data?: DemoSession; error?: { message: string } }
      if (!res.ok || !json.data) throw new Error(json.error?.message ?? 'Could not start the demo')
      store(json.data)
      setSession(json.data)
      setLog([])
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start the demo')
    } finally {
      setStarting(false)
    }
  }

  const reset = () => {
    store(null)
    setSession(null)
    setLog([])
  }

  const s = session
  const feed = useSWR<FeedItem[]>(
    s ? ['feed', s.eventId] : null,
    async () =>
      (await call<FeedItem[]>(s!.personas.coordinator.token, `/v1/demo/events/${s!.eventId}/feed`)).data ??
      [],
    {
      refreshInterval: 1500,
    },
  )
  const queue = useSWR<QueueResponse | null>(
    s ? ['queue', s.eventId] : null,
    async () => (await call<QueueResponse>(s!.personas.wearer.token, `/v1/events/${s!.eventId}/queue`)).data,
    { refreshInterval: 1500 },
  )
  const tasks = useSWR<TaskView[]>(
    s ? ['tasks', s.eventId] : null,
    async () =>
      (await call<TaskView[]>(s!.personas.coordinator.token, `/v1/events/${s!.eventId}/tasks?limit=5`))
        .data ?? [],
    {
      refreshInterval: 1500,
    },
  )

  const latest = tasks.data?.[0] ?? null
  const focused = queue.data?.items[0] ?? null

  const act = useCallback(
    async (who: PersonaKey, what: string, path: string, method: string, body?: unknown) => {
      if (!s) return
      setBusy(true)
      const result = await call<{ appliedRevision?: number }>(s.personas[who].token, path, method, body)
      setLog((l) =>
        [
          {
            at: new Date().toLocaleTimeString(),
            who: s.personas[who].label,
            what,
            outcome: result.ok
              ? `${result.status} OK${result.data?.appliedRevision ? `, now v${result.data.appliedRevision}` : ''}`
              : `${result.status} ${result.error?.code}: ${result.error?.message}`,
            ok: result.ok,
          },
          ...l,
        ].slice(0, 12),
      )
      await Promise.all([feed.mutate(), queue.mutate(), tasks.mutate()])
      setPage(0)
      setBusy(false)
    },
    [s, feed, queue, tasks],
  )

  if (!s) {
    return (
      <div className="max-w-2xl space-y-5">
        <h1 className="display text-[2.6rem]">Try the loop</h1>
        <p className="leading-relaxed text-ink-soft">
          This creates a private, staged event that expires after two hours. Three made-up people work in it:
          Maya coordinates, Sam escorts speakers wearing G2, Lee runs the floor. Messages go to a staged group
          on this page, never to Telegram. Every action uses the same server rules as the real product.
        </p>
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <Button onClick={start} busy={starting}>
          Start a staged event
        </Button>
      </div>
    )
  }

  const people = s.personas
  const ctx = {
    userId: people.wearer.userId,
    timeZone: queue.data?.event.timezone ?? 'Asia/Dubai',
    nowMs: Date.now(),
    index: 0,
    count: queue.data?.items.length ?? 0,
    voiceAvailable: false,
  }
  const screen = !queue.data
    ? bootScreen('Connecting...')
    : focused
      ? taskScreen(focused, ctx, page, page + 1)
      : emptyScreen(queue.data.event.name, null)

  const tap = () => {
    const p = screen.primary
    if (!p || !focused) return
    if (p.kind === 'accept')
      void act(
        'wearer',
        `taps ${p.label} on glasses`,
        `/v1/events/${s.eventId}/tasks/${focused.id}/actions`,
        'POST',
        { action: 'accept', expectedRevision: p.revision, mutationId: mid() },
      )
    else if (p.kind === 'accept_handoff' && p.offerId)
      void act(
        'wearer',
        'accepts the transfer',
        `/v1/events/${s.eventId}/tasks/${focused.id}/handoffs/${p.offerId}/actions`,
        'POST',
        { decision: 'accept', expectedRevision: p.revision, mutationId: mid() },
      )
    else if (p.kind === 'report' || p.kind === 'complete_preview')
      void act(
        'wearer',
        'reports completion',
        `/v1/events/${s.eventId}/tasks/${focused.id}/actions`,
        'POST',
        {
          action: 'complete',
          expectedRevision: focused.currentRevision,
          note: 'Speaker is seated in the room.',
          mutationId: mid(),
        },
      )
  }

  const scenarios: { label: string; detail: string; run: () => void; enabled: boolean }[] = [
    {
      label: 'Assign the next speaker escort',
      detail: 'Maya sends /assign to Sam.',
      enabled: true,
      run: () =>
        void act('coordinator', 'assigns Sam', `/v1/events/${s.eventId}/tasks`, 'POST', {
          assigneeUserId: people.wearer.userId,
          instruction: {
            action: 'Escort next speaker',
            location: 'Room A',
            dueAt: dueIn(25),
            priority: 'normal',
            note: null,
          },
          mutationId: mid(),
        }),
    },
    {
      label: 'Move it to Room B',
      detail: 'A revision. Any earlier acceptance stops counting.',
      enabled: Boolean(latest && !['completed', 'cancelled'].includes(latest.status)),
      run: () =>
        latest &&
        void act(
          'coordinator',
          `revises ${latest.reference} to Room B`,
          `/v1/events/${s.eventId}/tasks/${latest.id}/revisions`,
          'POST',
          {
            expectedRevision: latest.currentRevision,
            patch: { location: latest.instruction.location === 'Room B' ? 'Room C' : 'Room B' },
            mutationId: mid(),
          },
        ),
    },
    {
      label: 'Replay a tap on the old version',
      detail: 'Sends Sam’s accept for the previous version, as a late tap would. Expect a refusal.',
      enabled: Boolean(latest && latest.currentRevision > 1 && latest.assignee?.id === people.wearer.userId),
      run: () =>
        latest &&
        void act(
          'wearer',
          `taps Accept v${latest.currentRevision - 1} (stale)`,
          `/v1/events/${s.eventId}/tasks/${latest.id}/actions`,
          'POST',
          {
            action: 'accept',
            expectedRevision: latest.currentRevision - 1,
            mutationId: mid(),
          },
        ),
    },
    {
      label: 'Offer it to Lee',
      detail: 'A handoff. Sam keeps it until Lee accepts.',
      enabled: Boolean(
        latest &&
          latest.assignee?.id === people.wearer.userId &&
          latest.allowedActions.includes('propose_handoff') &&
          !latest.offer,
      ),
      run: () =>
        latest &&
        void act(
          'coordinator',
          `offers ${latest.reference} to Lee`,
          `/v1/events/${s.eventId}/tasks/${latest.id}/handoffs`,
          'POST',
          {
            expectedRevision: latest.currentRevision,
            toUserId: people.runner.userId,
            mutationId: mid(),
          },
        ),
    },
    {
      label: 'Lee accepts the transfer',
      detail: 'Ownership moves in a new version, accepted by Lee.',
      enabled: Boolean(latest?.offer),
      run: () =>
        latest?.offer &&
        void act(
          'runner',
          'accepts the transfer',
          `/v1/events/${s.eventId}/tasks/${latest.id}/handoffs/${latest.offer.id}/actions`,
          'POST',
          {
            decision: 'accept',
            expectedRevision: latest.offer.expectedRevision,
            mutationId: mid(),
          },
        ),
    },
  ]

  const approvePair = async (e: FormEvent) => {
    e.preventDefault()
    await act('wearer', 'pairs simulator glasses', '/v1/pairing/approve', 'POST', {
      code: pairCode,
      eventId: s.eventId,
      label: 'Demo simulator',
    })
    setPairCode('')
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h1 className="display text-[2.2rem]">Staged event</h1>
          <p className="text-sm text-muted">
            Browser preview with made-up people. Nothing is sent to Telegram. Expires{' '}
            {new Date(s.expiresAt).toLocaleTimeString()}.
          </p>
        </div>
        <Button variant="secondary" onClick={reset}>
          Start over
        </Button>
      </div>

      <div className="grid gap-8 lg:grid-cols-[19rem_1fr_1.1fr]">
        <section className="space-y-3" aria-labelledby="coord-h">
          <h2 id="coord-h" className="font-semibold">
            Maya, coordinator
          </h2>
          <ol className="space-y-2">
            {scenarios.map((sc, i) => (
              <li key={sc.label}>
                <button
                  type="button"
                  disabled={!sc.enabled || busy}
                  onClick={sc.run}
                  className="w-full rounded-md border border-rule-strong bg-sheet px-3 py-2 text-left hover:bg-forest-wash disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className="block text-sm font-medium">
                    {i + 1}. {sc.label}
                  </span>
                  <span className="block text-xs text-muted">{sc.detail}</span>
                </button>
              </li>
            ))}
          </ol>
          <div className="space-y-1 pt-2" aria-live="polite">
            <h3 className="text-sm font-semibold">What the server said</h3>
            {log.length === 0 ? (
              <p className="text-xs text-muted">Run a step to see the response.</p>
            ) : (
              <ul className="space-y-1 text-xs">
                {log.map((l) => (
                  <li key={`${l.at}-${l.what}`} className={l.ok ? 'text-ink-soft' : 'text-danger'}>
                    <span className="text-muted">{l.at}</span> {l.who} {l.what}: {l.outcome}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section className="space-y-3" aria-labelledby="group-h">
          <h2 id="group-h" className="font-semibold">
            Staged group chat
          </h2>
          <div className="max-h-[34rem] space-y-2 overflow-y-auto rounded-lg border border-rule bg-paper p-3">
            {feed.data?.length ? (
              feed.data.map((m) => (
                <ChatMessage
                  key={m.id}
                  author="Floorline"
                  bot
                  text={m.text}
                  buttons={m.buttons}
                  time={new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                />
              ))
            ) : (
              <p className="p-4 text-sm text-muted">The group is quiet. Start with step 1.</p>
            )}
          </div>
        </section>

        <section className="space-y-3" aria-labelledby="g2-h">
          <h2 id="g2-h" className="font-semibold">
            Sam’s glasses
          </h2>
          <LensPreview screen={screen} onTap={tap} disabled={busy} />
          <div className="flex flex-wrap gap-2">
            {screen.page && screen.page.count > 1 ? (
              <Button variant="secondary" onClick={() => setPage((p) => (p + 1) % screen.page!.count)}>
                Swipe
              </Button>
            ) : null}
            {focused?.allowedActions.includes('decline') ? (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  void act(
                    'wearer',
                    'declines',
                    `/v1/events/${s.eventId}/tasks/${focused.id}/actions`,
                    'POST',
                    {
                      action: 'decline',
                      expectedRevision: focused.currentRevision,
                      note: 'Already with another guest',
                      mutationId: mid(),
                    },
                  )
                }
              >
                Decline from menu
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted">
            Browser preview of the same screens the glasses build. It is not the Even Hub simulator. Click the
            action to tap. In the browser, Report update sends a typed note in place of voice.
          </p>
          <form onSubmit={approvePair} className="space-y-2 border-t border-rule pt-3">
            <Field
              label="Have the Even Hub simulator? Pair it as Sam"
              hint="Run Floorline in the simulator and enter the code it shows."
            >
              {(id, d) => (
                <Input
                  id={id}
                  aria-describedby={d}
                  value={pairCode}
                  onChange={(e) => setPairCode(e.target.value.toUpperCase())}
                  placeholder="K7Q-2M9"
                  maxLength={8}
                />
              )}
            </Field>
            <Button type="submit" variant="secondary" disabled={pairCode.length < 6 || busy}>
              Pair simulator
            </Button>
          </form>
        </section>
      </div>
    </div>
  )
}
