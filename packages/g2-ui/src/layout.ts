import { getTextWidth, measureTextWrap } from '@evenrealities/pretext'
import type { ScreenModel } from './model'

export const DISPLAY = { width: 576, height: 288, lineHeight: 27 } as const

export interface TextBox {
  id: number
  name: string
  x: number
  y: number
  width: number
  height: number
  padding: number
  border: number
  radius: number
  brightness: 0 | 1 | 2 | 3 | 4
  capture: boolean
  content: string
}

export interface Layout {
  boxes: TextBox[]
  menu: { itemName: string; itemID: number }[]
}

const HEADER = { x: 0, y: 0, width: 576, height: 36, padding: 4 }
const BODY = { x: 0, y: 38, width: 576, height: 182, padding: 6 }
const ACTION = { x: 0, y: 228, width: 576, height: 56, padding: 8, border: 2 }

export const BODY_INNER_WIDTH = BODY.width - BODY.padding * 2
export const BODY_MAX_LINES = Math.floor((BODY.height - BODY.padding * 2) / DISPLAY.lineHeight)
const HEADER_INNER = HEADER.width - HEADER.padding * 2
const ACTION_INNER = ACTION.width - (ACTION.padding + ACTION.border) * 2

export const MENU_IDS = {
  details: 1,
  report: 2,
  complete: 3,
  decline: 4,
  handoff_request: 5,
  decline_offer: 6,
  next: 7,
  refresh: 8,
  back: 9,
  sign_out: 10,
} as const

const SPACE = Math.max(1, getTextWidth(' '))

/** Pads with spaces so `right` lands at the right edge; the firmware font is proportional, so we measure. */
export function spread(left: string, right: string, width: number): string {
  if (!right) return left
  const gap = width - getTextWidth(left) - getTextWidth(right)
  if (gap < SPACE * 2) return `${left}  ${right}`
  return `${left}${' '.repeat(Math.floor(gap / SPACE))}${right}`
}

export function center(text: string, width: number): string {
  const gap = width - getTextWidth(text)
  if (gap <= SPACE * 2) return text
  return `${' '.repeat(Math.floor(gap / 2 / SPACE))}${text}`
}

/** Lines the body text will occupy after the firmware wraps it. */
export function bodyLineCount(lines: string[]): number {
  return lines.reduce(
    (sum, line) => sum + (line.length === 0 ? 1 : measureTextWrap(line, BODY_INNER_WIDTH).lineCount),
    0,
  )
}

export function fitsBody(lines: string[]): boolean {
  return bodyLineCount(lines) <= BODY_MAX_LINES
}

/** Splits lines into pages that each fit the body without clipping. Lines are never cut in half. */
export function paginate(lines: string[]): string[][] {
  const pages: string[][] = []
  let current: string[] = []
  for (const line of lines) {
    const candidate = [...current, line]
    if (current.length > 0 && !fitsBody(candidate)) {
      pages.push(current)
      current = [line]
    } else {
      current = candidate
    }
  }
  if (current.length > 0) pages.push(current)
  return pages.length > 0 ? pages : [[]]
}

export function toLayout(model: ScreenModel): Layout {
  const header = spread(model.header, model.headerRight ?? '', HEADER_INNER)
  const actionText = model.primary
    ? center(model.primary.enabled ? model.primary.label : `(${model.primary.label})`, ACTION_INNER)
    : ' '
  const boxes: TextBox[] = [
    {
      id: 1,
      name: 'hdr',
      ...HEADER,
      border: 0,
      radius: 0,
      brightness: 2,
      capture: false,
      content: header || ' ',
    },
    {
      id: 2,
      name: 'body',
      ...BODY,
      border: 0,
      radius: 0,
      brightness: 4,
      capture: false,
      content: model.body.join('\n') || ' ',
    },
    {
      id: 3,
      name: 'act',
      ...ACTION,
      border: model.primary ? ACTION.border : 0,
      radius: 8,
      brightness: model.primary?.enabled === false ? 2 : 4,
      capture: true,
      content: actionText,
    },
  ]
  return { boxes, menu: model.menu.map((item) => ({ itemName: item.label, itemID: MENU_IDS[item.id] })) }
}

export function menuIdFromItem(itemID: number): keyof typeof MENU_IDS | null {
  const entry = Object.entries(MENU_IDS).find(([, id]) => id === itemID)
  return entry ? (entry[0] as keyof typeof MENU_IDS) : null
}

/** Containers keep their identity when only text changes, so the page can be updated without a rebuild flicker. */
export function sameStructure(a: Layout | null, b: Layout): boolean {
  if (!a || a.boxes.length !== b.boxes.length) return false
  if (JSON.stringify(a.menu) !== JSON.stringify(b.menu)) return false
  return a.boxes.every((box, i) => {
    const other = b.boxes[i]!
    return (
      box.id === other.id &&
      box.border === other.border &&
      box.brightness === other.brightness &&
      box.y === other.y &&
      box.height === other.height
    )
  })
}
