const FORBIDDEN_RANGES: readonly [number, number][] = [
  [0x00, 0x08],
  [0x0b, 0x0c],
  [0x0e, 0x1f],
  [0x7f, 0x9f],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2066, 0x2069],
]

/** Control and bidi-override characters break Telegram and glasses rendering and can disguise text. */
export function hasControlCharacters(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0)!
    if (FORBIDDEN_RANGES.some(([lo, hi]) => code >= lo && code <= hi)) return true
  }
  return false
}

/** Canonical form used for material comparison and storage. Case is preserved on purpose. */
export function normalizeText(value: string): string {
  return value.normalize('NFC').replace(/\s+/g, ' ').trim()
}

export function normalizeOptional(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const normalized = normalizeText(value)
  return normalized.length === 0 ? null : normalized
}

export function graphemeLength(value: string): number {
  return [...value].length
}

export type TextCheck = { ok: true; value: string } | { ok: false; reason: string }

export function checkText(label: string, raw: string, max: number): TextCheck {
  if (hasControlCharacters(raw)) return { ok: false, reason: `${label} contains unsupported characters` }
  const value = normalizeText(raw)
  if (value.length === 0) return { ok: false, reason: `${label} is empty` }
  if (graphemeLength(value) > max) return { ok: false, reason: `${label} is longer than ${max} characters` }
  return { ok: true, value }
}
