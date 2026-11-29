'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { type FormEvent, useState } from 'react'
import { ConsoleFrame, useMe } from '@/components/console'
import { Button, Empty, Field, Input, Notice, Select } from '@/components/ui'
import { ApiError, api } from '@/lib/api'

const ZONES = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['UTC']

const STATUS_WORD: Record<string, string> = {
  draft: 'Not started',
  active: 'Live',
  ended: 'Ended',
  archived: 'Archived',
}

function CreateOrganisation({ onCreated }: { onCreated: () => void }) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api('/v1/orgs', { method: 'POST', body: { name } })
      setName('')
      onCreated()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the organisation')
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit} className="space-y-3">
      <Field label="Organisation name" hint="Your agency, venue or event team." error={error}>
        {(id, describedBy) => (
          <Input
            id={id}
            aria-describedby={describedBy}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            minLength={2}
            maxLength={80}
          />
        )}
      </Field>
      <Button type="submit" busy={busy}>
        Create organisation
      </Button>
    </form>
  )
}

function CreateEvent({ orgId }: { orgId: string }) {
  const router = useRouter()
  const [name, setName] = useState('')
  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const event = await api<{ id: string }>(`/v1/orgs/${orgId}/events`, {
        method: 'POST',
        body: { name, timezone },
      })
      router.push(`/app/events/${event.id}/telegram`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the event')
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-[1fr_16rem_auto] sm:items-end">
      <Field label="Event name" error={error}>
        {(id, describedBy) => (
          <Input
            id={id}
            aria-describedby={describedBy}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={80}
            placeholder="Summit day 1"
          />
        )}
      </Field>
      <Field label="Time zone">
        {(id) => (
          <Select id={id} value={timezone} onChange={(e) => setTimezone(e.target.value)}>
            {ZONES.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Button type="submit" busy={busy}>
        Create event
      </Button>
    </form>
  )
}

export default function EventsHome() {
  const { data: me, mutate } = useMe()
  const managing = me?.organisations.filter((o) => o.role !== 'staff') ?? []
  return (
    <ConsoleFrame>
      {me ? (
        <div className="space-y-12">
          <section className="space-y-4">
            <h1 className="display text-[2.2rem]">Your events</h1>
            {me.user.isDemo ? (
              <Notice tone="warning">You are in the staged demo. Use the demo page instead.</Notice>
            ) : null}
            {me.events.length === 0 ? (
              <Empty title="No events yet">
                {managing.length > 0
                  ? 'Create one below.'
                  : 'Create an organisation to run an event, or open an invitation link from your coordinator.'}
              </Empty>
            ) : (
              <ul className="divide-y divide-rule border-y border-rule">
                {me.events.map((event) => (
                  <li key={event.id}>
                    <Link
                      href={
                        event.role === 'staff' ? `/app/events/${event.id}/tasks` : `/app/events/${event.id}`
                      }
                      className="flex flex-wrap items-baseline justify-between gap-2 py-4 hover:bg-sheet sm:px-2"
                    >
                      <span className="font-medium text-forest underline decoration-rule-strong underline-offset-4">
                        {event.name}
                      </span>
                      <span className="text-sm text-muted">
                        {STATUS_WORD[event.status] ?? event.status} |{' '}
                        {event.role === 'staff'
                          ? `Staff ${event.memberCode ?? ''}`
                          : event.role === 'owner'
                            ? 'Owner'
                            : 'Coordinator'}{' '}
                        | {event.timezone} | <span className="font-medium text-forest">Open</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {managing.map((org) => (
            <section key={org.id} className="space-y-3">
              <h2 className="text-lg font-semibold">New event in {org.name}</h2>
              <CreateEvent orgId={org.id} />
            </section>
          ))}

          {!me.user.isDemo ? (
            <section className="max-w-md space-y-3">
              <h2 className="text-lg font-semibold">
                {managing.length === 0 ? 'Start an organisation' : 'Add another organisation'}
              </h2>
              <CreateOrganisation onCreated={() => void mutate()} />
            </section>
          ) : null}
        </div>
      ) : null}
    </ConsoleFrame>
  )
}
