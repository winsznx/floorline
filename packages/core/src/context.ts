import type { Database } from '@floorline/db'
import type { InputSource } from '@floorline/domain'
import type { Config } from './config'
import type { Secrets } from './crypto'

export interface Core {
  db: Database
  config: Config
  secrets: Secrets
  now: () => Date
}

export interface Actor {
  userId: string
  source: InputSource
  deviceSessionId?: string | null
}

export interface TelegramSource {
  bindingId: string
  bindingGeneration: number
  chatId: string
  messageId: string
  updateId: string
}

export function minutesFrom(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000)
}
