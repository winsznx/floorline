import { describe, expect, it } from 'vitest'
import { applyPatch, diffInstructions } from './diff'
import type { Instruction } from './model'
import { sortQueue } from './queue'
import { allowedActions, assigneeTransition, revisionTransition } from './state-machine'
import { resolveDue, wallClockToUtc } from './time'

const base: Instruction = {
  action: 'Escort next speaker',
  location: 'Room A',
  dueAt: '2026-11-27T10:20:00.000Z',
  priority: 'normal',
  note: null,
  assigneeUserId: 'u1',
}

describe('material diff', () => {
  it('detects a location change', () => {
    expect(diffInstructions(base, applyPatch(base, { location: 'Room B' }))).toEqual([
      { field: 'location', before: 'Room A', after: 'Room B' },
    ])
  })

  it('treats whitespace-only edits as no change', () => {
    expect(diffInstructions(base, applyPatch(base, { action: '  Escort   next speaker ' }))).toEqual([])
  })

  it('keeps case differences material', () => {
    expect(diffInstructions(base, applyPatch(base, { location: 'room a' }))).toHaveLength(1)
  })

  it('compares due times by instant, not by string form', () => {
    expect(diffInstructions(base, applyPatch(base, { dueAt: '2026-11-27T14:20:00+04:00' }))).toEqual([])
  })

  it('reports clearing an optional field', () => {
    expect(diffInstructions(base, applyPatch(base, { location: null }))).toEqual([
      { field: 'location', before: 'Room A', after: null },
    ])
  })

  it('leaves omitted fields unchanged', () => {
    const next = applyPatch(base, { dueAt: '2026-11-27T10:30:00Z' })
    expect(next.location).toBe('Room A')
  })
})

describe('state machine', () => {
  it('accepts only pending or reconfirm tasks', () => {
    expect(assigneeTransition('pending', 'accept')).toEqual({ ok: true, next: 'accepted' })
    expect(assigneeTransition('reconfirm', 'accept')).toEqual({ ok: true, next: 'accepted' })
    expect(assigneeTransition('accepted', 'accept').ok).toBe(false)
  })

  it('blocks progress and completion without current acceptance', () => {
    expect(assigneeTransition('pending', 'complete').ok).toBe(false)
    expect(assigneeTransition('reconfirm', 'progress').ok).toBe(false)
    expect(assigneeTransition('in_progress', 'complete')).toEqual({ ok: true, next: 'completed' })
  })

  it('requires reconfirmation when an accepted task is revised', () => {
    expect(revisionTransition('accepted')).toEqual({ ok: true, next: 'reconfirm' })
    expect(revisionTransition('in_progress')).toEqual({ ok: true, next: 'reconfirm' })
    expect(revisionTransition('pending')).toEqual({ ok: true, next: 'pending' })
    expect(revisionTransition('declined')).toEqual({ ok: true, next: 'declined' })
    expect(revisionTransition('completed').ok).toBe(false)
  })

  it('offers coordinator controls only on nonterminal tasks', () => {
    const ctx = { isAssignee: false, isCoordinator: true, hasPendingOfferForViewer: false, eventActive: true }
    expect(allowedActions({ ...ctx, status: 'declined' })).toEqual(['revise', 'cancel', 'reissue'])
    expect(allowedActions({ ...ctx, status: 'completed' })).toEqual([])
  })

  it('offers no actions when the event is not active', () => {
    expect(
      allowedActions({
        status: 'pending',
        isAssignee: true,
        isCoordinator: true,
        hasPendingOfferForViewer: false,
        eventActive: false,
      }),
    ).toEqual([])
  })
})

describe('due time resolution', () => {
  const dubaiNoon = Date.parse('2026-11-27T08:00:00Z')

  it('reads HH:mm as today in the event zone', () => {
    expect(resolveDue('14:20', 'Asia/Dubai', dubaiNoon)).toEqual({
      ok: true,
      dueAt: '2026-11-27T10:20:00.000Z',
    })
  })

  it('refuses a time that has already passed', () => {
    expect(resolveDue('09:00', 'Asia/Dubai', dubaiNoon)).toMatchObject({ ok: false, code: 'AMBIGUOUS_TIME' })
  })

  it('accepts an ISO time with offset', () => {
    expect(resolveDue('2026-11-28T09:00+04:00', 'Asia/Dubai', dubaiNoon)).toEqual({
      ok: true,
      dueAt: '2026-11-28T05:00:00.000Z',
    })
  })

  it('clears with none', () => {
    expect(resolveDue('none', 'Asia/Dubai', dubaiNoon)).toEqual({ ok: true, dueAt: null })
  })

  it('rejects ISO without an offset', () => {
    expect(resolveDue('2026-11-28T09:00', 'Asia/Dubai', dubaiNoon)).toMatchObject({ ok: false })
  })

  it('finds no instant inside a spring-forward gap and two inside a fall-back overlap', () => {
    expect(
      wallClockToUtc({ year: 2026, month: 3, day: 8, hour: 2, minute: 30 }, 'America/New_York'),
    ).toHaveLength(0)
    expect(
      wallClockToUtc({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, 'America/New_York'),
    ).toHaveLength(2)
  })

  it('flags HH:mm on a fall-back overlap as ambiguous', () => {
    const now = Date.parse('2026-11-01T04:00:00Z')
    expect(resolveDue('01:30', 'America/New_York', now)).toMatchObject({ ok: false, code: 'AMBIGUOUS_TIME' })
  })
})

describe('queue order', () => {
  it('puts changed instructions first, then offers, new work and accepted work', () => {
    const item = (taskId: string, status: 'pending' | 'reconfirm' | 'accepted', hasOffer = false) => ({
      taskId,
      status,
      priority: 'normal' as const,
      dueAt: null,
      createdAt: '2026-11-27T08:00:00Z',
      hasOffer,
    })
    const sorted = sortQueue([
      item('a', 'accepted'),
      item('b', 'pending'),
      item('c', 'reconfirm'),
      item('d', 'pending', true),
    ])
    expect(sorted.map((i) => i.taskId)).toEqual(['c', 'd', 'b', 'a'])
  })
})
