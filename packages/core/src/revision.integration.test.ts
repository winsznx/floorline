import { schema } from '@floorline/db'
import { DomainError } from '@floorline/domain'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Actor } from './context'
import { updateMember } from './organisations'
import {
  cancelTask,
  createTask,
  performAssigneeAction,
  proposeHandoff,
  reissueTask,
  respondToHandoff,
  reviseTask,
} from './tasks'
import { createHarness, type Harness, resetDatabase, seedEvent } from './test-harness'
import { getQueue, getSync, getTaskView, listTasks } from './views'

let h: Harness
let seq = 0
const mid = () => `test-mutation-${Date.now()}-${seq++}`

beforeAll(async () => {
  h = await createHarness()
})
afterAll(async () => {
  await h.close()
})
beforeEach(async () => {
  await resetDatabase(h)
})

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
    return 'OK'
  } catch (error) {
    if (error instanceof DomainError) return error.code
    throw error
  }
}

async function setup(linkGroup = true) {
  const s = await seedEvent(h, { linkGroup })
  const coord: Actor = { userId: s.owner.id, source: 'telegram' }
  const wearer: Actor = { userId: s.liaison.id, source: 'glasses' }
  const created = await createTask(h.core, coord, s.event.id, {
    assigneeUserId: s.liaison.id,
    instruction: {
      action: 'Escort next speaker',
      location: 'Room A',
      dueAt: '2026-11-27T10:20:00Z',
      priority: 'normal',
      note: null,
    },
    mutationId: mid(),
  })
  return { ...s, coord, wearer, taskId: created.taskId }
}

describe('revision-aware acknowledgement', () => {
  it('T07 binds acceptance to v1 and records one attributed Telegram reply', async () => {
    // #given
    const s = await setup()
    // #when
    await performAssigneeAction(h.core, s.wearer, s.event.id, s.taskId, {
      action: 'accept',
      expectedRevision: 1,
      mutationId: mid(),
    })
    // #then
    const view = await getTaskView(h.core, s.owner.id, s.event.id, s.taskId)
    expect(view).toMatchObject({ status: 'accepted', acceptedRevision: 1, currentRevision: 1 })
    const replies = await h.core.db
      .select()
      .from(schema.outbox)
      .where(and(eq(schema.outbox.taskId, s.taskId), eq(schema.outbox.kind, 'accept')))
    expect(replies.map((r) => (r.payload as { text: string }).text)).toEqual([
      expect.stringContaining('FL-0001 · v1 accepted by Speaker Liaison via Floorline'),
    ])
  })

  it('T08 a material revision keeps v1 acceptance historical and clears the current one', async () => {
    const s = await setup()
    await performAssigneeAction(h.core, s.wearer, s.event.id, s.taskId, {
      action: 'accept',
      expectedRevision: 1,
      mutationId: mid(),
    })
    await reviseTask(h.core, s.coord, s.event.id, s.taskId, {
      expectedRevision: 1,
      patch: { location: 'Room B' },
      mutationId: mid(),
    })
    const view = await getTaskView(h.core, s.liaison.id, s.event.id, s.taskId)
    expect(view).toMatchObject({
      status: 'reconfirm',
      currentRevision: 2,
      acceptedRevision: null,
      lastAcceptedRevision: 1,
      change: {
        fromRevision: 1,
        toRevision: 2,
        baseline: 'last_accepted',
        fields: [{ field: 'location', before: 'Room A', after: 'Room B' }],
      },
    })
    const acks = await h.core.db
      .select()
      .from(schema.acknowledgements)
      .where(eq(schema.acknowledgements.taskId, s.taskId))
    expect(acks.map((a) => [a.revision, a.action])).toEqual([[1, 'accept']])
  })

  it('T09 rejects a stale v1 tap after v2 is committed, without a v2 acceptance or a reply', async () => {
    const s = await setup()
    await performAssigneeAction(h.core, s.wearer, s.event.id, s.taskId, {
      action: 'accept',
      expectedRevision: 1,
      mutationId: mid(),
    })
    await reviseTask(h.core, s.coord, s.event.id, s.taskId, {
      expectedRevision: 1,
      patch: { location: 'Room B' },
      mutationId: mid(),
    })
    const before = await h.core.db.select().from(schema.outbox).where(eq(schema.outbox.taskId, s.taskId))
    expect(
      await codeOf(
        performAssigneeAction(h.core, s.wearer, s.event.id, s.taskId, {
          action: 'accept',
          expectedRevision: 1,
          mutationId: mid(),
        }),
      ),
    ).toBe('STALE_REVISION')
    const after = await h.core.db.select().from(schema.outbox).where(eq(schema.outbox.taskId, s.taskId))
    expect(after.length).toBe(before.length)
    expect((await getTaskView(h.core, s.owner.id, s.event.id, s.taskId)).acceptedRevision).toBeNull()
  })

  it('T10 confirming v2 after the change records exactly one v2 acceptance', async () => {
    const s = await setup()
    await reviseTask(h.core, s.coord, s.event.id, s.taskId, {
      expectedRevision: 1,
      patch: { location: 'Room B' },
      mutationId: mid(),
    })
    await performAssigneeAction(h.core, s.wearer, s.event.id, s.taskId, {
      action: 'accept',
      expectedRevision: 2,
      mutationId: mid(),
    })
    const acks = await h.core.db
      .select()
      .from(schema.acknowledgements)
      .where(eq(schema.acknowledgements.taskId, s.taskId))
    expect(acks.map((a) => a.revision)).toEqual([2])
  })

  it('T11 replays the same mutation id without a second transition or effect', async () => {
    const s = await setup()
    const id = mid()
    const first = await performAssigneeAction(h.core, s.wearer, s.event.id, s.taskId, {
      action: 'accept',
      expectedRevision: 1,
      mutationId: id,
    })
    const second = await performAssigneeAction(h.core, s.wearer, s.event.id, s.taskId, {
      action: 'accept',
      expectedRevision: 1,
      mutationId: id,
    })
    expect([first.replayed, second.replayed]).toEqual([false, true])
    const effects = await h.core.db
      .select()
      .from(schema.outbox)
      .where(and(eq(schema.outbox.taskId, s.taskId), eq(schema.outbox.kind, 'accept')))
    expect(effects).toHaveLength(1)
  })

  it('T11 refuses the same mutation id with a different payload', async () => {
    const s = await setup()
    const id = mid()
    await performAssigneeAction(h.core, s.wearer, s.event.id, s.taskId, {
      action: 'accept',
      expectedRevision: 1,
      mutationId: id,
    })
    expect(
      await codeOf(
        performAssigneeAction(h.core, s.wearer, s.event.id, s.taskId, {
          action: 'decline',
          expectedRevision: 1,
          mutationId: id,
        }),
      ),
    ).toBe('IDEMPOTENCY_CONFLICT')
  })

  it('T12 two concurrent revisions against v1: one wins, one is stale, nothing is lost', async () => {
    const s = await setup()
    const results = await Promise.all([
      codeOf(
        reviseTask(h.core, s.coord, s.event.id, s.taskId, {
          expectedRevision: 1,
          patch: { location: 'Room B' },
          mutationId: mid(),
        }),
      ),
      codeOf(
        reviseTask(h.core, s.coord, s.event.id, s.taskId, {
          expectedRevision: 1,
          patch: { location: 'Room C' },
          mutationId: mid(),
        }),
      ),
    ])
    expect(results.sort()).toEqual(['OK', 'STALE_REVISION'])
    const revisions = await h.core.db
      .select()
      .from(schema.taskRevisions)
      .where(eq(schema.taskRevisions.taskId, s.taskId))
    expect(revisions).toHaveLength(2)
  })

  it('T13 completion racing a revision never completes an obsolete revision', async () => {
    for (let round = 0; round < 6; round++) {
      await resetDatabase(h)
      const s = await setup()
      await performAssigneeAction(h.core, s.wearer, s.event.id, s.taskId, {
        action: 'accept',
        expectedRevision: 1,
        mutationId: mid(),
      })
      const [complete, revise] = await Promise.all([
        codeOf(
          performAssigneeAction(h.core, s.wearer, s.event.id, s.taskId, {
            action: 'complete',
            expectedRevision: 1,
            note: 'done',
            mutationId: mid(),
          }),
        ),
        codeOf(
          reviseTask(h.core, s.coord, s.event.id, s.taskId, {
            expectedRevision: 1,
            patch: { location: 'Room B' },
            mutationId: mid(),
          }),
        ),
      ])
      const view = await getTaskView(h.core, s.owner.id, s.event.id, s.taskId)
      if (complete === 'OK') {
        expect(revise).toBe('INVALID_TRANSITION')
        expect(view).toMatchObject({ status: 'completed', currentRevision: 1 })
      } else {
        expect(complete).toBe('STALE_REVISION')
        expect(view).toMatchObject({ status: 'reconfirm', currentRevision: 2 })
      }
    }
  })

  it('T14 a wearer who missed two revisions sees v3 diffed against their accepted v1', async () => {
    const s = await setup()
    await performAssigneeAction(h.core, s.wearer, s.event.id, s.taskId, {
      action: 'accept',
      expectedRevision: 1,
      mutationId: mid(),
    })
    await reviseTask(h.core, s.coord, s.event.id, s.taskId, {
      expectedRevision: 1,
      patch: { location: 'Room B' },
      mutationId: mid(),
    })
    await reviseTask(h.core, s.coord, s.event.id, s.taskId, {
      expectedRevision: 2,
      patch: { location: 'Room C', dueAt: '2026-11-27T10:30:00Z' },
      mutationId: mid(),
    })
    const view = await getTaskView(h.core, s.liaison.id, s.event.id, s.taskId)
    expect(view.change).toEqual({
      fromRevision: 1,
      toRevision: 3,
      baseline: 'last_accepted',
      fields: [
        { field: 'location', before: 'Room A', after: 'Room C' },
        { field: 'dueAt', before: '2026-11-27T10:20:00.000Z', after: '2026-11-27T10:30:00.000Z' },
      ],
    })
  })

  it('T15 a whitespace-only edit creates no revision and no reconfirmation', async () => {
    const s = await setup()
    await performAssigneeAction(h.core, s.wearer, s.event.id, s.taskId, {
      action: 'accept',
      expectedRevision: 1,
      mutationId: mid(),
    })
    const result = await reviseTask(h.core, s.coord, s.event.id, s.taskId, {
      expectedRevision: 1,
      patch: { location: '  Room   A ' },
      mutationId: mid(),
    })
    expect(result.noChange).toBe(true)
    expect((await getTaskView(h.core, s.owner.id, s.event.id, s.taskId)).status).toBe('accepted')
  })

  it('blocks progress and completion before the current revision is accepted', async () => {
    const s = await setup()
    expect(
      await codeOf(
        performAssigneeAction(h.core, s.wearer, s.event.id, s.taskId, {
          action: 'complete',
          expectedRevision: 1,
          mutationId: mid(),
        }),
      ),
    ).toBe('INVALID_TRANSITION')
  })
})

describe('authorization and isolation', () => {
  it('T18 another member cannot act on a task that is not theirs', async () => {
    const s = await setup()
    expect(
      await codeOf(
        performAssigneeAction(h.core, { userId: s.runner.id, source: 'web' }, s.event.id, s.taskId, {
          action: 'accept',
          expectedRevision: 1,
          mutationId: mid(),
        }),
      ),
    ).toBe('NOT_ASSIGNEE')
  })

  it('T18 a non-member cannot read or act on the event', async () => {
    const s = await setup()
    expect(await codeOf(getTaskView(h.core, s.outsider.id, s.event.id, s.taskId))).toBe('NOT_FOUND')
    expect(
      await codeOf(
        performAssigneeAction(h.core, { userId: s.outsider.id, source: 'web' }, s.event.id, s.taskId, {
          action: 'accept',
          expectedRevision: 1,
          mutationId: mid(),
        }),
      ),
    ).toBe('NOT_FOUND')
  })

  it('T31 a coordinator of one event cannot reach tasks of another org', async () => {
    const a = await setup()
    const b = await seedEvent(h)
    expect(await codeOf(getTaskView(h.core, b.owner.id, a.event.id, a.taskId))).toBe('NOT_FOUND')
    expect(
      await codeOf(
        reviseTask(h.core, { userId: b.owner.id, source: 'web' }, a.event.id, a.taskId, {
          expectedRevision: 1,
          patch: { location: 'X' },
          mutationId: mid(),
        }),
      ),
    ).toBe('NOT_FOUND')
  })

  it('staff see only their own tasks in lists', async () => {
    const s = await setup()
    await createTask(h.core, s.coord, s.event.id, {
      assigneeUserId: s.runner.id,
      instruction: {
        action: 'Bring water to stage',
        location: null,
        dueAt: null,
        priority: 'normal',
        note: null,
      },
      mutationId: mid(),
    })
    const liaisonList = await listTasks(h.core, s.liaison.id, s.event.id, {})
    const coordList = await listTasks(h.core, s.owner.id, s.event.id, {})
    expect([liaisonList.items.length, coordList.items.length]).toEqual([1, 2])
  })

  it('T38 sync hides other people’s changes but still advances the watermark', async () => {
    const s = await setup()
    await createTask(h.core, s.coord, s.event.id, {
      assigneeUserId: s.runner.id,
      instruction: {
        action: 'Bring water to stage',
        location: null,
        dueAt: null,
        priority: 'normal',
        note: null,
      },
      mutationId: mid(),
    })
    const coord = await getSync(h.core, s.owner.id, s.event.id, 0)
    const liaison = await getSync(h.core, s.liaison.id, s.event.id, 0)
    expect(liaison.watermark).toBe(coord.watermark)
    expect(liaison.changes.every((c) => c.taskId === s.taskId)).toBe(true)
    expect(coord.changes.length).toBeGreaterThan(liaison.changes.length)
  })

  it('T30 removing an assignee leaves the task visibly unassigned instead of reassigning it', async () => {
    const s = await setup()
    const [member] = await h.core.db
      .select()
      .from(schema.eventMembers)
      .where(and(eq(schema.eventMembers.eventId, s.event.id), eq(schema.eventMembers.userId, s.liaison.id)))
    await updateMember(h.core, s.owner.id, s.event.id, member!.id, { status: 'removed' })
    const view = await getTaskView(h.core, s.owner.id, s.event.id, s.taskId)
    expect(view).toMatchObject({ status: 'unassigned', assignee: null })
    expect(await codeOf(getQueue(h.core, s.liaison.id, s.event.id))).toBe('NOT_FOUND')
  })
})

describe('decline, reissue and handoff', () => {
  it('T23 a decline needs an explicit reissue, which creates a new revision for the chosen person', async () => {
    const s = await setup()
    await performAssigneeAction(h.core, s.wearer, s.event.id, s.taskId, {
      action: 'decline',
      expectedRevision: 1,
      note: 'Already occupied',
      mutationId: mid(),
    })
    expect((await getTaskView(h.core, s.owner.id, s.event.id, s.taskId)).status).toBe('declined')
    await reissueTask(h.core, s.coord, s.event.id, s.taskId, {
      expectedRevision: 1,
      assigneeUserId: s.runner.id,
      mutationId: mid(),
    })
    const view = await getTaskView(h.core, s.owner.id, s.event.id, s.taskId)
    expect(view).toMatchObject({ status: 'pending', currentRevision: 2, assignee: { id: s.runner.id } })
  })

  it('T24 an accepted handoff moves ownership in a new revision and removes the old owner’s rights', async () => {
    const s = await setup()
    await performAssigneeAction(h.core, s.wearer, s.event.id, s.taskId, {
      action: 'accept',
      expectedRevision: 1,
      mutationId: mid(),
    })
    await proposeHandoff(h.core, s.coord, s.event.id, s.taskId, {
      expectedRevision: 1,
      toUserId: s.runner.id,
      mutationId: mid(),
    })
    const offered = await getTaskView(h.core, s.runner.id, s.event.id, s.taskId)
    expect(offered.allowedActions).toContain('accept_handoff')
    expect(offered.assignee?.id).toBe(s.liaison.id)
    await respondToHandoff(
      h.core,
      { userId: s.runner.id, source: 'glasses' },
      s.event.id,
      s.taskId,
      offered.offer!.id,
      { decision: 'accept', expectedRevision: 1, mutationId: mid() },
    )
    const after = await getTaskView(h.core, s.owner.id, s.event.id, s.taskId)
    expect(after).toMatchObject({
      status: 'accepted',
      currentRevision: 2,
      acceptedRevision: 2,
      assignee: { id: s.runner.id },
    })
    expect(
      await codeOf(
        performAssigneeAction(h.core, s.wearer, s.event.id, s.taskId, {
          action: 'complete',
          expectedRevision: 2,
          mutationId: mid(),
        }),
      ),
    ).toBe('NOT_ASSIGNEE')
  })

  it('T25 a revision while an offer is pending cancels the offer; accepting it afterwards fails', async () => {
    const s = await setup()
    await proposeHandoff(h.core, s.coord, s.event.id, s.taskId, {
      expectedRevision: 1,
      toUserId: s.runner.id,
      mutationId: mid(),
    })
    const offer = (await getTaskView(h.core, s.runner.id, s.event.id, s.taskId)).offer!
    await reviseTask(h.core, s.coord, s.event.id, s.taskId, {
      expectedRevision: 1,
      patch: { location: 'Room B' },
      mutationId: mid(),
    })
    expect(
      await codeOf(
        respondToHandoff(h.core, { userId: s.runner.id, source: 'web' }, s.event.id, s.taskId, offer.id, {
          decision: 'accept',
          expectedRevision: 1,
          mutationId: mid(),
        }),
      ),
    ).toBe('OFFER_EXPIRED')
    expect((await getTaskView(h.core, s.owner.id, s.event.id, s.taskId)).assignee?.id).toBe(s.liaison.id)
  })

  it('T25 an expired offer cannot be accepted', async () => {
    const s = await setup()
    await proposeHandoff(h.core, s.coord, s.event.id, s.taskId, {
      expectedRevision: 1,
      toUserId: s.runner.id,
      mutationId: mid(),
    })
    const offer = (await getTaskView(h.core, s.runner.id, s.event.id, s.taskId)).offer!
    h.clock.now = new Date(h.clock.now.getTime() + 6 * 60_000)
    expect(
      await codeOf(
        respondToHandoff(h.core, { userId: s.runner.id, source: 'web' }, s.event.id, s.taskId, offer.id, {
          decision: 'accept',
          expectedRevision: 1,
          mutationId: mid(),
        }),
      ),
    ).toBe('OFFER_EXPIRED')
    h.clock.now = new Date('2026-11-27T08:00:00Z')
  })

  it('cancelled tasks cannot be revised', async () => {
    const s = await setup()
    await cancelTask(h.core, s.coord, s.event.id, s.taskId, {
      expectedRevision: 1,
      reason: 'Session cancelled',
      mutationId: mid(),
    })
    expect(
      await codeOf(
        reviseTask(h.core, s.coord, s.event.id, s.taskId, {
          expectedRevision: 1,
          patch: { location: 'Room B' },
          mutationId: mid(),
        }),
      ),
    ).toBe('INVALID_TRANSITION')
  })
})

describe('wearer queue', () => {
  it('orders a changed instruction before new work', async () => {
    const s = await setup()
    await performAssigneeAction(h.core, s.wearer, s.event.id, s.taskId, {
      action: 'accept',
      expectedRevision: 1,
      mutationId: mid(),
    })
    const second = await createTask(h.core, s.coord, s.event.id, {
      assigneeUserId: s.liaison.id,
      instruction: {
        action: 'Collect lanyards',
        location: 'Registration',
        dueAt: null,
        priority: 'normal',
        note: null,
      },
      mutationId: mid(),
    })
    await reviseTask(h.core, s.coord, s.event.id, s.taskId, {
      expectedRevision: 1,
      patch: { location: 'Room B' },
      mutationId: mid(),
    })
    const queue = await getQueue(h.core, s.liaison.id, s.event.id)
    expect(queue.items.map((i) => i.id)).toEqual([s.taskId, second.taskId])
  })
})
