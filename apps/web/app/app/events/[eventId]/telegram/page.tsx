'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { useEvent } from '@/components/event-context'
import { Button, Notice, stamp } from '@/components/ui'
import { ApiError, api } from '@/lib/api'

interface LinkChallenge {
  challengeId: string
  code: string
  command: string
  addBotUrl: string
  expiresAt: string
}

interface LinkState {
  state: 'pending' | 'awaiting_approval' | 'consumed' | 'expired' | 'rejected'
  candidate: { title?: string; chatType?: string; botCanPost?: boolean } | null
}

const HEALTH_COPY = {
  healthy: 'Working. The bot received and sent messages recently.',
  degraded: 'Partly working. The last send failed or the bot lost a permission.',
  disconnected: 'Not working. The bot was removed or the group changed.',
  unknown: 'Not checked yet. Send a test message.',
} as const

export default function TelegramPage() {
  const { event, refreshEvent } = useEvent()
  const storageKey = `floorline.link.${event.id}`
  const [challenge, setChallengeState] = useState<LinkChallenge | null>(() => {
    // A pending code survives leaving the tab; it only lives in this browser and expires in 10 minutes.
    try {
      const raw = typeof window === 'undefined' ? null : window.sessionStorage.getItem(storageKey)
      const saved = raw ? (JSON.parse(raw) as LinkChallenge) : null
      return saved && Date.parse(saved.expiresAt) > Date.now() ? saved : null
    } catch {
      return null
    }
  })
  const setChallenge = (next: LinkChallenge | null) => {
    setChallengeState(next)
    try {
      if (next) window.sessionStorage.setItem(storageKey, JSON.stringify(next))
      else window.sessionStorage.removeItem(storageKey)
    } catch {
      // Storage may be blocked; the code still works for this page view.
    }
  }
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)

  const { data: link, mutate: refreshLink } = useSWR<LinkState>(
    challenge ? `/v1/events/${event.id}/telegram/connect-challenge/${challenge.challengeId}` : null,
    {
      refreshInterval: (latest) => (latest?.state === 'pending' ? 2000 : 0),
    },
  )

  const run = async (work: () => Promise<unknown>, success: string) => {
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      await work()
      setMessage(success)
      await refreshEvent()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That did not work')
    } finally {
      setBusy(false)
    }
  }

  if (!event.viewer.canAdminister)
    return <Notice tone="warning">Only owners and coordinators manage the Telegram link.</Notice>
  if (event.isDemo) return <Notice>The demo uses a staged group. Nothing is sent to Telegram.</Notice>

  const t = event.telegram
  return (
    <div className="max-w-2xl space-y-8">
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {message ? <Notice tone="success">{message}</Notice> : null}

      {t.linked ? (
        <section className="space-y-4">
          <h2 className="display text-2xl">Linked to {t.title}</h2>
          <p className={t.health === 'healthy' ? 'text-forest' : 'text-warning'}>{HEALTH_COPY[t.health]}</p>
          <dl className="grid grid-cols-[10rem_1fr] gap-y-1 text-sm">
            <dt className="text-muted">Last received</dt>
            <dd>{t.lastInboundAt ? stamp(t.lastInboundAt, event.timezone) : 'Never'}</dd>
            <dt className="text-muted">Last sent</dt>
            <dd>{t.lastOutboundAt ? stamp(t.lastOutboundAt, event.timezone) : 'Never'}</dd>
          </dl>
          <div className="flex flex-wrap gap-2">
            <Button
              busy={busy}
              onClick={() =>
                void run(
                  () => api(`/v1/events/${event.id}/telegram/test`, { method: 'POST', body: {} }),
                  'Test message queued. Check the group.',
                )
              }
            >
              Send a test message
            </Button>
            <Button
              variant="quiet"
              busy={busy}
              onClick={() => {
                if (
                  window.confirm(
                    'Unlink this group? Floorline stops reading commands and posting there. History stays.',
                  )
                ) {
                  void run(
                    () => api(`/v1/events/${event.id}/telegram?confirm=true`, { method: 'DELETE' }),
                    'Group unlinked.',
                  )
                }
              }}
            >
              Unlink group
            </Button>
          </div>
          <p className="text-sm text-muted">
            Privacy mode stays on. The bot only sees commands addressed to it and replies to its own messages.
          </p>
        </section>
      ) : (
        <section className="space-y-5">
          <h2 className="display text-2xl">Link your event group</h2>
          <ol className="space-y-5">
            <li className="border-t border-rule pt-4">
              <p className="font-medium">Add the Floorline bot to the group</p>
              <p className="mt-1 text-sm text-ink-soft">
                You need to be an admin of the group. The bot does not need admin rights.
              </p>
            </li>
            <li className="border-t border-rule pt-4">
              <p className="font-medium">Send the link command in that group</p>
              {!challenge || link?.state === 'expired' ? (
                <Button
                  className="mt-3"
                  busy={busy}
                  onClick={() =>
                    void run(async () => {
                      setChallenge(
                        await api<LinkChallenge>(`/v1/events/${event.id}/telegram/connect-challenge`, {
                          method: 'POST',
                          body: {},
                        }),
                      )
                      setCopied(false)
                    }, 'Code created. It works once, for 10 minutes.')
                  }
                >
                  Create a link code
                </Button>
              ) : (
                <div className="mt-3 space-y-3">
                  <a
                    href={challenge.addBotUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-10 items-center rounded-md border border-rule-strong bg-sheet px-4 text-sm font-medium hover:bg-forest-wash"
                  >
                    Add bot to a group
                  </a>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="rounded-md border border-rule bg-sheet px-3 py-2 text-sm">
                      {challenge.command}
                    </code>
                    <Button
                      variant="secondary"
                      onClick={() => {
                        void navigator.clipboard.writeText(challenge.command).then(() => setCopied(true))
                      }}
                    >
                      {copied ? 'Copied' : 'Copy'}
                    </Button>
                  </div>
                  <p className="text-xs text-muted">Expires {stamp(challenge.expiresAt, event.timezone)}.</p>
                </div>
              )}
            </li>
            <li className="border-t border-rule pt-4" aria-live="polite">
              <p className="font-medium">Confirm the group here</p>
              {link?.state === 'awaiting_approval' && link.candidate ? (
                <div className="mt-3 space-y-3">
                  <p>
                    Link <span className="font-semibold">{link.candidate.title}</span> to {event.name}?
                  </p>
                  {link.candidate.botCanPost === false ? (
                    <Notice tone="warning">
                      The bot could not post in that group. Check its permissions after linking.
                    </Notice>
                  ) : null}
                  <Button
                    busy={busy}
                    onClick={() =>
                      void run(async () => {
                        await api(`/v1/events/${event.id}/telegram/confirm-link`, {
                          method: 'POST',
                          body: { challengeId: challenge!.challengeId },
                        })
                        await refreshLink()
                        setChallenge(null)
                      }, 'Group linked. A notice was posted there.')
                    }
                  >
                    Link this group
                  </Button>
                </div>
              ) : (
                <p className="mt-1 text-sm text-ink-soft">
                  {challenge ? 'Waiting for the command from the group.' : 'Create a code first.'}
                </p>
              )}
            </li>
          </ol>
        </section>
      )}
    </div>
  )
}
