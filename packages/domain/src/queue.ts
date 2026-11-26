import type { Priority, TaskStatus } from './model'

export interface QueueItem {
  taskId: string
  status: TaskStatus
  priority: Priority
  dueAt: string | null
  createdAt: string
  hasOffer: boolean
}

function bucket(item: QueueItem): number {
  if (item.status === 'reconfirm') return 0
  if (item.hasOffer) return 1
  if (item.status === 'pending') return 2
  if (item.status === 'accepted' || item.status === 'in_progress') return 3
  return 4
}

const NO_DUE = Number.MAX_SAFE_INTEGER

/** Wearer queue order: changes needing confirmation, offers, new work, then accepted work. */
export function sortQueue<T extends QueueItem>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const byBucket = bucket(a) - bucket(b)
    if (byBucket !== 0) return byBucket
    const byPriority = (b.priority === 'high' ? 1 : 0) - (a.priority === 'high' ? 1 : 0)
    if (byPriority !== 0) return byPriority
    const byDue = (a.dueAt ? Date.parse(a.dueAt) : NO_DUE) - (b.dueAt ? Date.parse(b.dueAt) : NO_DUE)
    if (byDue !== 0) return byDue
    const byCreated = Date.parse(a.createdAt) - Date.parse(b.createdAt)
    if (byCreated !== 0) return byCreated
    return a.taskId.localeCompare(b.taskId)
  })
}

export function isActionableForWearer(status: TaskStatus): boolean {
  return status === 'pending' || status === 'reconfirm' || status === 'accepted' || status === 'in_progress'
}
