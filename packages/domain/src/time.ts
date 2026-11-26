export interface LocalParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
}

const formatterCache = new Map<string, Intl.DateTimeFormat>()

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
    formatterCache.set(timeZone, formatter)
  }
  return formatter
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    partsFormatter(timeZone)
    return true
  } catch {
    return false
  }
}

export function localParts(utcMs: number, timeZone: string): LocalParts {
  const parts = partsFormatter(timeZone).formatToParts(new Date(utcMs))
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value)
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute') }
}

function offsetMinutesAt(utcMs: number, timeZone: string): number {
  const p = localParts(utcMs, timeZone)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)
  return Math.round((asUtc - Math.floor(utcMs / 60_000) * 60_000) / 60_000)
}

/** Every UTC instant that shows this wall-clock time in the zone: 0 inside a DST gap, 2 inside an overlap. */
export function wallClockToUtc(local: LocalParts, timeZone: string): number[] {
  const naive = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute)
  const offsets = new Set<number>()
  for (const probe of [
    naive - 86_400_000,
    naive - 3_600_000 * 3,
    naive,
    naive + 3_600_000 * 3,
    naive + 86_400_000,
  ]) {
    offsets.add(offsetMinutesAt(probe, timeZone))
  }
  const results: number[] = []
  for (const offset of offsets) {
    const candidate = naive - offset * 60_000
    const back = localParts(candidate, timeZone)
    if (
      back.year === local.year &&
      back.month === local.month &&
      back.day === local.day &&
      back.hour === local.hour &&
      back.minute === local.minute &&
      !results.includes(candidate)
    ) {
      results.push(candidate)
    }
  }
  return results.sort((a, b) => a - b)
}

export type DueResolution =
  | { ok: true; dueAt: string | null }
  | { ok: false; code: 'AMBIGUOUS_TIME' | 'INVALID_INPUT'; message: string }

const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/
const HH_MM = /^([01]?\d|2[0-3]):([0-5]\d)$/

/**
 * Resolves a coordinator's due input. `HH:mm` means today in the event zone and must be in the future;
 * anything else that could be read two ways needs an ISO timestamp with an explicit offset.
 */
export function resolveDue(raw: string, timeZone: string, nowMs: number): DueResolution {
  const input = raw.trim()
  if (input.toLowerCase() === 'none') return { ok: true, dueAt: null }
  if (ISO_WITH_OFFSET.test(input)) {
    const ms = Date.parse(input)
    if (Number.isNaN(ms))
      return { ok: false, code: 'INVALID_INPUT', message: `Cannot read due time "${input}"` }
    return { ok: true, dueAt: new Date(ms).toISOString() }
  }
  const match = HH_MM.exec(input)
  if (!match) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      message: 'Use due=HH:mm for today, or an ISO time with offset such as 2026-11-28T14:20+04:00',
    }
  }
  const today = localParts(nowMs, timeZone)
  const candidates = wallClockToUtc(
    {
      year: today.year,
      month: today.month,
      day: today.day,
      hour: Number(match[1]),
      minute: Number(match[2]),
    },
    timeZone,
  )
  const example = `${today.year}-${pad(today.month)}-${pad(today.day)}T${pad(Number(match[1]))}:${match[2]}${formatOffset(offsetMinutesAt(nowMs, timeZone))}`
  if (candidates.length !== 1) {
    return {
      ok: false,
      code: 'AMBIGUOUS_TIME',
      message: `${input} falls on a clock change in ${timeZone}. Send the full time, for example due=${example}`,
    }
  }
  const dueMs = candidates[0]!
  if (dueMs < nowMs - 60_000) {
    return {
      ok: false,
      code: 'AMBIGUOUS_TIME',
      message: `${input} has already passed today in ${timeZone}. Send the full date and time, for example due=${example}`,
    }
  }
  return { ok: true, dueAt: new Date(dueMs).toISOString() }
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function formatOffset(minutes: number): string {
  const sign = minutes >= 0 ? '+' : '-'
  const abs = Math.abs(minutes)
  return `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
}

export function formatLocalTime(iso: string, timeZone: string): string {
  const p = localParts(Date.parse(iso), timeZone)
  return `${pad(p.hour)}:${pad(p.minute)}`
}

/** `14:20` when the due time is on the same local day as `nowMs`, otherwise `Nov 28 14:20`. */
export function formatDueLabel(iso: string, timeZone: string, nowMs: number): string {
  const due = localParts(Date.parse(iso), timeZone)
  const now = localParts(nowMs, timeZone)
  const time = `${pad(due.hour)}:${pad(due.minute)}`
  if (due.year === now.year && due.month === now.month && due.day === now.day) return time
  const month = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' }).format(
    new Date(Date.UTC(due.year, due.month - 1, 1)),
  )
  return `${month} ${due.day} ${time}`
}
