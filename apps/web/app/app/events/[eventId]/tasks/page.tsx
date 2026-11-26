'use client'

import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { Suspense, useState } from 'react'
import useSWR from 'swr'
import { useEvent } from '@/components/event-context'
import { TaskTable } from '@/components/tasks'
import { Button, Empty, ErrorState, Input, Loading, Select } from '@/components/ui'
import { apiPage } from '@/lib/api'
import type { TaskView } from '@/lib/types'

const FILTERS = [
  { value: '', label: 'All tasks' },
  { value: 'needs', label: 'Waiting for a response' },
  { value: 'reconfirm', label: 'Changed since accepted' },
  { value: 'accepted,in_progress', label: 'Accepted or in progress' },
  { value: 'declined,unassigned', label: 'Declined or unassigned' },
  { value: 'overdue', label: 'Past due time' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
]

function TaskList() {
  const { event, members, live } = useEvent()
  const params = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const filter = params.get('needs')
    ? 'needs'
    : params.get('overdue')
      ? 'overdue'
      : (params.get('status') ?? '')
  const assignee = params.get('assignee') ?? ''
  const [query, setQuery] = useState(params.get('q') ?? '')
  const [cursor, setCursor] = useState<string | null>(null)

  const qs = new URLSearchParams()
  if (filter === 'needs') qs.set('needsConfirmation', 'true')
  else if (filter === 'overdue') qs.set('overdue', 'true')
  else if (filter) qs.set('status', filter)
  if (assignee) qs.set('assignee', assignee)
  if (params.get('q')) qs.set('q', params.get('q')!)
  if (cursor) qs.set('cursor', cursor)
  qs.set('limit', '25')
  const key = `/v1/events/${event.id}/tasks?${qs}`
  const { data, error, mutate } = useSWR(key, (path: string) => apiPage<TaskView[]>(path), {
    refreshInterval: live ? 0 : 5000,
  })

  const update = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params)
    for (const name of ['status', 'needs', 'overdue']) if ('filter' in patch) next.delete(name)
    if ('filter' in patch) {
      if (patch.filter === 'needs') next.set('needs', '1')
      else if (patch.filter === 'overdue') next.set('overdue', '1')
      else if (patch.filter) next.set('status', patch.filter)
    }
    if ('assignee' in patch) patch.assignee ? next.set('assignee', patch.assignee) : next.delete('assignee')
    if ('q' in patch) patch.q ? next.set('q', patch.q) : next.delete('q')
    setCursor(null)
    router.replace(`${pathname}?${next}`)
  }

  const isStaff = !event.viewer.canAdminister
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <form
          aria-label="Search tasks"
          className="flex min-w-[16rem] flex-1 gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            update({ q: query.trim() })
          }}
        >
          <label htmlFor="task-search" className="sr-only">
            Search tasks
          </label>
          <Input
            id="task-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by FL number, action, room or person"
          />
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </form>
        <label className="sr-only" htmlFor="task-filter">
          Filter by status
        </label>
        <Select
          id="task-filter"
          className="w-auto"
          value={filter}
          onChange={(e) => update({ filter: e.target.value })}
        >
          {FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </Select>
        {!isStaff ? (
          <>
            <label className="sr-only" htmlFor="task-assignee">
              Filter by person
            </label>
            <Select
              id="task-assignee"
              className="w-auto"
              value={assignee}
              onChange={(e) => update({ assignee: e.target.value })}
            >
              <option value="">Everyone</option>
              {members.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.label}
                </option>
              ))}
            </Select>
            <Link
              href={`/app/events/${event.id}/tasks/new`}
              className="inline-flex min-h-10 items-center rounded-md bg-forest px-4 text-sm font-medium text-paper hover:bg-forest-deep"
            >
              New assignment
            </Link>
          </>
        ) : null}
      </div>
      {error ? (
        <ErrorState error={error} retry={() => void mutate()} />
      ) : !data ? (
        <Loading />
      ) : data.items.length === 0 ? (
        <Empty
          title={
            filter || assignee || params.get('q')
              ? 'No tasks match these filters'
              : isStaff
                ? 'Nothing assigned to you yet'
                : 'No assignments yet'
          }
        >
          {filter || assignee || params.get('q') ? (
            <button
              type="button"
              className="font-medium text-forest underline"
              onClick={() => router.replace(pathname)}
            >
              Clear filters
            </button>
          ) : null}
        </Empty>
      ) : (
        <>
          <TaskTable tasks={data.items} eventId={event.id} timeZone={event.timezone} />
          <div className="flex gap-2">
            {cursor ? (
              <Button variant="secondary" onClick={() => setCursor(null)}>
                Back to newest
              </Button>
            ) : null}
            {data.nextCursor ? (
              <Button variant="secondary" onClick={() => setCursor(data.nextCursor)}>
                Older tasks
              </Button>
            ) : null}
          </div>
        </>
      )}
    </div>
  )
}

export default function TasksPage() {
  return (
    <Suspense fallback={<Loading />}>
      <TaskList />
    </Suspense>
  )
}
