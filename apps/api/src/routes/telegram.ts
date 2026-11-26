import { timingSafeEqual } from 'node:crypto'
import { persistUpdate } from '@floorline/core'
import type { TgUpdate } from '@floorline/telegram'
import type { FastifyInstance } from 'fastify'
import type { ServerDeps } from '../server'

const SECRET_HEADER = 'x-telegram-bot-api-secret-token'

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

export function registerTelegramRoutes(app: FastifyInstance, { core }: ServerDeps) {
  const botId = core.config.TELEGRAM_BOT_TOKEN?.split(':')[0] ?? null

  app.post('/integrations/telegram/webhook', { bodyLimit: 256 * 1024 }, async (request, reply) => {
    if (core.config.TELEGRAM_TRANSPORT !== 'webhook' || !botId || !core.config.TELEGRAM_WEBHOOK_SECRET) {
      return reply.status(404).send()
    }
    const provided = request.headers[SECRET_HEADER]
    if (typeof provided !== 'string' || !safeEqual(provided, core.config.TELEGRAM_WEBHOOK_SECRET)) {
      request.log.warn('telegram webhook rejected: bad secret')
      return reply.status(401).send()
    }
    const body = request.body as Partial<TgUpdate> | null
    if (!body || typeof body.update_id !== 'number' || !Number.isSafeInteger(body.update_id)) {
      return reply.status(400).send()
    }
    // Acknowledge only after the update is durable; a database failure returns 503 so Telegram retries.
    try {
      await persistUpdate(core, botId, body as TgUpdate)
    } catch (error) {
      request.log.error({ err: error }, 'telegram update not persisted')
      return reply.status(503).send()
    }
    return reply.status(200).send({ ok: true })
  })
}
