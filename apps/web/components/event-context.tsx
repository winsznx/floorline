'use client'

import { createContext, type ReactNode, use } from 'react'
import useSWR, { type KeyedMutator } from 'swr'
import { useEventRealtime } from '@/lib/realtime'
import type { EventSummary, Member } from '@/lib/types'
import { ConsoleFrame, EventNav } from './console'
import { ErrorState, Loading } from './ui'

interface EventContextValue {
  event: EventSummary
  members: Member[]
  refreshEvent: KeyedMutator<EventSummary>
  live: boolean
}

const EventContext = createContext<EventContextValue | null>(null)

export function useEvent(): EventContextValue {
  const value = use(EventContext)
  if (!value) throw new Error('useEvent outside EventScope')
  return value
}

export function EventScope({ eventId, children }: { eventId: string; children: ReactNode }) {
  const realtime = useEventRealtime(eventId)
  const live = realtime === 'live'
  const {
    data: event,
    error,
    mutate,
  } = useSWR<EventSummary>(`/v1/events/${eventId}`, { refreshInterval: live ? 30_000 : 5000 })
  const { data: members } = useSWR<Member[]>(`/v1/events/${eventId}/members`, {
    refreshInterval: live ? 60_000 : 10_000,
  })
  return (
    <ConsoleFrame eventNav={event ? <EventNav event={event} realtime={realtime} /> : null}>
      {error ? (
        <ErrorState error={error} retry={() => void mutate()} />
      ) : !event ? (
        <Loading label="Loading event" />
      ) : (
        <EventContext value={{ event, members: members ?? [], refreshEvent: mutate, live }}>
          {children}
        </EventContext>
      )}
    </ConsoleFrame>
  )
}
