import { schema } from '@floorline/db'
import { sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import type { ServerDeps } from '../server'

const WORKER_STALE_MS = 30_000

export function registerHealthRoutes(app: FastifyInstance, { core, realtime }: ServerDeps) {
  app.get('/health/live', async () => ({ status: 'ok' }))

  app.get('/health/ready', async (_request, reply) => {
    const checks: Record<string, 'ok' | 'down' | 'stale' | 'off'> = {
      database: 'down',
      realtime: 'down',
      worker: 'down',
    }
    try {
      await core.db.execute(sql`select 1`)
      checks.database = 'ok'
      const [beat] = await core.db
        .select()
        .from(schema.serviceHeartbeats)
        .where(sql`${schema.serviceHeartbeats.name} = 'worker'`)
      checks.worker = !beat ? 'down' : Date.now() - beat.beatAt.getTime() < WORKER_STALE_MS ? 'ok' : 'stale'
    } catch {
      checks.database = 'down'
    }
    checks.realtime = realtime.listening ? 'ok' : 'down'
    const ready = checks.database === 'ok' && checks.realtime === 'ok'
    return reply
      .status(ready ? 200 : 503)
      .send({ status: ready ? (checks.worker === 'ok' ? 'ok' : 'degraded') : 'down', checks })
  })

  app.get('/v1/version', async () => ({
    data: {
      build: core.config.BUILD_SHA,
      environment: core.config.APP_ENV,
      features: {
        telegram: core.config.telegramEnabled,
        telegramTransport: core.config.TELEGRAM_TRANSPORT,
        botUsername: core.config.TELEGRAM_BOT_USERNAME,
        naturalLanguage: core.config.aiReady,
        voice: core.config.sttReady,
        demo: core.config.DEMO_ENABLED,
      },
    },
  }))
}
