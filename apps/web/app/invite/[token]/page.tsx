'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { use, useState } from 'react'
import useSWR from 'swr'
import { SiteHeader } from '@/components/site'
import { Button, ErrorState, Loading, Notice } from '@/components/ui'
import { ApiError, api } from '@/lib/api'
import type { Me } from '@/lib/types'

interface Preview {
  eventName: string
  orgName: string
  role: 'coordinator' | 'staff'
  eventId: string
  botJoinUrl: string | null
}

export default function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params)
  const router = useRouter()
  const { data: preview, error } = useSWR<Preview>(`/v1/invitations/${token}`, (p: string) => api<Preview>(p))
  const { data: me } = useSWR<Me>('/v1/me', (p: string) => api<Me>(p), { shouldRetryOnError: false })
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ tone: 'success' | 'danger' | 'warning'; text: string } | null>(null)

  const accept = async () => {
    setBusy(true)
    try {
      const res = await api<{ status: string; eventId: string; memberCode: string }>(
        '/v1/invitations/accept',
        { method: 'POST', body: { token } },
      )
      if (res.status === 'active') router.push(`/app/events/${res.eventId}/tasks`)
      else
        setResult({
          tone: 'warning',
          text: 'Request sent. A coordinator needs to approve you before you can receive assignments.',
        })
    } catch (err) {
      setResult({ tone: 'danger', text: err instanceof ApiError ? err.message : 'Could not join' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <SiteHeader />
      <main className="mx-auto max-w-xl space-y-6 px-4 py-14 sm:px-6">
        {error ? (
          <ErrorState error={error} />
        ) : !preview ? (
          <Loading />
        ) : (
          <>
            <h1 className="display text-[2.2rem]">Join {preview.eventName}</h1>
            <p className="text-ink-soft">
              {preview.orgName} invited you as {preview.role === 'coordinator' ? 'a coordinator' : 'staff'}.
              Floorline uses your Telegram account as your identity, so assignments in the event group are
              attributed to you.
            </p>
            {preview.botJoinUrl ? (
              <div className="space-y-2">
                <a
                  href={preview.botJoinUrl}
                  className="inline-flex min-h-10 items-center rounded-md bg-forest px-4 text-sm font-medium text-paper hover:bg-forest-deep"
                >
                  Join in Telegram
                </a>
                <p className="text-sm text-muted">
                  Fastest: the bot checks you are in the event group and adds you straight away.
                </p>
              </div>
            ) : null}
            <div className="space-y-2 border-t border-rule pt-5">
              {me ? (
                <>
                  <p className="text-sm">Or join with this browser as {me.user.label}.</p>
                  <Button variant="secondary" onClick={accept} busy={busy}>
                    Join as {me.user.label}
                  </Button>
                </>
              ) : (
                <p className="text-sm">
                  Or{' '}
                  <Link href={`/sign-in?next=/invite/${token}`} className="font-medium text-forest underline">
                    sign in on the web
                  </Link>{' '}
                  and come back to this link.
                </p>
              )}
            </div>
            {result ? <Notice tone={result.tone}>{result.text}</Notice> : null}
          </>
        )}
      </main>
    </>
  )
}
