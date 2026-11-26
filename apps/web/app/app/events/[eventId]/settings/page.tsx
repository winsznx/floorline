'use client'

import { type FormEvent, useState } from 'react'
import { useEvent } from '@/components/event-context'
import { Button, Field, Input, Notice } from '@/components/ui'
import { ApiError, api } from '@/lib/api'
import type { EventSummary } from '@/lib/types'

const LIFECYCLE: Record<
  EventSummary['status'],
  { action: 'start' | 'end' | 'reopen' | 'archive'; label: string; warn: string }[]
> = {
  draft: [
    {
      action: 'start',
      label: 'Start event',
      warn: 'Start the event? Coordinators can send assignments and staff can respond.',
    },
    { action: 'archive', label: 'Archive', warn: 'Archive this event? It becomes read-only.' },
  ],
  active: [
    {
      action: 'end',
      label: 'End event',
      warn: 'End the event? Reminders stop, pending handoffs are withdrawn and no new actions are accepted. Open tasks stay unresolved in the record.',
    },
  ],
  ended: [
    { action: 'reopen', label: 'Reopen', warn: 'Reopen the event? Old reminders do not restart.' },
    { action: 'archive', label: 'Archive', warn: 'Archive this event? It becomes read-only.' },
  ],
  archived: [],
}

export default function SettingsPage() {
  const { event, refreshEvent } = useEvent()
  const s = event.settings
  const [form, setForm] = useState({
    remindersEnabled: s.remindersEnabled,
    reminderFirstMinutes: String(s.reminderFirstMinutes),
    reminderRepeatMinutes: String(s.reminderRepeatMinutes),
    reminderMax: String(s.reminderMax),
    handoffExpiryMinutes: String(s.handoffExpiryMinutes),
    aiEnabled: s.aiEnabled,
    voiceEnabled: s.voiceEnabled,
  })
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null)

  if (!event.viewer.canAdminister)
    return <Notice tone="warning">Only owners and coordinators can change settings.</Notice>

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setNotice(null)
    try {
      await api(`/v1/events/${event.id}`, {
        method: 'PATCH',
        body: {
          remindersEnabled: form.remindersEnabled,
          reminderFirstMinutes: Number(form.reminderFirstMinutes),
          reminderRepeatMinutes: Number(form.reminderRepeatMinutes),
          reminderMax: Number(form.reminderMax),
          handoffExpiryMinutes: Number(form.handoffExpiryMinutes),
          aiEnabled: form.aiEnabled,
          voiceEnabled: form.voiceEnabled,
        },
      })
      await refreshEvent()
      setNotice({ tone: 'success', text: 'Settings saved.' })
    } catch (err) {
      setNotice({ tone: 'danger', text: err instanceof ApiError ? err.message : 'Could not save' })
    } finally {
      setBusy(false)
    }
  }

  const lifecycle = async (action: string, warn: string) => {
    if (!window.confirm(warn)) return
    setBusy(true)
    setNotice(null)
    try {
      await api(`/v1/events/${event.id}/lifecycle`, { method: 'POST', body: { action, confirm: true } })
      await refreshEvent()
      setNotice({ tone: 'success', text: 'Event status updated.' })
    } catch (err) {
      setNotice({
        tone: 'danger',
        text: err instanceof ApiError ? err.message : 'Could not change the event status',
      })
    } finally {
      setBusy(false)
    }
  }

  const number = (key: keyof typeof form, label: string, hint: string, min: number, max: number) => (
    <Field label={label} hint={hint}>
      {(id, d) => (
        <Input
          id={id}
          aria-describedby={d}
          type="number"
          min={min}
          max={max}
          value={String(form[key])}
          onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        />
      )}
    </Field>
  )

  return (
    <div className="max-w-2xl space-y-10">
      {notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Event status</h2>
        <p className="text-sm text-ink-soft">
          {event.status === 'draft' && !event.telegram.linked && !event.isDemo
            ? 'Link a Telegram group before starting.'
            : `This event is ${event.status}.`}
        </p>
        <div className="flex flex-wrap gap-2">
          {LIFECYCLE[event.status].map((l) => (
            <Button
              key={l.action}
              variant={l.action === 'start' || l.action === 'reopen' ? 'primary' : 'secondary'}
              busy={busy}
              onClick={() => void lifecycle(l.action, l.warn)}
            >
              {l.label}
            </Button>
          ))}
        </div>
      </section>

      <form onSubmit={save} className="space-y-8">
        <section className="space-y-4">
          <h2 className="text-lg font-semibold">Reminders</h2>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.remindersEnabled}
              onChange={(e) => setForm({ ...form, remindersEnabled: e.target.checked })}
            />
            Remind the group when someone has not responded
          </label>
          <div className="grid gap-4 sm:grid-cols-3">
            {number('reminderFirstMinutes', 'First after (min)', '1 to 60', 1, 60)}
            {number('reminderRepeatMinutes', 'Repeat every (min)', '1 to 120', 1, 120)}
            {number('reminderMax', 'At most', 'Per version, 0 to 5', 0, 5)}
          </div>
          <p className="text-xs text-muted">
            These are starting defaults, not tested best practice. Reminders that would arrive very late after
            an outage are skipped.
          </p>
        </section>
        <section className="space-y-4">
          <h2 className="text-lg font-semibold">Handoffs</h2>
          {number(
            'handoffExpiryMinutes',
            'Offer expires after (min)',
            'Ownership never moves on expiry.',
            1,
            30,
          )}
        </section>
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Voice and language model</h2>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={form.voiceEnabled}
              onChange={(e) => setForm({ ...form, voiceEnabled: e.target.checked })}
            />
            <span>
              Allow spoken updates from glasses. Each person consents once; audio goes to the speech service
              and is deleted after transcription.
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={form.aiEnabled}
              onChange={(e) => setForm({ ...form, aiEnabled: e.target.checked })}
            />
            <span>
              Allow natural-language assignments (/assign ... text=). The instruction text goes to the
              language model provider; a coordinator confirms every draft.
            </span>
          </label>
        </section>
        <Button type="submit" busy={busy}>
          Save settings
        </Button>
      </form>
    </div>
  )
}
