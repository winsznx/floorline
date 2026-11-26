import { describe, expect, it } from 'vitest'
import { signInitData, validateInitData } from './init-data'

const TOKEN = '123456:AAAbbbCCCdddEEEfffGGGhhhIIIjjjKKKlll'
const NOW = 1_800_000_000
const user = JSON.stringify({ id: 42, is_bot: false, first_name: 'Ada', username: 'ada' })

describe('validateInitData', () => {
  it('accepts data signed with the bot token', () => {
    // #given
    const raw = signInitData({ auth_date: String(NOW - 10), user, query_id: 'q1' }, TOKEN)
    // #when
    const result = validateInitData(raw, TOKEN, NOW)
    // #then
    expect(result).toMatchObject({ ok: true, data: { user: { id: 42 }, authDate: NOW - 10 } })
  })

  it('rejects data signed with another token', () => {
    const raw = signInitData({ auth_date: String(NOW), user }, '999:ZZZbbbCCCdddEEEfffGGGhhhIIIjjjKKKlll')
    expect(validateInitData(raw, TOKEN, NOW)).toEqual({ ok: false, reason: 'signature mismatch' })
  })

  it('rejects a tampered user field', () => {
    const raw = signInitData({ auth_date: String(NOW), user }, TOKEN).replace('Ada', 'Eve')
    expect(validateInitData(raw, TOKEN, NOW).ok).toBe(false)
  })

  it('rejects stale data', () => {
    const raw = signInitData({ auth_date: String(NOW - 7200), user }, TOKEN)
    expect(validateInitData(raw, TOKEN, NOW)).toEqual({ ok: false, reason: 'init data expired' })
  })

  it('accepts data where the signature field is outside the hash', () => {
    const params = new URLSearchParams(signInitData({ auth_date: String(NOW), user }, TOKEN))
    params.set('signature', 'abc')
    expect(validateInitData(params.toString(), TOKEN, NOW).ok).toBe(true)
  })
})
