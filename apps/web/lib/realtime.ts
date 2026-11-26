'use client'

import { useEffect, useState } from 'react'
import { useSWRConfig } from 'swr'
import { api } from './api'

const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4100').replace(/\/$/, '')

export type RealtimeState = 'connecting' | 'live' | 'offline'

/**
 * Subscribes to change hints for one event and revalidates every cached request under that event. The hint carries
 * no content; the authoritative data always comes from REST.
 */
export function useEventRealtime(eventId: string | null): RealtimeState {
  const { mutate } = useSWRConfig()
  const [state, setState] = useState<RealtimeState>('connecting')

  useEffect(() => {
    if (!eventId) return
    let socket: WebSocket | null = null
    let retry = 0
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const revalidate = () =>
      void mutate((key) => typeof key === 'string' && key.includes(`/events/${eventId}`))

    const connect = async () => {
      try {
        const { ticket } = await api<{ ticket: string }>('/v1/realtime/tickets', {
          method: 'POST',
          body: { eventId },
        })
        if (stopped) return
        socket = new WebSocket(
          `${API_URL.replace(/^http/, 'ws')}/v1/realtime?ticket=${encodeURIComponent(ticket)}`,
        )
        socket.onopen = () => {
          retry = 0
          setState('live')
          revalidate()
        }
        socket.onmessage = (message) => {
          const data = JSON.parse(String(message.data)) as { type: string }
          if (
            data.type === 'task.changed' ||
            data.type === 'event.changed' ||
            data.type === 'resync' ||
            data.type === 'access_revoked'
          )
            revalidate()
        }
        socket.onclose = () => {
          if (stopped) return
          setState('offline')
          schedule()
        }
      } catch {
        if (stopped) return
        setState('offline')
        schedule()
      }
    }
    const schedule = () => {
      const wait = Math.min(15_000, 1000 * 2 ** retry) + Math.random() * 400
      retry += 1
      timer = setTimeout(() => void connect(), wait)
    }
    void connect()
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
      if (socket) {
        socket.onclose = null
        socket.close()
      }
    }
  }, [eventId, mutate])

  return state
}
