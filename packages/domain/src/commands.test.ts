import { describe, expect, it } from 'vitest'
import { parseCommand } from './commands'

const BOT = 'floorline_bot'

function parsed(text: string) {
  const result = parseCommand(text, BOT)
  if (!result?.ok) throw new Error(`expected ok parse for ${text}: ${JSON.stringify(result)}`)
  return result.command
}

describe('parseCommand', () => {
  it('ignores messages that are not commands', () => {
    expect(parseCommand('Take the next speaker to Room A', BOT)).toBeNull()
  })

  it('ignores commands addressed to another bot', () => {
    expect(parseCommand('/assign@other_bot to=@a; action=x', BOT)).toBeNull()
  })

  it('parses a structured assignment addressed to this bot', () => {
    expect(
      parsed('/assign@floorline_bot to=@liaison; action=Escort next speaker; location=Room A; due=14:20'),
    ).toEqual({
      kind: 'assign',
      to: 'liaison',
      fields: { action: 'Escort next speaker', location: 'Room A', due: '14:20' },
      text: null,
    })
  })

  it('treats the command name case-insensitively', () => {
    expect(parsed('/ASSIGN@Floorline_Bot to=@liaison; action=Go').kind).toBe('assign')
  })

  it('parses a natural-language assignment as text', () => {
    expect(parsed('/assign to=@liaison; text=Take the next speaker to Room A by 14:20')).toMatchObject({
      kind: 'assign',
      text: 'Take the next speaker to Room A by 14:20',
    })
  })

  it('rejects mixing text= with structured fields', () => {
    const result = parseCommand('/assign to=@a; text=go; location=Room A', BOT)
    expect(result).toMatchObject({ ok: false })
  })

  it('requires an action or text on assign', () => {
    expect(parseCommand('/assign to=@a; location=Room A', BOT)).toMatchObject({ ok: false })
  })

  it('parses a revision against an exact revision', () => {
    expect(parsed('/revise FL-0042 v1; location=Room B')).toEqual({
      kind: 'revise',
      taskNumber: 42,
      expectedRevision: 1,
      fields: { location: 'Room B' },
    })
  })

  it('supports clearing optional fields with none', () => {
    expect(parsed('/revise FL-7 v3; due=none; note=none')).toMatchObject({
      fields: { due: null, note: null },
    })
  })

  it('refuses to clear the action', () => {
    expect(parseCommand('/revise FL-7 v3; action=none', BOT)).toMatchObject({ ok: false })
  })

  it('requires the revision on write commands', () => {
    const result = parseCommand('/accept FL-0042', BOT)
    expect(result).toMatchObject({ ok: false })
    if (result && !result.ok) expect(result.error).toMatch(/revision/)
  })

  it('rejects unknown and duplicate keys', () => {
    expect(parseCommand('/revise FL-1 v1; room=B', BOT)).toMatchObject({ ok: false })
    expect(parseCommand('/revise FL-1 v1; location=A; location=B', BOT)).toMatchObject({ ok: false })
  })

  it('rejects an invalid priority', () => {
    expect(parseCommand('/revise FL-1 v1; priority=urgent', BOT)).toMatchObject({ ok: false })
  })

  it('parses staff actions with optional notes', () => {
    expect(parsed('/accept FL-0042 v2')).toEqual({ kind: 'accept', taskNumber: 42, expectedRevision: 2 })
    expect(parsed('/decline FL-0042 v2; reason=Already occupied')).toMatchObject({
      reason: 'Already occupied',
    })
    expect(parsed('/complete FL-0042 v2')).toMatchObject({ note: null })
    expect(parseCommand('/progress FL-0042 v2', BOT)).toMatchObject({ ok: false })
  })

  it('parses connect and login codes', () => {
    expect(parsed('/floorline_connect@floorline_bot abcd-1234')).toEqual({
      kind: 'connect',
      code: 'ABCD-1234',
    })
    expect(parsed('/login K7Q2M9XD')).toEqual({ kind: 'login', code: 'K7Q2M9XD' })
  })

  it('answers unknown commands with help', () => {
    expect(parseCommand('/dance', BOT)).toMatchObject({ ok: false })
  })

  it('accepts member codes as recipients', () => {
    expect(parsed('/handoff FL-3 v2; to=M12')).toMatchObject({ to: 'M12' })
  })
})
