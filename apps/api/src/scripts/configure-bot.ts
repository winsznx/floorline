import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '@floorline/core'
import { TelegramClient } from '@floorline/telegram'

/**
 * Operator script: sets the bot's public profile, command menus and the menu button that opens the Mini App.
 * Safe to re-run. Usage: pnpm --filter @floorline/api configure-bot [--photo]
 */
const config = loadConfig()
if (!config.TELEGRAM_BOT_TOKEN) {
  console.error('TELEGRAM_BOT_TOKEN is required')
  process.exit(1)
}
const telegram = new TelegramClient({ token: config.TELEGRAM_BOT_TOKEN })
const web = (process.env.PUBLIC_SITE_URL || config.WEB_ORIGIN).replace(/\/$/, '')

const PRIVATE_COMMANDS = [
  { command: 'mytasks', description: 'Your open tasks' },
  { command: 'login', description: 'Sign in to the web console with a code' },
  { command: 'help', description: 'How Floorline works' },
]

const GROUP_COMMANDS = [
  { command: 'assign', description: 'Assign: to=@handle; action=...; location=...; due=HH:mm' },
  { command: 'revise', description: 'Change a task: FL-0001 v1; location=Room B' },
  { command: 'accept', description: 'Accept the exact version: FL-0001 v2' },
  { command: 'decline', description: 'Decline or hand back: FL-0001 v2; reason=...' },
  { command: 'progress', description: 'Post an update: FL-0001 v2; note=...' },
  { command: 'complete', description: 'Mark complete (self-reported): FL-0001 v2' },
  { command: 'handoff', description: 'Offer to someone else: FL-0001 v2; to=@handle' },
  { command: 'reissue', description: 'Send a declined task again: FL-0001 v2' },
  { command: 'cancel', description: 'Cancel a task: FL-0001 v2; reason=...' },
  { command: 'status', description: 'Who accepted which version: FL-0001' },
  { command: 'mytasks', description: 'Your open tasks, sent privately' },
  { command: 'help', description: 'Command reference' },
]

async function step(label: string, run: () => Promise<unknown>) {
  try {
    await run()
    console.log(`ok   ${label}`)
  } catch (error) {
    console.log(`fail ${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

await step('name', () => telegram.call('setMyName', { name: 'Floorline' }))
await step('short description', () =>
  telegram.call('setMyShortDescription', {
    short_description:
      'Event instructions that change, confirmed version by version. Works with Even G2 glasses.',
  }),
)
await step('description', () =>
  telegram.call('setMyDescription', {
    description: [
      'Floorline keeps your event team in this chat while assignments change.',
      '',
      'Coordinators assign and revise work in the event group. Staff accept the exact version here or on Even G2 glasses. When a room or time changes, the old yes stops counting and they confirm the new version.',
      '',
      `Set up an event at ${web}. In groups the bot only reads commands addressed to it.`,
    ].join('\n'),
  }),
)
await step('private commands', () => telegram.setMyCommands(PRIVATE_COMMANDS, { type: 'all_private_chats' }))
await step('group commands', () => telegram.setMyCommands(GROUP_COMMANDS, { type: 'all_group_chats' }))
await step('menu button', () =>
  telegram.setChatMenuButton({
    menu_button: { type: 'web_app', text: 'Open Floorline', web_app: { url: `${web}/tg` } },
  }),
)

if (process.argv.includes('--photo')) {
  await step('profile photo', async () => {
    const file = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '..',
      '..',
      'assets',
      'bot-avatar.png',
    )
    const form = new FormData()
    form.append('photo', JSON.stringify({ type: 'static', photo: 'attach://avatar' }))
    form.append(
      'avatar',
      new Blob([new Uint8Array(await readFile(file))], { type: 'image/png' }),
      'avatar.png',
    )
    const res = await fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/setMyProfilePhoto`, {
      method: 'POST',
      body: form,
    })
    const body = (await res.json()) as { ok: boolean; description?: string }
    if (!body.ok) throw new Error(body.description ?? 'failed')
  })
}

const me = await telegram.getMe()
console.log(`configured @${me.username}`)
