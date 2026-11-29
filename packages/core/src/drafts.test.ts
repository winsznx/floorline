import { describe, expect, it } from 'vitest'
import { clockTime, resolveExtraction } from './drafts'

describe('clockTime', () => {
  it('extracts the clock time from a phrase', () => {
    expect(clockTime('by 14:20')).toBe('14:20')
    expect(clockTime('at 9.05')).toBe('09:05')
  })

  it('leaves ISO timestamps and words untouched', () => {
    expect(clockTime('soon')).toBe('soon')
    expect(clockTime('2026-11-30T09:00+01:00')).toBe('2026-11-30T09:00+01:00')
  })
})

describe('resolveExtraction', () => {
  it('resolves "by 14:20" in the event zone without asking for clarification', () => {
    // #given
    const extraction = {
      intent: 'create' as const,
      fields: {
        action: 'Take the next speaker',
        location: 'Room A',
        dueText: 'by 14:20',
        priority: null,
        note: null,
      },
      explicitClears: [],
      ambiguities: [],
      sourceSpans: [],
    }
    // #when
    const result = resolveExtraction(extraction, 'Africa/Lagos', Date.parse('2026-11-29T08:00:00Z'), false)
    // #then
    expect(result).toMatchObject({
      ambiguities: [],
      fields: { dueAt: '2026-11-29T13:20:00.000Z', location: 'Room A' },
    })
  })
})
