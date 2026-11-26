import { createHmac, timingSafeEqual } from 'node:crypto'
import type { TgUser } from './types'

export interface ValidatedInitData {
  user: TgUser
  authDate: number
  startParam: string | null
  chatInstance: string | null
}

export type InitDataResult = { ok: true; data: ValidatedInitData } | { ok: false; reason: string }

function hmac(key: string | Buffer, message: string): Buffer {
  return createHmac('sha256', key).update(message).digest()
}

function checkString(params: URLSearchParams, exclude: readonly string[]): string {
  return [...params.entries()]
    .filter(([key]) => !exclude.includes(key))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n')
}

/**
 * Validates Telegram.WebApp.initData with the bot token, per core.telegram.org/bots/webapps:
 * secret = HMAC_SHA256(key="WebAppData", msg=bot_token); hash = hex(HMAC_SHA256(secret, data_check_string)).
 * The docs define data_check_string over every field except `hash`; clients that also add the Ed25519 `signature`
 * field are covered by accepting the check string with `signature` removed as well.
 */
export function validateInitData(
  raw: string,
  botToken: string,
  nowSeconds: number,
  maxAgeSeconds = 3600,
): InitDataResult {
  if (raw.length === 0 || raw.length > 8192) return { ok: false, reason: 'missing init data' }
  const params = new URLSearchParams(raw)
  const hash = params.get('hash')
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) return { ok: false, reason: 'missing hash' }
  const secret = hmac('WebAppData', botToken)
  const expected = Buffer.from(hash, 'hex')
  const matches = [['hash'], ['hash', 'signature']].some((exclude) => {
    const actual = hmac(secret, checkString(params, exclude))
    return actual.length === expected.length && timingSafeEqual(actual, expected)
  })
  if (!matches) return { ok: false, reason: 'signature mismatch' }
  const authDate = Number(params.get('auth_date'))
  if (!Number.isFinite(authDate) || authDate <= 0) return { ok: false, reason: 'missing auth_date' }
  if (nowSeconds - authDate > maxAgeSeconds) return { ok: false, reason: 'init data expired' }
  const userRaw = params.get('user')
  if (!userRaw) return { ok: false, reason: 'missing user' }
  let user: TgUser
  try {
    user = JSON.parse(userRaw) as TgUser
  } catch {
    return { ok: false, reason: 'unreadable user' }
  }
  if (typeof user.id !== 'number' || typeof user.first_name !== 'string')
    return { ok: false, reason: 'invalid user' }
  return {
    ok: true,
    data: {
      user,
      authDate,
      startParam: params.get('start_param'),
      chatInstance: params.get('chat_instance'),
    },
  }
}

/** Builds signed init data the way Telegram does. Used only by tests and local tooling. */
export function signInitData(fields: Record<string, string>, botToken: string): string {
  const params = new URLSearchParams(fields)
  const secret = hmac('WebAppData', botToken)
  params.set('hash', hmac(secret, checkString(params, ['hash'])).toString('hex'))
  return params.toString()
}
