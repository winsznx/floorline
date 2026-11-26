'use client'

import { type FormEvent, useState } from 'react'
import { ConsoleFrame, ConsoleProviders, useMe } from '@/components/console'
import { Button, Field, Input, Notice, Select } from '@/components/ui'
import { ApiError, api } from '@/lib/api'

function PairForm() {
  const { data: me } = useMe()
  const [code, setCode] = useState('')
  const [eventId, setEventId] = useState('')
  const [label, setLabel] = useState('My G2')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null)
  const events = me?.events.filter((e) => e.memberCode && e.status !== 'archived') ?? []
  const selected = eventId || events[0]?.id || ''

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setResult(null)
    try {
      const res = await api<{ eventName: string }>('/v1/pairing/approve', {
        method: 'POST',
        body: { code, eventId: selected, label },
      })
      setResult({
        tone: 'success',
        text: `Paired for ${res.eventName}. Your glasses will open the event in a moment.`,
      })
      setCode('')
    } catch (err) {
      setResult({ tone: 'danger', text: err instanceof ApiError ? err.message : 'Pairing failed' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="max-w-md space-y-6">
      <h1 className="display text-[2.2rem]">Pair your glasses</h1>
      <p className="text-ink-soft">
        Open Floorline on your Even G2 or in the Even Hub simulator. It shows a six-character code. Enter it
        here to connect the glasses to one event.
      </p>
      {events.length === 0 ? (
        <Notice tone="warning">You are not a member of any event yet. Accept an invitation first.</Notice>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <Field label="Code on your glasses" hint="Like K7Q-2M9. Valid for 5 minutes.">
            {(id, d) => (
              <Input
                id={id}
                aria-describedby={d}
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                required
                minLength={6}
                maxLength={8}
                autoComplete="one-time-code"
                autoCapitalize="characters"
                className="text-lg tracking-widest"
              />
            )}
          </Field>
          <Field label="Event">
            {(id) => (
              <Select id={id} value={selected} onChange={(e) => setEventId(e.target.value)}>
                {events.map((ev) => (
                  <option key={ev.id} value={ev.id}>
                    {ev.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Name for these glasses">
            {(id) => (
              <Input id={id} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} />
            )}
          </Field>
          <Button type="submit" busy={busy}>
            Pair glasses
          </Button>
        </form>
      )}
      {result ? <Notice tone={result.tone}>{result.text}</Notice> : null}
      <p className="text-xs text-muted">
        Only approve a code you can see on your own glasses. You can sign glasses out from your account page.
      </p>
    </div>
  )
}

export default function PairPage() {
  return (
    <ConsoleProviders>
      <ConsoleFrame>
        <PairForm />
      </ConsoleFrame>
    </ConsoleProviders>
  )
}
