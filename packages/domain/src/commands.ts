import { PRIORITIES, type Priority, parseTaskReference } from './model'

export interface InstructionFieldInput {
  action?: string
  location?: string | null
  due?: string | null
  priority?: Priority
  note?: string | null
}

export type ParsedCommand =
  | { kind: 'start'; payload: string | null }
  | { kind: 'help' }
  | { kind: 'login'; code: string }
  | { kind: 'connect'; code: string }
  | { kind: 'assign'; to: string; fields: InstructionFieldInput; text: string | null }
  | { kind: 'revise'; taskNumber: number; expectedRevision: number; fields: InstructionFieldInput }
  | { kind: 'cancel'; taskNumber: number; expectedRevision: number; reason: string }
  | { kind: 'reissue'; taskNumber: number; expectedRevision: number; to: string | null }
  | { kind: 'handoff'; taskNumber: number; expectedRevision: number; to: string }
  | { kind: 'status'; taskNumber: number }
  | { kind: 'mytasks' }
  | { kind: 'accept'; taskNumber: number; expectedRevision: number }
  | { kind: 'decline'; taskNumber: number; expectedRevision: number; reason: string | null }
  | { kind: 'progress'; taskNumber: number; expectedRevision: number; note: string }
  | { kind: 'complete'; taskNumber: number; expectedRevision: number; note: string | null }

export type CommandParse =
  | { ok: true; command: ParsedCommand }
  | { ok: false; error: string; usage: string }
  | null

export const COMMAND_USAGE: Record<string, string> = {
  start: '/start',
  help: '/help',
  login: '/login CODE',
  floorline_connect: '/floorline_connect CODE',
  assign: '/assign to=@handle; action=Escort next speaker; location=Room A; due=14:20',
  revise: '/revise FL-0042 v1; location=Room B',
  cancel: '/cancel FL-0042 v2; reason=Session cancelled',
  reissue: '/reissue FL-0042 v2; to=@runner',
  handoff: '/handoff FL-0042 v2; to=@runner',
  status: '/status FL-0042',
  mytasks: '/mytasks',
  accept: '/accept FL-0042 v2',
  decline: '/decline FL-0042 v2; reason=Already occupied',
  progress: '/progress FL-0042 v2; note=Speaker at registration',
  complete: '/complete FL-0042 v2; note=Speaker delivered',
}

const INSTRUCTION_KEYS = ['action', 'location', 'due', 'priority', 'note'] as const
const CLEARABLE = new Set(['location', 'due', 'note'])

class CommandError extends Error {}

function fail(message: string): never {
  throw new CommandError(message)
}

function splitArgs(rest: string): string[] {
  return rest
    .split(';')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
}

function parsePairs(segments: string[], allowed: readonly string[]): Map<string, string> {
  const pairs = new Map<string, string>()
  for (const segment of segments) {
    const eq = segment.indexOf('=')
    if (eq <= 0) fail(`Expected key=value, got "${segment}"`)
    const key = segment.slice(0, eq).trim().toLowerCase()
    const value = segment.slice(eq + 1).trim()
    if (!allowed.includes(key)) fail(`Unknown field "${key}". Allowed: ${allowed.join(', ')}`)
    if (pairs.has(key)) fail(`Field "${key}" appears twice`)
    if (value.length === 0) fail(`Field "${key}" is empty. Use ${key}=none to clear it`)
    pairs.set(key, value)
  }
  return pairs
}

function instructionFields(pairs: Map<string, string>): InstructionFieldInput {
  const fields: InstructionFieldInput = {}
  for (const key of INSTRUCTION_KEYS) {
    const value = pairs.get(key)
    if (value === undefined) continue
    const isNone = value.toLowerCase() === 'none'
    if (isNone && !CLEARABLE.has(key)) fail(`${key} cannot be cleared`)
    switch (key) {
      case 'action':
        fields.action = value
        break
      case 'location':
        fields.location = isNone ? null : value
        break
      case 'due':
        fields.due = isNone ? null : value
        break
      case 'note':
        fields.note = isNone ? null : value
        break
      case 'priority': {
        const p = value.toLowerCase()
        if (!(PRIORITIES as readonly string[]).includes(p)) fail('priority must be normal or high')
        fields.priority = p as Priority
        break
      }
    }
  }
  return fields
}

function parseRef(
  segment: string | undefined,
  requireRevision: true,
): { taskNumber: number; revision: number }
function parseRef(segment: string | undefined, requireRevision: false): { taskNumber: number; revision: null }
function parseRef(
  segment: string | undefined,
  requireRevision: boolean,
): { taskNumber: number; revision: number | null } {
  if (!segment) fail('Missing task reference, for example FL-0042 v2')
  const parts = segment.split(/\s+/)
  const taskNumber = parseTaskReference(parts[0] ?? '')
  if (taskNumber === null) fail(`"${parts[0]}" is not a task reference like FL-0042`)
  if (!requireRevision) {
    if (parts.length > 1) fail('Unexpected text after the task reference')
    return { taskNumber, revision: null }
  }
  const revMatch = /^v(\d{1,6})$/i.exec(parts[1] ?? '')
  if (!revMatch?.[1]) fail('Add the revision you are responding to, for example FL-0042 v2')
  if (parts.length > 2) fail('Unexpected text after the revision')
  return { taskNumber, revision: Number.parseInt(revMatch[1], 10) }
}

function normalizeHandle(value: string): string {
  const trimmed = value.trim()
  if (!/^@?[A-Za-z0-9_]{3,32}$/.test(trimmed) && !/^M\d{1,6}$/i.test(trimmed)) {
    fail(`"${value}" is not a Telegram @handle or member code like M3`)
  }
  return trimmed.startsWith('@') ? trimmed.slice(1) : trimmed
}

/**
 * Parses an explicitly addressed Floorline command. Returns null when the text is not a command meant for
 * this bot, so unaddressed chatter is never interpreted.
 */
export function parseCommand(text: string, botUsername: string): CommandParse {
  const trimmed = text.normalize('NFC').trim()
  const head = /^\/([A-Za-z0-9_]{1,32})(?:@([A-Za-z0-9_]{3,64}))?(?:\s+|$)/.exec(trimmed)
  if (!head?.[1]) return null
  if (head[2] && head[2].toLowerCase() !== botUsername.toLowerCase()) return null
  const name = head[1].toLowerCase()
  const rest = trimmed.slice(head[0].length)
  const usage = COMMAND_USAGE[name]
  if (!usage) return { ok: false, error: `Unknown command /${name}`, usage: COMMAND_USAGE.help! }
  try {
    return { ok: true, command: parseNamed(name, rest) }
  } catch (error) {
    if (error instanceof CommandError) return { ok: false, error: error.message, usage }
    throw error
  }
}

function parseNamed(name: string, rest: string): ParsedCommand {
  const segments = splitArgs(rest)
  switch (name) {
    case 'start':
      return { kind: 'start', payload: rest.trim() || null }
    case 'help':
      return { kind: 'help' }
    case 'mytasks':
      if (segments.length > 0) fail('/mytasks takes no arguments')
      return { kind: 'mytasks' }
    case 'login':
    case 'floorline_connect': {
      const code = rest.trim().toUpperCase()
      if (!/^[A-Z0-9]{4,12}(-[A-Z0-9]{4,12})?$/.test(code)) fail('Send the code exactly as shown')
      return name === 'login' ? { kind: 'login', code } : { kind: 'connect', code }
    }
    case 'assign': {
      const pairs = parsePairs(segments, ['to', 'text', ...INSTRUCTION_KEYS])
      const to = pairs.get('to')
      if (!to) fail('Say who it is for with to=@handle')
      const textValue = pairs.get('text') ?? null
      const fields = instructionFields(pairs)
      if (textValue && Object.keys(fields).length > 0) fail('Use either text= or structured fields, not both')
      if (!textValue && !fields.action) fail('Add action=... (what to do)')
      return { kind: 'assign', to: normalizeHandle(to), fields, text: textValue }
    }
    case 'revise': {
      const ref = parseRef(segments[0], true)
      const fields = instructionFields(parsePairs(segments.slice(1), INSTRUCTION_KEYS))
      if (Object.keys(fields).length === 0)
        fail('Name at least one field to change, for example location=Room B')
      return { kind: 'revise', taskNumber: ref.taskNumber, expectedRevision: ref.revision, fields }
    }
    case 'cancel': {
      const ref = parseRef(segments[0], true)
      const reason = parsePairs(segments.slice(1), ['reason']).get('reason')
      if (!reason) fail('Add reason=...')
      return { kind: 'cancel', taskNumber: ref.taskNumber, expectedRevision: ref.revision, reason }
    }
    case 'reissue': {
      const ref = parseRef(segments[0], true)
      const to = parsePairs(segments.slice(1), ['to']).get('to')
      return {
        kind: 'reissue',
        taskNumber: ref.taskNumber,
        expectedRevision: ref.revision,
        to: to ? normalizeHandle(to) : null,
      }
    }
    case 'handoff': {
      const ref = parseRef(segments[0], true)
      const to = parsePairs(segments.slice(1), ['to']).get('to')
      if (!to) fail('Name the recipient with to=@handle')
      return {
        kind: 'handoff',
        taskNumber: ref.taskNumber,
        expectedRevision: ref.revision,
        to: normalizeHandle(to),
      }
    }
    case 'status': {
      const ref = parseRef(segments[0], false)
      if (segments.length > 1) fail('/status takes only a task reference')
      return { kind: 'status', taskNumber: ref.taskNumber }
    }
    case 'accept': {
      const ref = parseRef(segments[0], true)
      if (segments.length > 1) fail('/accept takes only the task and revision')
      return { kind: 'accept', taskNumber: ref.taskNumber, expectedRevision: ref.revision }
    }
    case 'decline': {
      const ref = parseRef(segments[0], true)
      const reason = parsePairs(segments.slice(1), ['reason']).get('reason') ?? null
      return { kind: 'decline', taskNumber: ref.taskNumber, expectedRevision: ref.revision, reason }
    }
    case 'progress': {
      const ref = parseRef(segments[0], true)
      const note = parsePairs(segments.slice(1), ['note']).get('note')
      if (!note) fail('Add note=...')
      return { kind: 'progress', taskNumber: ref.taskNumber, expectedRevision: ref.revision, note }
    }
    case 'complete': {
      const ref = parseRef(segments[0], true)
      const note = parsePairs(segments.slice(1), ['note']).get('note') ?? null
      return { kind: 'complete', taskNumber: ref.taskNumber, expectedRevision: ref.revision, note }
    }
    default:
      return fail(`Unknown command /${name}`)
  }
}

export const HELP_TEXT = [
  'Floorline commands (address them to this bot in the group):',
  '',
  'Coordinators',
  COMMAND_USAGE.assign,
  COMMAND_USAGE.revise,
  COMMAND_USAGE.cancel,
  COMMAND_USAGE.handoff,
  COMMAND_USAGE.reissue,
  COMMAND_USAGE.status,
  '',
  'Staff',
  COMMAND_USAGE.mytasks,
  COMMAND_USAGE.accept,
  COMMAND_USAGE.decline,
  COMMAND_USAGE.progress,
  COMMAND_USAGE.complete,
  '',
  'Every reply names the exact revision. Floorline only reads commands addressed to it.',
].join('\n')
