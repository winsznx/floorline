'use client'

import Link from 'next/link'
import useSWR from 'swr'
import { useEvent } from '@/components/event-context'
import { TaskTable } from '@/components/tasks'
import { Empty, ErrorState, Loading, Notice, stamp } from '@/components/ui'
import { describeActivity } from '@/lib/activity'
import type { ActivityItem, Overview, TaskView } from '@/lib/types'

export default function OverviewPage() {
  const { event, live, members } = useEvent()
  const base = `/app/events/${event.id}`
  const interval = live ? 0 : 5000
  const {
    data: overview,
    error,
    mutate,
  } = useSWR<Overview>(`/v1/events/${event.id}/overview`, { refreshInterval: interval })
  const { data: attention } = useSWR<TaskView[]>(
    `/v1/events/${event.id}/tasks?needsConfirmation=true&limit=8`,
    { refreshInterval: interval },
  )
  const { data: activity } = useSWR<{ items: ActivityItem[] }>(`/v1/events/${event.id}/activity?limit=8`, {
    refreshInterval: interval,
  })

  if (error) return <ErrorState error={error} retry={() => void mutate()} />
  if (!overview) return <Loading />
  const c = overview.counts
  const issues = Object.values(overview.deliveryIssues).reduce((a, b) => a + b, 0)
  const tiles = [
    {
      label: 'Need a response',
      value: c.awaitingConfirmation,
      href: `${base}/tasks?needs=1`,
      tone: c.needsReconfirmation > 0 ? 'warning' : '',
    },
    {
      label: 'Changed since accepted',
      value: c.needsReconfirmation,
      href: `${base}/tasks?status=reconfirm`,
      tone: c.needsReconfirmation > 0 ? 'warning' : '',
    },
    {
      label: 'Accepted or in progress',
      value: c.accepted + c.inProgress,
      href: `${base}/tasks?status=accepted,in_progress`,
      tone: '',
    },
    {
      label: 'Past due time',
      value: c.overdue,
      href: `${base}/tasks?overdue=1`,
      tone: c.overdue > 0 ? 'danger' : '',
    },
    {
      label: 'Declined or unassigned',
      value: c.declined + c.unassigned,
      href: `${base}/tasks?status=declined,unassigned`,
      tone: c.declined + c.unassigned > 0 ? 'danger' : '',
    },
    { label: 'Completed', value: c.completed, href: `${base}/tasks?status=completed`, tone: '' },
  ]

  return (
    <div className="space-y-10">
      <SetupSteps
        base={base}
        linked={event.telegram.linked || event.isDemo}
        staff={members.filter((m) => m.role === 'staff' && m.status !== 'removed').length}
        paired={members.some((m) => (m.pairedDevices ?? 0) > 0)}
        started={event.status !== 'draft'}
      />
      {event.status === 'draft' ? (
        <Notice tone="warning">
          This event has not started, so assignments are paused.{' '}
          {event.telegram.linked ? '' : 'Link a Telegram group, then '}
          <Link href={`${base}/settings`} className="font-medium underline">
            start the event in Settings
          </Link>
          .
        </Notice>
      ) : null}
      {issues > 0 ? (
        <Notice tone="danger">
          {issues} Telegram {issues === 1 ? 'message needs' : 'messages need'} attention (failed, blocked or
          unknown). Open the task to resolve it.
        </Notice>
      ) : null}

      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-rule bg-rule sm:grid-cols-3 lg:grid-cols-6">
        {tiles.map((tile) => (
          <Link key={tile.label} href={tile.href} className="bg-sheet p-4 hover:bg-paper">
            <dt className="text-sm text-muted">{tile.label}</dt>
            <dd
              className={`display mt-2 text-3xl ${tile.tone === 'warning' ? 'text-warning' : tile.tone === 'danger' ? 'text-danger' : ''}`}
            >
              {tile.value}
            </dd>
          </Link>
        ))}
      </dl>

      <section className="space-y-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-lg font-semibold">Waiting for a response</h2>
          <Link href={`${base}/tasks/new`} className="text-sm font-medium text-forest hover:underline">
            New assignment
          </Link>
        </div>
        {attention === undefined ? (
          <Loading />
        ) : attention.length === 0 ? (
          <Empty title="Everyone has confirmed the current version" />
        ) : (
          <TaskTable tasks={attention} eventId={event.id} timeZone={event.timezone} />
        )}
      </section>

      <section className="space-y-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-lg font-semibold">Recent changes</h2>
          <Link href={`${base}/activity`} className="text-sm font-medium text-forest hover:underline">
            All activity
          </Link>
        </div>
        {activity?.items.length ? (
          <ul className="divide-y divide-rule rounded-lg border border-rule bg-sheet">
            {activity.items.map((item) => (
              <li key={item.sequence} className="flex flex-wrap justify-between gap-2 px-3 py-2 text-sm">
                <span>{describeActivity(item)}</span>
                <span className="text-muted">
                  {stamp(item.occurredAt, event.timezone)} via {item.source}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <Empty title="Nothing has happened yet" />
        )}
      </section>
    </div>
  )
}

/** Setup progress derived from real state, shown until every step is done. */
function SetupSteps({
  base,
  linked,
  staff,
  paired,
  started,
}: {
  base: string
  linked: boolean
  staff: number
  paired: boolean
  started: boolean
}) {
  const steps = [
    { done: linked, label: 'Link your Telegram group', href: `${base}/telegram` },
    { done: staff > 0, label: 'Invite the people who will receive instructions', href: `${base}/members` },
    { done: started, label: 'Start the event', href: `${base}/settings` },
    { done: paired, label: 'Pair a pair of glasses (or the simulator)', href: '/pair' },
  ]
  if (steps.every((s) => s.done)) return null
  return (
    <section aria-labelledby="setup-h" className="rounded-lg border border-rule bg-sheet p-5">
      <h2 id="setup-h" className="font-semibold">
        Set up this event
      </h2>
      <ol className="mt-3 space-y-2">
        {steps.map((step, i) => (
          <li key={step.label} className="flex items-baseline gap-3 text-sm">
            <span className={`w-10 shrink-0 tabular-nums ${step.done ? 'text-forest' : 'text-muted'}`}>
              {step.done ? 'Done' : `${i + 1}.`}
            </span>
            {step.done ? (
              <span className="text-muted line-through decoration-rule-strong">{step.label}</span>
            ) : (
              <Link href={step.href} className="font-medium text-forest underline underline-offset-4">
                {step.label}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  )
}
