import { describe, expect, it } from 'vitest'
import type { TaskView } from '../types'
import { BODY_MAX_LINES, bodyLineCount, toLayout } from './layout'
import { changeLines, confirmScreen, detailsScreen, taskScreen, type ViewContext } from './screens'

const ctx: ViewContext = {
  userId: 'u-sam',
  timeZone: 'Asia/Dubai',
  nowMs: Date.parse('2026-11-27T08:00:00Z'),
  index: 0,
  count: 1,
  voiceAvailable: true,
}

function task(overrides: Partial<TaskView> = {}): TaskView {
  return {
    id: 't1',
    reference: 'FL-0042',
    eventId: 'e1',
    status: 'pending',
    currentRevision: 1,
    acceptedRevision: null,
    lastAcceptedRevision: null,
    assignee: { id: 'u-sam', label: 'Sam' },
    instruction: {
      action: 'Escort next speaker',
      location: 'Room A',
      dueAt: '2026-11-27T10:20:00Z',
      priority: 'normal',
      note: null,
    },
    change: null,
    delivery: { state: 'sent', kind: 'assignment', effectId: 'o1' },
    attention: { overdue: false, requiresConfirmation: true },
    offer: null,
    allowedActions: ['accept', 'decline', 'request_handoff'],
    ...overrides,
  }
}

describe('taskScreen', () => {
  it('shows a new assignment with a single accept bound to v1', () => {
    // #when
    const screen = taskScreen(task(), ctx)
    // #then
    expect(screen).toMatchObject({
      id: 'G05_new',
      header: 'NEW  FL-0042 v1',
      body: ['Escort next speaker', 'Room A   14:20'],
      primary: { label: 'ACCEPT', kind: 'accept', taskId: 't1', revision: 1, enabled: true },
    })
  })

  it('shows the change as Was/Now and asks to confirm the exact new version', () => {
    const changed = task({
      status: 'reconfirm',
      currentRevision: 2,
      lastAcceptedRevision: 1,
      change: {
        fromRevision: 1,
        toRevision: 2,
        baseline: 'last_accepted',
        fields: [{ field: 'location', before: 'Room A', after: 'Room B' }],
      },
      instruction: {
        action: 'Escort next speaker',
        location: 'Room B',
        dueAt: '2026-11-27T10:20:00Z',
        priority: 'normal',
        note: null,
      },
    })
    const screen = taskScreen(changed, ctx)
    expect(screen.id).toBe('G07_changed')
    expect(screen.body).toEqual([
      'Escort next speaker',
      'Was: Room A',
      'Now: Room B',
      '14:20 unchanged',
      'You accepted v1',
    ])
    expect(screen.primary).toMatchObject({ label: 'CONFIRM VERSION 2', revision: 2, enabled: true })
  })

  it('says "updated before you accepted" instead of claiming an acceptance expired', () => {
    const updated = task({
      currentRevision: 2,
      change: {
        fromRevision: 1,
        toRevision: 2,
        baseline: 'previous',
        fields: [{ field: 'location', before: 'Room A', after: 'Room B' }],
      },
    })
    expect(taskScreen(updated, ctx).body).toContain('Updated before you accepted')
  })

  it('withholds confirmation until every page of changes has been shown', () => {
    const long = task({
      status: 'reconfirm',
      currentRevision: 3,
      lastAcceptedRevision: 1,
      change: {
        fromRevision: 1,
        toRevision: 3,
        baseline: 'last_accepted',
        fields: [
          {
            field: 'action',
            before: 'Escort the keynote speaker from the green room',
            after: 'Escort the keynote speaker from registration desk B',
          },
          {
            field: 'location',
            before: 'Main hall stage entrance',
            after: 'Side entrance near loading bay two',
          },
          { field: 'dueAt', before: '2026-11-27T10:20:00Z', after: '2026-11-27T10:35:00Z' },
          {
            field: 'note',
            before: null,
            after: 'Bring the lapel microphone and check it before walking out',
          },
        ],
      },
    })
    const first = taskScreen(long, ctx, 0, 1)
    expect(first.page!.count).toBeGreaterThan(1)
    expect(first.primary).toMatchObject({ kind: 'more', enabled: false })
    const last = taskScreen(long, ctx, first.page!.count - 1, first.page!.count)
    expect(last.primary).toMatchObject({ kind: 'accept', revision: 3, enabled: true })
  })

  it('never lets a page overflow the body', () => {
    const long = task({
      instruction: {
        action: 'A'.repeat(118),
        location: 'B'.repeat(78),
        dueAt: null,
        priority: 'high',
        note: 'C '.repeat(110),
      },
    })
    for (let page = 0; page < 4; page++) {
      expect(bodyLineCount(taskScreen(long, ctx, page, 4).body)).toBeLessThanOrEqual(BODY_MAX_LINES)
    }
  })

  it('offers a handoff with the full resulting instruction and the next revision', () => {
    const offered = task({
      status: 'accepted',
      assignee: { id: 'u-lee', label: 'Lee' },
      offer: {
        id: 'o1',
        toUserId: 'u-sam',
        toLabel: 'Sam',
        fromLabel: 'Lee',
        expiresAt: '2026-11-27T08:05:00Z',
        expectedRevision: 1,
      },
    })
    const screen = taskScreen(offered, ctx)
    expect(screen.id).toBe('G14_offer')
    expect(screen.body).toContain('You take over as v2')
    expect(screen.primary).toMatchObject({ kind: 'accept_handoff', offerId: 'o1', revision: 1 })
  })

  it('shows accepted work with its delivery state and a voice update action', () => {
    const accepted = task({
      status: 'accepted',
      acceptedRevision: 1,
      allowedActions: ['decline', 'progress', 'complete', 'request_handoff'],
    })
    const screen = taskScreen(accepted, ctx)
    expect(screen.body).toContain('Telegram: sent')
    expect(screen.primary).toMatchObject({ kind: 'report' })
    expect(screen.menu.map((m) => m.id)).toEqual([
      'details',
      'report',
      'complete',
      'decline',
      'handoff_request',
      'refresh',
      'sign_out',
    ])
  })
})

describe('glasses constraints', () => {
  it('keeps every menu within 10 items of at most 32 UTF-8 bytes', () => {
    const screens = [
      taskScreen(task(), { ...ctx, count: 3 }),
      detailsScreen(task(), ctx),
      confirmScreen(task(), 'complete'),
    ]
    for (const s of screens) {
      const layout = toLayout(s)
      expect(layout.menu.length).toBeLessThanOrEqual(10)
      for (const item of layout.menu)
        expect(new TextEncoder().encode(item.itemName).length).toBeLessThanOrEqual(32)
    }
  })

  it('uses exactly one event-capture container and stays inside 576 x 288', () => {
    const layout = toLayout(taskScreen(task(), ctx))
    expect(layout.boxes.filter((b) => b.capture)).toHaveLength(1)
    for (const box of layout.boxes) {
      expect(box.x + box.width).toBeLessThanOrEqual(576)
      expect(box.y + box.height).toBeLessThanOrEqual(288)
      expect(box.name.length).toBeLessThanOrEqual(16)
    }
  })

  it('renders time changes in the event zone', () => {
    const lines = changeLines(
      task({
        change: {
          fromRevision: 1,
          toRevision: 2,
          baseline: 'previous',
          fields: [{ field: 'dueAt', before: '2026-11-27T10:20:00Z', after: '2026-11-27T10:30:00Z' }],
        },
      }),
      ctx,
    )
    expect(lines).toEqual(['Time was 14:20', 'Time now 14:30'])
  })
})
