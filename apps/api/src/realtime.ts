import { type Core, NOTIFY_CHANNEL, randomToken, resolveEventAccess } from '@floorline/core'
import { DomainError } from '@floorline/domain'
import type { FastifyInstance } from 'fastify'
import pg from 'pg'
import type { WebSocket } from 'ws'
import { z } from 'zod'
import { parse, requireEventScope, uuid } from './http'

interface Notice {
  eventId: string
  sequence: number
  taskId: string | null
  revision: number | null
  type: string
  audience: string[] | null
}

interface Subscriber {
  socket: WebSocket
  userId: string
  eventId: string
  canAdminister: boolean
}

const TICKET_TTL_MS = 60_000

/**
 * Pushes compact change hints. Clients always fetch authorised state over REST; a missed hint is recovered by
 * `/sync`, so the socket is never the source of truth.
 */
export class Realtime {
  private client: pg.Client | null = null
  private readonly subscribers = new Set<Subscriber>()
  private readonly usedTickets = new Map<string, number>()
  private heartbeat: NodeJS.Timeout | null = null
  private stopped = false

  constructor(
    private readonly core: Core,
    private readonly databaseUrl: string,
    private readonly log: (msg: string, fields?: Record<string, unknown>) => void,
  ) {}

  async start(): Promise<void> {
    await this.connect()
    this.heartbeat = setInterval(() => this.ping(), this.core.config.REALTIME_HEARTBEAT_SECONDS * 1000)
  }

  private async connect(): Promise<void> {
    const client = new pg.Client({
      connectionString: this.databaseUrl,
      application_name: 'floorline-realtime',
    })
    client.on('notification', (msg) => {
      if (msg.channel !== NOTIFY_CHANNEL || !msg.payload) return
      try {
        void this.dispatch(JSON.parse(msg.payload) as Notice)
      } catch (error) {
        this.log('bad notification', { error: String(error) })
      }
    })
    client.on('error', (error) => {
      this.log('realtime listener error', { error: error.message })
      void this.reconnect()
    })
    await client.connect()
    await client.query(`LISTEN ${NOTIFY_CHANNEL}`)
    this.client = client
  }

  private async reconnect(): Promise<void> {
    if (this.stopped) return
    try {
      await this.client?.end()
    } catch {
      this.log('realtime listener close failed')
    }
    this.client = null
    for (const sub of this.subscribers) this.send(sub, { type: 'resync' })
    setTimeout(() => {
      this.connect().catch((error: unknown) => {
        this.log('realtime reconnect failed', { error: String(error) })
        void this.reconnect()
      })
    }, 2000)
  }

  get listening(): boolean {
    return this.client !== null
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (this.heartbeat) clearInterval(this.heartbeat)
    for (const sub of this.subscribers) sub.socket.close(1001, 'server shutting down')
    await this.client?.end()
  }

  issueTicket(userId: string, eventId: string): string {
    const expires = Date.now() + TICKET_TTL_MS
    const payload = `rt1.${userId}.${eventId}.${expires}.${randomToken(9)}`
    return `${payload}.${this.core.secrets.sign(payload)}`
  }

  private redeemTicket(ticket: string): { userId: string; eventId: string } | null {
    const parts = ticket.split('.')
    if (parts.length !== 6 || parts[0] !== 'rt1') return null
    const payload = parts.slice(0, 5).join('.')
    if (!this.core.secrets.verifySignature(payload, parts[5]!)) return null
    const expires = Number(parts[3])
    if (!Number.isFinite(expires) || expires < Date.now()) return null
    if (this.usedTickets.has(payload)) return null
    this.usedTickets.set(payload, expires)
    for (const [key, exp] of this.usedTickets) if (exp < Date.now()) this.usedTickets.delete(key)
    return { userId: parts[1]!, eventId: parts[2]! }
  }

  private send(sub: Subscriber, message: Record<string, unknown>): void {
    if (sub.socket.readyState === sub.socket.OPEN) sub.socket.send(JSON.stringify(message))
  }

  private ping(): void {
    for (const sub of this.subscribers) this.send(sub, { type: 'heartbeat', at: new Date().toISOString() })
  }

  private async dispatch(notice: Notice): Promise<void> {
    for (const sub of this.subscribers) {
      if (sub.eventId !== notice.eventId) continue
      const concernsViewer = (notice.audience ?? []).includes(sub.userId)
      if (notice.type.startsWith('member.') && concernsViewer) {
        try {
          const access = await resolveEventAccess(this.core.db, sub.eventId, sub.userId)
          sub.canAdminister = access.canAdminister
        } catch {
          this.send(sub, { type: 'access_revoked' })
          sub.socket.close(4403, 'access revoked')
          continue
        }
      }
      const visible = sub.canAdminister || concernsViewer || notice.type.startsWith('event.')
      if (!visible) {
        this.send(sub, { type: 'watermark', eventId: notice.eventId, sequence: notice.sequence })
        continue
      }
      this.send(sub, {
        type: notice.type.startsWith('event.') ? 'event.changed' : 'task.changed',
        change: notice.type,
        eventId: notice.eventId,
        sequence: notice.sequence,
        taskId: notice.taskId,
        revision: notice.revision,
      })
    }
  }

  register(app: FastifyInstance): void {
    app.post('/v1/realtime/tickets', async (request) => {
      const body = parse(z.object({ eventId: uuid }), request.body)
      const principal = requireEventScope(request, body.eventId)
      await resolveEventAccess(this.core.db, body.eventId, principal.userId)
      return {
        data: {
          ticket: this.issueTicket(principal.userId, body.eventId),
          expiresInSeconds: TICKET_TTL_MS / 1000,
        },
      }
    })

    app.get('/v1/realtime', { websocket: true }, (socket, request) => {
      const origin = request.headers.origin
      if (origin && !this.core.config.allowedOrigins.includes(origin.replace(/\/$/, ''))) {
        socket.close(4403, 'origin not allowed')
        return
      }
      const ticket = (request.query as { ticket?: string }).ticket ?? ''
      const claims = this.redeemTicket(ticket)
      if (!claims) {
        socket.close(4401, 'invalid ticket')
        return
      }
      resolveEventAccess(this.core.db, claims.eventId, claims.userId)
        .then((access) => {
          const sub: Subscriber = {
            socket,
            userId: claims.userId,
            eventId: claims.eventId,
            canAdminister: access.canAdminister,
          }
          this.subscribers.add(sub)
          this.send(sub, { type: 'hello', eventId: claims.eventId })
          socket.on('close', () => this.subscribers.delete(sub))
          socket.on('message', () => undefined)
        })
        .catch((error: unknown) => {
          socket.close(4403, error instanceof DomainError ? error.code : 'forbidden')
        })
    })
  }
}
