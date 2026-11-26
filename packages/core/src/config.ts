import { z } from 'zod'

const bool = z
  .string()
  .optional()
  .transform((value) => value === 'true' || value === '1')

const optionalString = z
  .string()
  .optional()
  .transform((value) => (value && value.trim().length > 0 ? value.trim() : null))

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  APP_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.string().default('info'),
  API_PORT: z.coerce.number().int().positive().default(4100),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  API_PUBLIC_URL: z.url(),
  WEB_ORIGIN: z.url(),
  GLASSES_ORIGIN: z.url(),
  CORS_EXTRA_ORIGINS: z.string().optional().default(''),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  TOKEN_HASH_PEPPER: z.string().min(32, 'TOKEN_HASH_PEPPER must be at least 32 characters'),
  TELEGRAM_BOT_TOKEN: optionalString,
  TELEGRAM_BOT_USERNAME: optionalString,
  TELEGRAM_WEBHOOK_SECRET: optionalString,
  TELEGRAM_TRANSPORT: z.enum(['webhook', 'polling', 'disabled']).default('polling'),
  AI_ENABLED: bool,
  AI_API_KEY: optionalString,
  AI_BASE_URL: z.string().default('https://openrouter.ai/api/v1'),
  AI_MODEL: optionalString,
  STT_API_KEY: optionalString,
  STT_BASE_URL: z.string().default('https://api.openai.com/v1'),
  STT_MODEL: z.string().default('gpt-4o-mini-transcribe'),
  DEMO_ENABLED: bool,
  DEMO_TENANT_TTL_HOURS: z.coerce.number().positive().default(2),
  EVENT_RETENTION_DAYS: z.coerce.number().int().min(7).max(365).default(90),
  LOG_RETENTION_DAYS: z.coerce.number().int().positive().default(14),
  JOB_LEASE_SECONDS: z.coerce.number().int().min(5).default(30),
  OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
  REALTIME_HEARTBEAT_SECONDS: z.coerce.number().int().min(2).default(10),
  PUBLIC_SITE_URL: optionalString,
  PUBLIC_REPO_URL: optionalString,
  BUILD_SHA: z.string().default('dev'),
})

export type Config = z.infer<typeof schema> & {
  telegramEnabled: boolean
  aiReady: boolean
  sttReady: boolean
  allowedOrigins: string[]
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env)
  if (!parsed.success) {
    const lines = parsed.error.issues.map((issue) => `  ${issue.path.join('.')}: ${issue.message}`)
    throw new Error(`Invalid configuration:\n${lines.join('\n')}`)
  }
  const c = parsed.data
  const telegramEnabled =
    Boolean(c.TELEGRAM_BOT_TOKEN && c.TELEGRAM_BOT_USERNAME) && c.TELEGRAM_TRANSPORT !== 'disabled'
  if (c.APP_ENV === 'production') {
    if (!telegramEnabled && c.TELEGRAM_TRANSPORT !== 'disabled')
      throw new Error(
        'Invalid configuration: TELEGRAM_BOT_TOKEN and TELEGRAM_BOT_USERNAME are required in production',
      )
    if (c.TELEGRAM_TRANSPORT === 'webhook' && !c.TELEGRAM_WEBHOOK_SECRET) {
      throw new Error('Invalid configuration: TELEGRAM_WEBHOOK_SECRET is required for webhook transport')
    }
    if (!c.API_PUBLIC_URL.startsWith('https://'))
      throw new Error('Invalid configuration: API_PUBLIC_URL must be https in production')
  }
  if (c.TELEGRAM_WEBHOOK_SECRET && !/^[A-Za-z0-9_-]{1,256}$/.test(c.TELEGRAM_WEBHOOK_SECRET)) {
    throw new Error('Invalid configuration: TELEGRAM_WEBHOOK_SECRET may only contain A-Z a-z 0-9 _ -')
  }
  const allowedOrigins = [c.WEB_ORIGIN, c.GLASSES_ORIGIN, ...c.CORS_EXTRA_ORIGINS.split(',')]
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter((o) => o.length > 0)
  return {
    ...c,
    telegramEnabled,
    aiReady: c.AI_ENABLED && Boolean(c.AI_API_KEY && c.AI_MODEL),
    sttReady: Boolean(c.STT_API_KEY),
    allowedOrigins,
  }
}
