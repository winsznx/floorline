'use client'

import { type FormEvent, useState } from 'react'
import useSWR, { useSWRConfig } from 'swr'
import { useEvent } from '@/components/event-context'
import { Button, Empty, Field, Input, Notice, Select, stamp } from '@/components/ui'
import { ApiError, api } from '@/lib/api'
import type { Member, Role } from '@/lib/types'

interface Invitation {
  id: string
  role: Role
  uses: number
  maxUses: number
  requiresApproval: boolean
  targeted: boolean
  expiresAt: string
  state: 'open' | 'used' | 'expired' | 'revoked'
}

interface CreatedInvitation {
  webUrl: string
  botUrl: string | null
  expiresAt: string
  maxUses: number
  requiresApproval: boolean
}

export default function MembersPage() {
  const { event, members } = useEvent()
  const { mutate } = useSWRConfig()
  const membersKey = `/v1/events/${event.id}/members`
  const { data: invitations, mutate: refreshInvites } = useSWR<Invitation[]>(
    event.viewer.canAdminister ? `/v1/events/${event.id}/invitations` : null,
  )
  const [created, setCreated] = useState<CreatedInvitation | null>(null)
  const [role, setRole] = useState<'staff' | 'coordinator'>('staff')
  const [maxUses, setMaxUses] = useState('10')
  const [hours, setHours] = useState('24')
  const [target, setTarget] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const act = async (id: string, work: () => Promise<unknown>) => {
    setBusy(id)
    setError(null)
    try {
      await work()
      await mutate(membersKey)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That did not work')
    } finally {
      setBusy(null)
    }
  }

  const invite = async (e: FormEvent) => {
    e.preventDefault()
    setBusy('invite')
    setError(null)
    try {
      setCreated(
        await api<CreatedInvitation>(`/v1/events/${event.id}/invitations`, {
          method: 'POST',
          body: {
            role,
            maxUses: Number(maxUses),
            expiresHours: Number(hours),
            targetTelegramUserId: target.trim() || null,
          },
        }),
      )
      await refreshInvites()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the invitation')
    } finally {
      setBusy(null)
    }
  }

  const pending = members.filter((m) => m.status === 'pending_approval')
  const active = members.filter((m) => m.status !== 'pending_approval' && m.status !== 'removed')
  const removed = members.filter((m) => m.status === 'removed')

  return (
    <div className="grid gap-10 lg:grid-cols-[1fr_24rem]">
      <div className="space-y-8">
        {error ? <Notice tone="danger">{error}</Notice> : null}
        {pending.length > 0 ? (
          <section className="space-y-3">
            <h2 className="text-lg font-semibold">Waiting for approval</h2>
            <p className="text-sm text-ink-soft">
              These people opened an invitation link but are not verified members of the linked group. Approve
              only people you recognise.
            </p>
            <ul className="divide-y divide-rule rounded-lg border border-rule bg-sheet">
              {pending.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <span>
                    {m.label}{' '}
                    <span className="text-muted">{m.username ? `@${m.username}` : 'no username'}</span>
                  </span>
                  <span className="flex gap-2">
                    <Button
                      busy={busy === m.id}
                      onClick={() =>
                        void act(m.id, () =>
                          api(`/v1/events/${event.id}/members/${m.id}/approve`, { method: 'POST', body: {} }),
                        )
                      }
                    >
                      Approve
                    </Button>
                    <Button
                      variant="secondary"
                      busy={busy === m.id}
                      onClick={() =>
                        void act(m.id, () =>
                          api(`/v1/events/${event.id}/members/${m.id}`, {
                            method: 'PATCH',
                            body: { status: 'removed' },
                          }),
                        )
                      }
                    >
                      Reject
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Members</h2>
          {active.length === 0 ? (
            <Empty title="No members yet">Create an invitation and share it in your event group.</Empty>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-rule bg-sheet">
              <table className="w-full min-w-[38rem] text-sm">
                <thead>
                  <tr className="border-b border-rule text-left text-muted">
                    <th scope="col" className="px-3 py-2 font-medium">
                      Name
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Code
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Role
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Glasses
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {active.map((m: Member) => (
                    <tr key={m.id} className="border-b border-rule last:border-0">
                      <td className="px-3 py-3">
                        {m.label}
                        {m.username ? <span className="block text-xs text-muted">@{m.username}</span> : null}
                      </td>
                      <td className="px-3 py-3 tabular-nums">{m.memberCode}</td>
                      <td className="px-3 py-3">
                        {event.viewer.canAdminister &&
                        m.role !== 'owner' &&
                        m.id !== event.viewer.memberId ? (
                          <>
                            <label htmlFor={`role-${m.id}`} className="sr-only">
                              Role for {m.label}
                            </label>
                            <Select
                              id={`role-${m.id}`}
                              className="w-auto"
                              value={m.role}
                              onChange={(e) =>
                                void act(m.id, () =>
                                  api(`/v1/events/${event.id}/members/${m.id}`, {
                                    method: 'PATCH',
                                    body: { role: e.target.value },
                                  }),
                                )
                              }
                            >
                              <option value="staff">Staff</option>
                              <option value="coordinator">Coordinator</option>
                            </Select>
                          </>
                        ) : (
                          <span className="capitalize">{m.role}</span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-muted">
                        {m.pairedDevices ? `${m.pairedDevices} paired` : 'Not paired'}
                      </td>
                      <td className="px-3 py-3 text-right">
                        {event.viewer.canAdminister &&
                        m.role !== 'owner' &&
                        m.id !== event.viewer.memberId ? (
                          <Button
                            variant="quiet"
                            busy={busy === m.id}
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Remove ${m.label}? Their open tasks become unassigned and their glasses are signed out.`,
                                )
                              ) {
                                void act(m.id, () =>
                                  api(`/v1/events/${event.id}/members/${m.id}`, {
                                    method: 'PATCH',
                                    body: { status: 'removed' },
                                  }),
                                )
                              }
                            }}
                          >
                            Remove
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {removed.length > 0 ? (
            <p className="text-sm text-muted">Removed: {removed.map((m) => m.label).join(', ')}</p>
          ) : null}
        </section>
      </div>

      {event.viewer.canAdminister ? (
        <aside className="space-y-6">
          <section className="space-y-4">
            <h2 className="text-lg font-semibold">Invite people</h2>
            <form onSubmit={invite} className="space-y-3">
              <Field label="Role">
                {(id) => (
                  <Select
                    id={id}
                    value={role}
                    onChange={(e) => setRole(e.target.value as 'staff' | 'coordinator')}
                  >
                    <option value="staff">Staff</option>
                    <option value="coordinator">Coordinator</option>
                  </Select>
                )}
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Uses">
                  {(id) => (
                    <Input
                      id={id}
                      type="number"
                      min={1}
                      max={200}
                      value={maxUses}
                      onChange={(e) => setMaxUses(e.target.value)}
                    />
                  )}
                </Field>
                <Field label="Valid for (hours)">
                  {(id) => (
                    <Input
                      id={id}
                      type="number"
                      min={1}
                      max={336}
                      value={hours}
                      onChange={(e) => setHours(e.target.value)}
                    />
                  )}
                </Field>
              </div>
              <Field
                label="Telegram user id (optional)"
                hint="Locks the link to one numeric Telegram id and skips approval."
              >
                {(id, d) => (
                  <Input
                    id={id}
                    aria-describedby={d}
                    inputMode="numeric"
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                  />
                )}
              </Field>
              <Button type="submit" busy={busy === 'invite'}>
                Create invitation
              </Button>
            </form>
            {created ? (
              <div className="space-y-2 rounded-lg border border-forest/30 bg-forest-wash p-3 text-sm">
                <p className="font-medium">Share this link in your group</p>
                {created.botUrl ? (
                  <p className="break-all">
                    Join in Telegram:{' '}
                    <a href={created.botUrl} className="text-forest underline">
                      {created.botUrl}
                    </a>
                  </p>
                ) : null}
                <p className="break-all">
                  Or on the web:{' '}
                  <a href={created.webUrl} className="text-forest underline">
                    {created.webUrl}
                  </a>
                </p>
                <p className="text-xs text-muted">
                  {created.maxUses} use{created.maxUses === 1 ? '' : 's'}, expires{' '}
                  {stamp(created.expiresAt, event.timezone)}.{' '}
                  {created.requiresApproval
                    ? 'People not verified in the linked group wait for approval.'
                    : 'No approval needed.'}
                </p>
              </div>
            ) : null}
          </section>
          {invitations?.length ? (
            <section className="space-y-2">
              <h3 className="font-semibold">Invitations</h3>
              <ul className="divide-y divide-rule text-sm">
                {invitations.map((inv) => (
                  <li key={inv.id} className="flex items-center justify-between gap-2 py-2">
                    <span>
                      {inv.role === 'coordinator' ? 'Coordinator' : 'Staff'}, {inv.uses}/{inv.maxUses} used{' '}
                      <span className="text-muted">({inv.state})</span>
                    </span>
                    {inv.state === 'open' ? (
                      <Button
                        variant="quiet"
                        className="min-h-8 px-2"
                        onClick={() =>
                          void act(inv.id, async () => {
                            await api(`/v1/events/${event.id}/invitations/${inv.id}`, { method: 'DELETE' })
                            await refreshInvites()
                          })
                        }
                      >
                        Revoke
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </aside>
      ) : null}
    </div>
  )
}
