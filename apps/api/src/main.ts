import { type Core, loadConfig, Secrets } from '@floorline/core'
import { createDatabase } from '@floorline/db'
import pino from 'pino'
import { Realtime } from './realtime'
import { buildServer } from './server'

const config = loadConfig()
const logger = pino({
  level: config.LOG_LEVEL,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-telegram-bot-api-secret-token"]',
    ],
    remove: true,
  },
})
const handle = createDatabase(config.DATABASE_URL, { max: 15, applicationName: 'floorline-api' })
const core: Core = {
  db: handle.db,
  config,
  secrets: new Secrets(config.TOKEN_HASH_PEPPER, config.SESSION_SECRET),
  now: () => new Date(),
}
const realtime = new Realtime(core, config.DATABASE_URL, (msg, fields) => logger.warn(fields ?? {}, msg))
await realtime.start()
const app = await buildServer({
  core,
  realtime,
  logger: {
    level: config.LOG_LEVEL,
    redact: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-telegram-bot-api-secret-token"]',
    ],
  },
})

const shutdown = async (signal: string) => {
  logger.info({ signal }, 'shutting down')
  await app.close()
  await realtime.stop()
  await handle.close()
  process.exit(0)
}
process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))

await app.listen({ port: config.API_PORT, host: '0.0.0.0' })
logger.info(
  { port: config.API_PORT, build: config.BUILD_SHA, telegram: config.TELEGRAM_TRANSPORT },
  'api listening',
)
