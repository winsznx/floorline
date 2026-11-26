import type { ActivityItem } from './types'

const EVENT_TYPES: Record<string, string> = {
  'task.created': 'assigned',
  'task.revised': 'revised',
  'task.reissued': 'reissued',
  'task.accepted': 'accepted',
  'task.declined': 'declined',
  'task.progressed': 'sent an update on',
  'task.completed': 'completed',
  'task.cancelled': 'cancelled',
  'task.reminder': 'sent a reminder for',
  'task.unassigned': 'unassigned',
  'handoff.offered': 'offered a handoff of',
  'handoff.accepted': 'took over',
  'handoff.declined': 'declined a handoff of',
  'handoff.expired': 'let a handoff expire on',
  'handoff.requested': 'asked to hand off',
  'delivery.updated': 'updated delivery of',
}

export function describeActivity(item: ActivityItem): string {
  const verb = EVENT_TYPES[item.type]
  if (verb && item.reference)
    return `${item.actor} ${verb} ${item.reference}${item.revision ? ` v${item.revision}` : ''}`
  return `${item.actor}: ${item.type.replaceAll('.', ' ').replaceAll('_', ' ')}`
}
