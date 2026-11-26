const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F​-‏‪-‮⁦-⁩]/

export function hasControlCharacters(value: string): boolean {
  return CONTROL_CHARS.test(value)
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
