'use client'

import Link from 'next/link'
import { useState } from 'react'
import useSWR from 'swr'
import { useEvent } from '@/components/event-context'
import { Button, Empty, ErrorState, Loading, stamp } from '@/components/ui'
import { describeActivity } from '@/lib/activity'
import type { ActivityItem } from '@/lib/types'

export default function ActivityPage() {
  const { event, live } = useEvent()
  const [cursor, setCursor] = useState<number | null>(null)
  const [kind, setKind] = useState('')
  const { data, error, mutate } = useSWR<{ items: ActivityItem[]; nextCursor: number | null }>(
    `/v1/events/${event.id}/activity?limit=50${cursor ? `&cursor=${cursor}` : ''}`,
    { refreshInterval: live || cursor ? 0 : 5000 },
  )
  if (error) return <ErrorState error={error} retry={() => void mutate()} />
  if (!data) return <Loading />
  const items = kind ? data.items.filter((i) => i.type.startsWith(kind)) : data.items
  return (
    <div className="space-y-4">
      <fieldset className="flex flex-wrap gap-2">
        <legend className="sr-only">Filter activity</legend>
        {[
          ['', 'Everything'],
          ['task.', 'Tasks'],
          ['handoff.', 'Handoffs'],
          ['delivery.', 'Telegram delivery'],
          ['member.', 'Members'],
          ['event.', 'Event'],
        ].map(([value, label]) => (
          <Button
            key={value}
            variant={kind === value ? 'primary' : 'secondary'}
            className="min-h-8 px-3"
            aria-pressed={kind === value}
            onClick={() => setKind(value!)}
          >
            {label}
          </Button>
        ))}
      </fieldset>
      {items.length === 0 ? (
        <Empty title="No activity for this filter" />
      ) : (
        <ol className="divide-y divide-rule rounded-lg border border-rule bg-sheet">
          {items.map((item) => (
            <li key={item.sequence} className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[4rem_1fr_auto]">
              <span className="tabular-nums text-muted">#{item.sequence}</span>
              <span>
                {item.taskId ? (
                  <Link href={`/app/events/${event.id}/tasks/${item.taskId}`} className="hover:underline">
                    {describeActivity(item)}
                  </Link>
                ) : (
                  describeActivity(item)
                )}
              </span>
              <span className="text-muted">
                {stamp(item.occurredAt, event.timezone)} via {item.source}
              </span>
            </li>
          ))}
        </ol>
      )}
      <div className="flex gap-2">
        {cursor ? (
          <Button variant="secondary" onClick={() => setCursor(null)}>
            Newest
          </Button>
        ) : null}
        {data.nextCursor ? (
          <Button variant="secondary" onClick={() => setCursor(data.nextCursor)}>
            Older
          </Button>
        ) : null}
      </div>
    </div>
  )
}
