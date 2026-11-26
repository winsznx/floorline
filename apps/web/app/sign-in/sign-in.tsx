'use client'

import { useRouter, useSearchParams } from 'next/navigation'
import { useState } from 'react'
import useSWR from 'swr'
import { Button, Notice } from '@/components/ui'
import { ApiError, api } from '@/lib/api'

interface Challenge {
  challengeId: string
  code: string
  botUrl: string
  botUsername: string
  expiresAt: string
}

type Status = {
  state: 'pending' | 'awaiting_approval' | 'approved' | 'consumed' | 'rejected' | 'expired'
  claimedBy: string | null
}

function safeNext(value: string | null): string {
  return value?.startsWith('/') && !value.startsWith('//') ? value : '/app'
}

export function SignIn() {
  const router = useRouter()
  const next = safeNext(useSearchParams().get('next'))
  const [challenge, setChallenge] = useState<Challenge | null>(null)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [exchanging, setExchanging] = useState(false)

  const { data: status } = useSWR<Status>(
    challenge ? `/v1/auth/challenges/${challenge.challengeId}` : null,
    (path: string) => api<Status>(path),
    {
      refreshInterval: (latest) =>
        latest && ['approved', 'consumed', 'rejected', 'expired'].includes(latest.state) ? 0 : 2000,
      onSuccess: async (latest) => {
        if (latest.state !== 'approved' || exchanging || !challenge) return
        setExchanging(true)
        try {
          await api(`/v1/auth/challenges/${challenge.challengeId}/exchange`, { method: 'POST', body: {} })
          router.replace(next)
        } catch (e) {
          setError(e instanceof ApiError ? e.message : 'Sign-in failed. Start again.')
          setExchanging(false)
        }
      },
    },
  )

  const start = async () => {
    setStarting(true)
    setError(null)
    try {
      setChallenge(await api<Challenge>('/v1/auth/challenges', { method: 'POST', body: {} }))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not start sign-in.')
    } finally {
      setStarting(false)
    }
  }

  const finished = status && ['rejected', 'expired'].includes(status.state)

  return (
    <div className="space-y-6">
      <h1 className="display text-[2.4rem]">Sign in with Telegram</h1>
      <p className="leading-relaxed text-ink-soft">
        Your Telegram account is your Floorline identity. You approve the sign-in in a private chat with the
        Floorline bot. We never ask for a password or your phone number.
      </p>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {!challenge || finished ? (
        <div className="space-y-3">
          {finished ? (
            <Notice tone="warning">
              {status?.state === 'rejected'
                ? 'The sign-in was rejected in Telegram.'
                : 'That sign-in request expired.'}
            </Notice>
          ) : null}
          <Button onClick={start} busy={starting}>
            {finished ? 'Start again' : 'Start sign-in'}
          </Button>
        </div>
      ) : (
        <ol className="space-y-5">
          <li className="border-t border-rule pt-4">
            <p className="font-medium">Open the bot and press Start</p>
            <a
              href={challenge.botUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-3 inline-flex min-h-10 items-center rounded-md bg-forest px-4 text-sm font-medium text-paper hover:bg-forest-deep"
            >
              Open @{challenge.botUsername}
            </a>
            <p className="mt-3 text-sm text-muted">
              On another device? Send <span className="font-semibold text-ink">/login {challenge.code}</span>{' '}
              to @{challenge.botUsername}.
            </p>
          </li>
          <li className="border-t border-rule pt-4" aria-live="polite">
            <p className="font-medium">Approve the request in Telegram</p>
            <p className="mt-1 text-sm text-ink-soft">
              {status?.state === 'awaiting_approval'
                ? `Waiting for ${status.claimedBy ?? 'you'} to tap Approve.`
                : status?.state === 'approved' || exchanging
                  ? 'Approved. Signing you in.'
                  : 'Waiting for the bot to receive your code.'}
            </p>
          </li>
        </ol>
      )}
    </div>
  )
}
