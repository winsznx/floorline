'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import type { ReactNode } from 'react'
import useSWR, { SWRConfig } from 'swr'
import { ApiError, api, fetcher } from '@/lib/api'
import type { RealtimeState } from '@/lib/realtime'
import type { EventSummary, Me } from '@/lib/types'
import { Wordmark } from './site'
import { ErrorState, Loading } from './ui'

export function ConsoleProviders({ children }: { children: ReactNode }) {
  return (
    <SWRConfig
      value={{
        fetcher,
        revalidateOnFocus: true,
        shouldRetryOnError: (e) => !(e instanceof ApiError && e.status < 500),
      }}
    >
      {children}
    </SWRConfig>
  )
}

/** Loads the signed-in identity; unauthenticated visitors are sent to sign in and returned here after. */
export function useMe() {
  const router = useRouter()
  const pathname = usePathname()
  const result = useSWR<Me>('/v1/me', {
    onError: (error) => {
      if (error instanceof ApiError && error.status === 401)
        router.replace(`/sign-in?next=${encodeURIComponent(pathname)}`)
    },
  })
  return result
}

export function ConsoleFrame({ children, eventNav }: { children: ReactNode; eventNav?: ReactNode }) {
  const { data: me, error, mutate } = useMe()
  const router = useRouter()
  const signOut = async () => {
    await api('/v1/auth/logout', { method: 'POST', body: {} }).catch(() => undefined)
    router.replace('/sign-in')
  }
  if (error && !(error instanceof ApiError && error.status === 401)) {
    return (
      <main className="mx-auto max-w-3xl px-4">
        <ErrorState error={error} retry={() => void mutate()} />
      </main>
    )
  }
  if (!me) {
    return (
      <main className="mx-auto max-w-3xl px-4">
        <Loading label="Loading your account" />
      </main>
    )
  }
  return (
    <div className="min-h-dvh">
      <header className="border-b border-rule bg-sheet">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6">
          <Link href="/app" aria-label="Your events">
            <Wordmark />
          </Link>
          <div className="flex items-center gap-1 text-sm">
            <Link href="/pair" className="rounded-md px-3 py-2 hover:bg-forest-wash">
              Pair glasses
            </Link>
            <Link
              href="/app/account"
              className="hidden rounded-md px-3 py-2 hover:bg-forest-wash sm:inline-block"
            >
              {me.user.label}
            </Link>
            <button type="button" onClick={signOut} className="rounded-md px-3 py-2 hover:bg-forest-wash">
              Sign out
            </button>
          </div>
        </div>
      </header>
      {eventNav}
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">{children}</main>
    </div>
  )
}

const TABS = [
  { href: '', label: 'Overview' },
  { href: '/tasks', label: 'Tasks' },
  { href: '/members', label: 'Members' },
  { href: '/telegram', label: 'Telegram' },
  { href: '/activity', label: 'Activity' },
  { href: '/settings', label: 'Settings' },
]

const HEALTH_TEXT: Record<EventSummary['telegram']['health'], string> = {
  healthy: 'Telegram healthy',
  degraded: 'Telegram degraded',
  disconnected: 'Telegram not linked',
  unknown: 'Telegram unchecked',
}

export function EventNav({ event, realtime }: { event: EventSummary; realtime: RealtimeState }) {
  const pathname = usePathname()
  const base = `/app/events/${event.id}`
  const tabs = event.viewer.canAdminister ? TABS : TABS.filter((t) => t.href === '/tasks')
  return (
    <div className="border-b border-rule bg-paper">
      <div className="mx-auto max-w-7xl px-4 pt-5 sm:px-6">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <h1 className="display text-[1.9rem]">{event.name}</h1>
            <p className="mt-1 text-sm text-muted">
              {event.status === 'active'
                ? 'Live'
                : event.status === 'draft'
                  ? 'Not started'
                  : event.status === 'ended'
                    ? 'Ended'
                    : 'Archived'}
              {' | '}
              {event.timezone}
              {' | '}
              {event.isDemo ? 'Staged group' : HEALTH_TEXT[event.telegram.health]}
            </p>
          </div>
          <p className="text-sm text-muted" aria-live="polite">
            {realtime === 'live'
              ? 'Live updates on'
              : realtime === 'connecting'
                ? 'Connecting'
                : 'Live updates paused, refreshing every few seconds'}
          </p>
        </div>
        <nav aria-label="Event sections" className="-mb-px mt-4 flex gap-1 overflow-x-auto">
          {tabs.map((tab) => {
            const href = `${base}${tab.href}`
            const active = tab.href === '' ? pathname === base : pathname.startsWith(href)
            return (
              <Link
                key={tab.label}
                href={href}
                aria-current={active ? 'page' : undefined}
                className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm ${active ? 'border-forest font-medium text-ink' : 'border-transparent text-muted hover:text-ink'}`}
              >
                {tab.label}
              </Link>
            )
          })}
        </nav>
      </div>
    </div>
  )
}
