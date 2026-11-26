import type { FieldChange, Instruction, MaterialField } from './model'
import { normalizeOptional, normalizeText } from './text'

export interface InstructionPatch {
  action?: string
  location?: string | null
  dueAt?: string | null
  priority?: Instruction['priority']
  note?: string | null
}

function canonicalDue(value: string | null): string | null {
  if (value === null) return null
  const ms = Date.parse(value)
  if (Number.isNaN(ms)) throw new Error(`Invalid due timestamp: ${value}`)
  return new Date(ms).toISOString()
}

export function canonicalInstruction(instruction: Instruction): Instruction {
  return {
    action: normalizeText(instruction.action),
    location: normalizeOptional(instruction.location),
    dueAt: canonicalDue(instruction.dueAt),
    priority: instruction.priority,
    note: normalizeOptional(instruction.note),
    assigneeUserId: instruction.assigneeUserId,
  }
}

export function applyPatch(current: Instruction, patch: InstructionPatch): Instruction {
  return canonicalInstruction({
    action: patch.action ?? current.action,
    location: patch.location === undefined ? current.location : patch.location,
    dueAt: patch.dueAt === undefined ? current.dueAt : patch.dueAt,
    priority: patch.priority ?? current.priority,
    note: patch.note === undefined ? current.note : patch.note,
    assigneeUserId: current.assigneeUserId,
  })
}

const FIELD_ORDER: readonly MaterialField[] = ['action', 'location', 'dueAt', 'priority', 'note', 'assignee']

function fieldValue(instruction: Instruction, field: MaterialField): string | null {
  switch (field) {
    case 'assignee':
      return instruction.assigneeUserId
    case 'priority':
      return instruction.priority
    default:
      return instruction[field]
  }
}

/** Deterministic material comparison. Both sides are canonicalised first, so whitespace-only edits are no-ops. */
export function diffInstructions(before: Instruction, after: Instruction): FieldChange[] {
  const a = canonicalInstruction(before)
  const b = canonicalInstruction(after)
  const changes: FieldChange[] = []
  for (const field of FIELD_ORDER) {
    const from = fieldValue(a, field)
    const to = fieldValue(b, field)
    if (from !== to) changes.push({ field, before: from, after: to })
  }
  return changes
}

export function instructionHash(instruction: Instruction): string {
  const c = canonicalInstruction(instruction)
  return JSON.stringify([c.action, c.location, c.dueAt, c.priority, c.note, c.assigneeUserId])
}
