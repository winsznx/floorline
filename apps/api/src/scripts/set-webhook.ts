import { loadConfig } from '@floorline/core'
import { ALLOWED_UPDATES, TelegramClient } from '@floorline/telegram'

/** Operator script: points the bot at this API's webhook (or removes it with --delete) and prints the resulting state. */
const config = loadConfig()
if (!config.TELEGRAM_BOT_TOKEN || !config.TELEGRAM_WEBHOOK_SECRET) {
  console.error('TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET are required')
  process.exit(1)
}
const telegram = new TelegramClient({ token: config.TELEGRAM_BOT_TOKEN })
if (process.argv.includes('--delete')) {
  await telegram.deleteWebhook(false)
  console.log('webhook removed; pending updates kept')
} else {
  const url = `${config.API_PUBLIC_URL.replace(/\/$/, '')}/integrations/telegram/webhook`
  await telegram.setWebhook({
    url,
    secret_token: config.TELEGRAM_WEBHOOK_SECRET,
    allowed_updates: ALLOWED_UPDATES,
    max_connections: 10,
  })
  console.log(`webhook set to ${url}`)
}
const info = await telegram.getWebhookInfo()
console.log(
  JSON.stringify({
    url: info.url,
    pending: info.pending_update_count,
    lastError: info.last_error_message ?? null,
  }),
)
