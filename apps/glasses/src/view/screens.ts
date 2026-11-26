import { formatDueLabel } from '@floorline/domain'
import type { TaskView, VoiceDraft, VoiceIntent } from '../types'
import { paginate } from './layout'
import type { MenuItem, ScreenModel } from './model'

export interface ViewContext {
  userId: string
  timeZone: string
  nowMs: number
  index: number
  count: number
  voiceAvailable: boolean
}

const STATUS_HEAD: Record<string, string> = {
  pending: 'NEW',
  reconfirm: 'CHANGED',
  accepted: 'ACCEPTED',
  in_progress: 'IN PROGRESS',
}

/** Keep glasses copy to characters the firmware font is known to carry. */
export function ascii(text: string): string {
  return text
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/·/g, '|')
    .replace(/→/g, '>')
}

function position(ctx: ViewContext): string {
  return ctx.count > 1 ? `${ctx.index + 1} of ${ctx.count}` : ''
}

function whereWhen(task: TaskView, ctx: ViewContext): string | null {
  const parts: string[] = []
  if (task.instruction.location) parts.push(task.instruction.location)
  if (task.instruction.dueAt) parts.push(formatDueLabel(task.instruction.dueAt, ctx.timeZone, ctx.nowMs))
  return parts.length > 0 ? parts.join('   ') : null
}

function essentials(task: TaskView, ctx: ViewContext): string[] {
  const lines = [task.instruction.action]
  const ww = whereWhen(task, ctx)
  if (ww) lines.push(ww)
  if (task.instruction.priority === 'high') lines.push('High priority')
  if (task.attention.overdue) lines.push('Past due time')
  if (task.instruction.note) lines.push(`Note: ${task.instruction.note}`)
  return lines
}

function due(value: string | null, ctx: ViewContext): string {
  return value ? formatDueLabel(value, ctx.timeZone, ctx.nowMs) : 'none'
}

/** "Was / Now" lines for every material change. Never relies on strikethrough or colour. */
export function changeLines(task: TaskView, ctx: ViewContext): string[] {
  if (!task.change) return []
  const lines: string[] = []
  for (const f of task.change.fields) {
    switch (f.field) {
      case 'location':
        if (f.before === null) lines.push(`New location: ${f.after}`)
        else if (f.after === null) lines.push(`Location removed (was ${f.before})`)
        else lines.push(`Was: ${f.before}`, `Now: ${f.after}`)
        break
      case 'dueAt':
        if (f.before === null) lines.push(`New time: ${due(f.after, ctx)}`)
        else if (f.after === null) lines.push(`Time removed (was ${due(f.before, ctx)})`)
        else lines.push(`Time was ${due(f.before, ctx)}`, `Time now ${due(f.after, ctx)}`)
        break
      case 'action':
        lines.push(`Was: ${f.before ?? ''}`, `Now: ${f.after ?? ''}`)
        break
      case 'priority':
        lines.push(`Priority now ${f.after ?? 'normal'}`)
        break
      case 'note':
        lines.push(f.after ? `Note now: ${f.after}` : 'Note removed')
        break
      case 'assignee':
        lines.push(`Now assigned to ${f.after === null ? 'nobody' : f.after}`)
        break
    }
  }
  return lines
}

function unchangedEssentials(task: TaskView, ctx: ViewContext): string | null {
  const changed = new Set(task.change?.fields.map((f) => f.field) ?? [])
  const parts: string[] = []
  if (task.instruction.location && !changed.has('location')) parts.push(task.instruction.location)
  if (task.instruction.dueAt && !changed.has('dueAt'))
    parts.push(formatDueLabel(task.instruction.dueAt, ctx.timeZone, ctx.nowMs))
  return parts.length > 0 ? `${parts.join('   ')} unchanged` : null
}

function taskMenu(task: TaskView, ctx: ViewContext, voiceAvailable: boolean): MenuItem[] {
  const menu: MenuItem[] = [{ id: 'details', label: 'Details' }]
  const allowed = new Set(task.allowedActions)
  if (allowed.has('progress') && voiceAvailable) menu.push({ id: 'report', label: 'Report update' })
  if (allowed.has('complete')) menu.push({ id: 'complete', label: 'Complete' })
  if (allowed.has('decline'))
    menu.push({
      id: 'decline',
      label: task.status === 'pending' || task.status === 'reconfirm' ? 'Decline' : 'Hand back',
    })
  if (allowed.has('request_handoff')) menu.push({ id: 'handoff_request', label: 'Ask for handoff' })
  if (ctx.count > 1) menu.push({ id: 'next', label: 'Next task' })
  menu.push({ id: 'refresh', label: 'Refresh' }, { id: 'sign_out', label: 'Sign out' })
  return menu
}

/** Card for the focused queue item. `pagesSeen` gates confirmation until every changed field was shown. */
export function taskScreen(task: TaskView, ctx: ViewContext, page = 0, pagesSeen = 1): ScreenModel {
  const ref = `${task.reference} v${task.currentRevision}`
  const offerForMe = task.offer && task.offer.toUserId === ctx.userId
  if (offerForMe && task.offer) {
    const pages = paginate([
      `From: ${task.offer.fromLabel ?? task.assignee?.label ?? 'unassigned'}`,
      ...essentials(task, ctx),
      `You take over as v${task.offer.expectedRevision + 1}`,
    ])
    const p = Math.min(page, pages.length - 1)
    return {
      id: 'G14_offer',
      header: `HANDOFF OFFER  ${task.reference}`,
      headerRight: pages.length > 1 ? `${p + 1}/${pages.length}` : position(ctx),
      body: pages[p]!.map(ascii),
      primary:
        pagesSeen >= pages.length
          ? {
              label: 'ACCEPT TRANSFER',
              kind: 'accept_handoff',
              taskId: task.id,
              revision: task.offer.expectedRevision,
              offerId: task.offer.id,
              enabled: true,
            }
          : { label: `SWIPE FOR MORE ${p + 1}/${pages.length}`, kind: 'more', enabled: false },
      menu: [
        { id: 'decline_offer', label: 'Decline transfer' },
        { id: 'details', label: 'Details' },
        ...(ctx.count > 1 ? [{ id: 'next' as const, label: 'Next task' }] : []),
        { id: 'refresh', label: 'Refresh' },
      ],
      decision: true,
      page: { index: p, count: pages.length },
    }
  }

  if (task.status === 'reconfirm' || (task.status === 'pending' && task.change)) {
    const before =
      task.change?.baseline === 'last_accepted'
        ? `You accepted v${task.change.fromRevision}`
        : 'Updated before you accepted'
    const lines = [task.instruction.action, ...changeLines(task, ctx)]
    const unchanged = unchangedEssentials(task, ctx)
    if (unchanged) lines.push(unchanged)
    lines.push(before)
    const pages = paginate(lines)
    const p = Math.min(page, pages.length - 1)
    const done = pagesSeen >= pages.length
    return {
      id: 'G07_changed',
      header: `${task.status === 'reconfirm' ? 'CHANGED' : 'UPDATED'}  ${ref}`,
      headerRight: pages.length > 1 ? `${p + 1}/${pages.length}` : position(ctx),
      body: pages[p]!.map(ascii),
      primary: done
        ? {
            label: `CONFIRM VERSION ${task.currentRevision}`,
            kind: 'accept',
            taskId: task.id,
            revision: task.currentRevision,
            enabled: true,
          }
        : { label: `SWIPE FOR MORE ${p + 1}/${pages.length}`, kind: 'more', enabled: false },
      menu: taskMenu(task, ctx, false),
      decision: true,
      page: { index: p, count: pages.length },
    }
  }

  if (task.status === 'pending') {
    const pages = paginate(essentials(task, ctx))
    const p = Math.min(page, pages.length - 1)
    return {
      id: 'G05_new',
      header: `NEW  ${ref}`,
      headerRight: pages.length > 1 ? `${p + 1}/${pages.length}` : position(ctx),
      body: pages[p]!.map(ascii),
      primary:
        pagesSeen >= pages.length
          ? {
              label: 'ACCEPT',
              kind: 'accept',
              taskId: task.id,
              revision: task.currentRevision,
              enabled: true,
            }
          : { label: `SWIPE FOR MORE ${p + 1}/${pages.length}`, kind: 'more', enabled: false },
      menu: taskMenu(task, ctx, false),
      decision: true,
      page: { index: p, count: pages.length },
    }
  }

  const lines = [...essentials(task, ctx), deliveryLine(task.delivery.state)]
  const pages = paginate(lines)
  const p = Math.min(page, pages.length - 1)
  return {
    id: 'G06_accepted',
    header: `${STATUS_HEAD[task.status] ?? task.status.toUpperCase()} v${task.currentRevision}  ${task.reference}`,
    headerRight: pages.length > 1 ? `${p + 1}/${pages.length}` : position(ctx),
    body: pages[p]!.map(ascii),
    primary: ctx.voiceAvailable
      ? {
          label: 'REPORT UPDATE',
          kind: 'report',
          taskId: task.id,
          revision: task.currentRevision,
          enabled: true,
        }
      : {
          label: 'MARK COMPLETE',
          kind: 'complete_preview',
          taskId: task.id,
          revision: task.currentRevision,
          enabled: true,
        },
    menu: taskMenu(task, ctx, ctx.voiceAvailable),
    decision: false,
    page: { index: p, count: pages.length },
  }
}

export function deliveryLine(state: TaskView['delivery']['state']): string {
  switch (state) {
    case 'sent':
      return 'Telegram: sent'
    case 'pending':
      return 'Telegram: sending'
    case 'unknown':
      return 'Telegram: delivery unknown'
    case 'failed':
      return 'Telegram: failed'
    case 'blocked':
      return 'Telegram: not linked'
    default:
      return 'Telegram: not sent'
  }
}

export function detailsScreen(task: TaskView, ctx: ViewContext, page = 0): ScreenModel {
  const lines = [
    `Action: ${task.instruction.action}`,
    `Location: ${task.instruction.location ?? 'none'}`,
    `Due: ${task.instruction.dueAt ? formatDueLabel(task.instruction.dueAt, ctx.timeZone, ctx.nowMs) : 'none'}`,
    `Priority: ${task.instruction.priority}`,
  ]
  if (task.instruction.note) lines.push(`Note: ${task.instruction.note}`)
  if (task.acceptedRevision) lines.push(`Accepted: v${task.acceptedRevision}`)
  else if (task.lastAcceptedRevision) lines.push(`Last accepted: v${task.lastAcceptedRevision} (not current)`)
  else lines.push('Not accepted yet')
  lines.push(deliveryLine(task.delivery.state))
  const pages = paginate(lines)
  const p = Math.min(page, pages.length - 1)
  return {
    id: 'G08_details',
    header: `${task.reference} | v${task.currentRevision}`,
    headerRight: pages.length > 1 ? `${p + 1}/${pages.length}` : '',
    body: pages[p]!.map(ascii),
    primary: { label: 'BACK', kind: 'back', enabled: true },
    menu: [{ id: 'back', label: 'Back' }],
    decision: false,
    page: { index: p, count: pages.length },
  }
}

const CONFIRM_COPY: Record<
  'complete' | 'decline' | 'request_handoff',
  { head: (r: number) => string; note: string; label: (r: number) => string }
> = {
  complete: {
    head: (r) => `COMPLETE v${r}?`,
    note: 'Posts a self-reported completion to Telegram.',
    label: (r) => `CONFIRM COMPLETE v${r}`,
  },
  decline: {
    head: (r) => `DECLINE v${r}?`,
    note: 'Your coordinator is told and reassigns it.',
    label: (r) => `CONFIRM DECLINE v${r}`,
  },
  request_handoff: {
    head: () => 'ASK FOR HANDOFF?',
    note: 'Your coordinator picks who takes over. You keep it until then.',
    label: () => 'SEND REQUEST',
  },
}

export function confirmScreen(
  task: TaskView,
  intent: 'complete' | 'decline' | 'request_handoff',
): ScreenModel {
  const copy = CONFIRM_COPY[intent]
  return {
    id: 'G13_confirm',
    header: copy.head(task.currentRevision),
    headerRight: task.reference,
    body: [task.instruction.action, copy.note, 'Double tap to go back.'].map(ascii),
    primary: {
      label: copy.label(task.currentRevision),
      kind: `confirm_${intent}`,
      taskId: task.id,
      revision: task.currentRevision,
      enabled: true,
    },
    menu: [{ id: 'back', label: 'Back' }],
    decision: true,
  }
}

export function consentScreen(): ScreenModel {
  return {
    id: 'G19_consent',
    header: 'VOICE UPDATES',
    body: [
      'Your recording goes to a speech service',
      'to be transcribed, then the audio is',
      'deleted. You review the text before',
      'anything is sent.',
    ],
    primary: { label: 'ALLOW VOICE', kind: 'allow_voice', enabled: true },
    menu: [{ id: 'back', label: 'Back' }],
    decision: false,
  }
}

export function voiceReadyScreen(task: TaskView): ScreenModel {
  return {
    id: 'G09_voice_ready',
    header: `REPORT UPDATE  ${task.reference} v${task.currentRevision}`,
    body: ['Tap to start recording.', 'Up to 12 seconds. Tap again to stop.', 'Double tap to go back.'],
    primary: {
      label: 'START RECORDING',
      kind: 'record_start',
      taskId: task.id,
      revision: task.currentRevision,
      enabled: true,
    },
    menu: [
      { id: 'complete', label: 'Complete' },
      { id: 'back', label: 'Back' },
    ],
    decision: false,
  }
}

export function recordingScreen(elapsedMs: number, maxMs: number): ScreenModel {
  const s = Math.floor(elapsedMs / 1000)
  return {
    id: 'G10_recording',
    header: 'LISTENING',
    headerRight: `0:${String(s).padStart(2, '0')} / 0:${String(Math.floor(maxMs / 1000)).padStart(2, '0')}`,
    body: ['Speak your update.', 'Tap to stop. Double tap discards it.'],
    primary: { label: 'STOP', kind: 'record_stop', enabled: true },
    menu: [],
    decision: false,
  }
}

export function transcribingScreen(): ScreenModel {
  return {
    id: 'G11_transcribing',
    header: 'TRANSCRIBING',
    body: ['Checking what you said...', 'Nothing is sent until you confirm.'],
    primary: { label: 'CANCEL', kind: 'voice_cancel', enabled: true },
    menu: [],
    decision: false,
  }
}

export const INTENT_ORDER: VoiceIntent[] = ['progress', 'complete', 'decline', 'handoff_request']
const INTENT_LABEL: Record<VoiceIntent, string> = {
  progress: 'Progress update',
  complete: 'Completion',
  decline: 'Decline',
  handoff_request: 'Handoff request',
}

export function voiceReviewScreen(
  draft: VoiceDraft,
  task: TaskView,
  intent: VoiceIntent,
  page = 0,
): ScreenModel {
  const quote = `"${draft.transcript ?? ''}"`
  const pages = paginate([quote, `Send as: ${INTENT_LABEL[intent]}`, 'Swipe to change type'])
  const p = Math.min(page, pages.length - 1)
  const label =
    intent === 'complete'
      ? `MARK COMPLETE v${task.currentRevision}`
      : intent === 'decline'
        ? `DECLINE v${task.currentRevision}`
        : intent === 'handoff_request'
          ? 'ASK FOR HANDOFF'
          : 'SEND UPDATE'
  return {
    id: 'G12_voice_review',
    header: 'SEND THIS?',
    headerRight: `${task.reference} v${task.currentRevision}`,
    body: pages[p]!.map(ascii),
    primary: { label, kind: 'voice_confirm', taskId: task.id, revision: draft.revision, enabled: true },
    menu: [
      { id: 'report', label: 'Record again' },
      { id: 'back', label: 'Discard' },
    ],
    decision: true,
    page: { index: p, count: pages.length },
  }
}

export function resultScreen(title: string, task: TaskView | null, note: string | null): ScreenModel {
  const body: string[] = []
  if (task) body.push(task.instruction.action)
  if (note) body.push(note)
  if (task) body.push(deliveryLine(task.delivery.state))
  return {
    id: 'G15_result',
    header: title,
    headerRight: task ? task.reference : '',
    body: body.map(ascii),
    primary: { label: 'BACK', kind: 'back', enabled: true },
    menu: [],
    decision: false,
  }
}

export function pairScreen(
  code: string,
  pairUrl: string,
  minutesLeft: number,
  expired: boolean,
): ScreenModel {
  return {
    id: 'G02_pair',
    header: 'PAIR YOUR GLASSES',
    body: expired
      ? ['That code expired.', 'Tap for a new code.']
      : [
          `Code: ${code}`,
          `Open ${pairUrl}`,
          'sign in and enter the code.',
          `Expires in ${Math.max(1, minutesLeft)} min`,
        ],
    primary: expired
      ? { label: 'NEW CODE', kind: 'pair_refresh', enabled: true }
      : { label: 'WAITING FOR APPROVAL', kind: 'none', enabled: false },
    menu: [{ id: 'refresh', label: 'New code' }],
    decision: false,
  }
}

export function bootScreen(message = 'Connecting...'): ScreenModel {
  return { id: 'G01_boot', header: 'FLOORLINE', body: [message], primary: null, menu: [], decision: false }
}

export function eventScreen(eventName: string, open: number, label: string): ScreenModel {
  return {
    id: 'G03_event',
    header: 'FLOORLINE',
    headerRight: label,
    body: [ascii(eventName), open === 1 ? '1 open assignment' : `${open} open assignments`],
    primary: { label: 'OPEN EVENT', kind: 'open_event', enabled: true },
    menu: [{ id: 'sign_out', label: 'Sign out' }],
    decision: false,
  }
}

export function emptyScreen(eventName: string, syncedAt: string | null): ScreenModel {
  return {
    id: 'G04_empty',
    header: 'FLOORLINE',
    headerRight: syncedAt ? `Synced ${syncedAt}` : '',
    body: ["You're caught up.", 'No assignments right now.', ascii(eventName)],
    primary: { label: 'REFRESH', kind: 'refresh', enabled: true },
    menu: [
      { id: 'refresh', label: 'Refresh' },
      { id: 'sign_out', label: 'Sign out' },
    ],
    decision: false,
  }
}

export function offlineScreen(lastSync: string | null, cached: TaskView | null): ScreenModel {
  const body = [lastSync ? `Last update ${lastSync}` : 'Not synced yet', 'Do not confirm stale tasks.']
  if (cached) body.push(`${cached.reference} v${cached.currentRevision}: ${cached.instruction.action}`)
  return {
    id: 'G16_offline',
    header: 'CONNECTION LOST',
    body: body.map(ascii),
    primary: { label: 'RETRY SYNC', kind: 'retry_sync', enabled: true },
    menu: [{ id: 'refresh', label: 'Retry' }],
    decision: false,
  }
}

export function errorScreen(message: string, retryLabel = 'RETRY'): ScreenModel {
  return {
    id: 'G17_error',
    header: 'PROBLEM',
    body: [ascii(message)],
    primary: { label: retryLabel, kind: 'retry', enabled: true },
    menu: [{ id: 'back', label: 'Back' }],
    decision: false,
  }
}

export function obsoleteScreen(title: string, detail: string): ScreenModel {
  return {
    id: 'G18_obsolete',
    header: title,
    body: [ascii(detail)],
    primary: { label: 'VIEW LATEST', kind: 'back', enabled: true },
    menu: [],
    decision: false,
  }
}

export function endedScreen(title: string, detail: string): ScreenModel {
  return {
    id: 'G20_ended',
    header: title,
    body: [ascii(detail)],
    primary: { label: 'PAIR AGAIN', kind: 'pair_again', enabled: true },
    menu: [],
    decision: false,
  }
}
