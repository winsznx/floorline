'use client'

import useSWR from 'swr'
import { ConsoleFrame, useMe } from '@/components/console'
import { Button, Empty, Loading } from '@/components/ui'
import { api } from '@/lib/api'

interface Device {
  id: string
  label: string
  eventName: string
  pairedAt: string
  lastSeenAt: string | null
  revokedAt: string | null
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : 'never')

export default function AccountPage() {
  const { data: me } = useMe()
  const { data: devices, mutate } = useSWR<Device[]>('/v1/devices')
  return (
    <ConsoleFrame>
      <div className="max-w-2xl space-y-10">
        <section className="space-y-2">
          <h1 className="display text-[2.2rem]">Account</h1>
          {me ? (
            <p className="text-ink-soft">
              Signed in as {me.user.label}
              {me.user.username ? ` (@${me.user.username})` : ''} through Telegram.
            </p>
          ) : null}
        </section>
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Paired glasses</h2>
          {!devices ? (
            <Loading />
          ) : devices.length === 0 ? (
            <Empty title="No glasses paired">
              Open Floorline on G2 or in the simulator to get a pairing code.
            </Empty>
          ) : (
            <ul className="divide-y divide-rule rounded-lg border border-rule bg-sheet">
              {devices.map((d) => (
                <li
                  key={d.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
                >
                  <span>
                    <span className="font-medium">{d.label}</span> for {d.eventName}
                    <span className="block text-xs text-muted">
                      Paired {when(d.pairedAt)}, last seen {when(d.lastSeenAt)}
                    </span>
                  </span>
                  {d.revokedAt ? (
                    <span className="text-muted">Signed out</span>
                  ) : (
                    <Button
                      variant="secondary"
                      onClick={async () => {
                        await api(`/v1/devices/${d.id}`, { method: 'DELETE' })
                        await mutate()
                      }}
                    >
                      Sign out these glasses
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="space-y-2 text-sm text-ink-soft">
          <h2 className="text-lg font-semibold text-ink">Your data</h2>
          <p>
            To export or delete your data, ask the owner of your organisation or open an issue on the project
            repository. Telegram messages already posted in your group stay in Telegram.
          </p>
        </section>
      </div>
    </ConsoleFrame>
  )
}
