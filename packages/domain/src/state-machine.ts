import { isTerminal, type TaskStatus } from './model'

export const ASSIGNEE_ACTIONS = ['accept', 'decline', 'progress', 'complete'] as const
export type AssigneeAction = (typeof ASSIGNEE_ACTIONS)[number]

export type Transition = { ok: true; next: TaskStatus } | { ok: false; reason: string }

const ASSIGNEE_FROM: Record<AssigneeAction, readonly TaskStatus[]> = {
  accept: ['pending', 'reconfirm'],
  decline: ['pending', 'reconfirm', 'accepted', 'in_progress'],
  progress: ['accepted', 'in_progress'],
  complete: ['accepted', 'in_progress'],
}

const ASSIGNEE_TO: Record<AssigneeAction, TaskStatus> = {
  accept: 'accepted',
  decline: 'declined',
  progress: 'in_progress',
  complete: 'completed',
}

export function assigneeTransition(status: TaskStatus, action: AssigneeAction): Transition {
  if (!ASSIGNEE_FROM[action].includes(status)) {
    return { ok: false, reason: `Cannot ${action} a task that is ${status.replace('_', ' ')}` }
  }
  return { ok: true, next: ASSIGNEE_TO[action] }
}

/** Status after a material revision. Acceptance of the previous revision never carries over. */
export function revisionTransition(status: TaskStatus): Transition {
  if (isTerminal(status)) return { ok: false, reason: `A ${status} task cannot be revised` }
  switch (status) {
    case 'accepted':
    case 'in_progress':
    case 'reconfirm':
      return { ok: true, next: 'reconfirm' }
    case 'pending':
      return { ok: true, next: 'pending' }
    case 'declined':
      return { ok: true, next: 'declined' }
    case 'unassigned':
      return { ok: true, next: 'unassigned' }
    default:
      return { ok: false, reason: 'Unknown status' }
  }
}

export function reissueTransition(status: TaskStatus): Transition {
  if (status === 'declined' || status === 'unassigned') return { ok: true, next: 'pending' }
  return { ok: false, reason: 'Only declined or unassigned tasks can be reissued' }
}

export function cancelTransition(status: TaskStatus): Transition {
  if (isTerminal(status)) return { ok: false, reason: `Task is already ${status}` }
  return { ok: true, next: 'cancelled' }
}

export function canProposeHandoff(status: TaskStatus): boolean {
  return status === 'pending' || status === 'accepted' || status === 'in_progress' || status === 'reconfirm'
}

export interface ActionContext {
  status: TaskStatus
  isAssignee: boolean
  isCoordinator: boolean
  hasPendingOfferForViewer: boolean
  eventActive: boolean
}

export type AllowedAction =
  | AssigneeAction
  | 'request_handoff'
  | 'accept_handoff'
  | 'decline_handoff'
  | 'revise'
  | 'cancel'
  | 'reissue'
  | 'propose_handoff'

export function allowedActions(ctx: ActionContext): AllowedAction[] {
  if (!ctx.eventActive) return []
  const actions: AllowedAction[] = []
  if (ctx.isAssignee) {
    for (const action of ASSIGNEE_ACTIONS) {
      if (ASSIGNEE_FROM[action].includes(ctx.status)) actions.push(action)
    }
    if (canProposeHandoff(ctx.status)) actions.push('request_handoff')
  }
  if (ctx.hasPendingOfferForViewer) actions.push('accept_handoff', 'decline_handoff')
  if (ctx.isCoordinator && !isTerminal(ctx.status)) {
    actions.push('revise', 'cancel')
    if (reissueTransition(ctx.status).ok) actions.push('reissue')
    if (canProposeHandoff(ctx.status)) actions.push('propose_handoff')
  }
  return actions
}
