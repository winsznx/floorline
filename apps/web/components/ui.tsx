'use client'

import { formatDueLabel } from '@floorline/domain'
import {
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  useEffect,
  useId,
  useRef,
} from 'react'
import type { DeliveryState, TaskStatus } from '@/lib/types'

type Variant = 'primary' | 'secondary' | 'danger' | 'quiet'

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-forest text-paper hover:bg-forest-deep disabled:bg-forest/50',
  secondary: 'border border-rule-strong bg-sheet hover:bg-forest-wash disabled:text-muted',
  danger: 'bg-danger text-paper hover:opacity-90 disabled:opacity-50',
  quiet: 'text-forest hover:bg-forest-wash disabled:text-muted',
}

export function Button({
  variant = 'primary',
  busy = false,
  className = '',
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      disabled={props.disabled || busy}
      aria-busy={busy || undefined}
      className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-md px-4 text-sm font-medium transition-colors disabled:cursor-not-allowed ${VARIANTS[variant]} ${className}`}
    >
      {children}
    </button>
  )
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string
  hint?: string
  error?: string | null
  children: (id: string, describedBy: string | undefined) => ReactNode
}) {
  const id = useId()
  const hintId = hint ? `${id}-hint` : undefined
  const errorId = error ? `${id}-error` : undefined
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      {children(id, describedBy)}
      {hint ? (
        <p id={hintId} className="text-xs text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}

const control =
  'block w-full rounded-md border border-rule-strong bg-sheet px-3 py-2 text-[0.95rem] placeholder:text-muted/70 focus:border-forest'

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`${control} min-h-10 ${props.className ?? ''}`} />
}

export function TextArea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={`${control} ${props.className ?? ''}`} />
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`${control} min-h-10 ${props.className ?? ''}`} />
}

export function Notice({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'warning' | 'danger' | 'success'
  children: ReactNode
}) {
  const styles = {
    info: 'border-rule bg-sheet text-ink-soft',
    warning: 'border-revision bg-revision-wash text-ink',
    danger: 'border-danger/40 bg-danger-wash text-danger',
    success: 'border-forest/30 bg-forest-wash text-forest-deep',
  }[tone]
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={`rounded-md border px-3 py-2 text-sm ${styles}`}
    >
      {children}
    </div>
  )
}

export const STATUS_TEXT: Record<TaskStatus, string> = {
  unassigned: 'Unassigned',
  pending: 'Awaiting acceptance',
  accepted: 'Accepted',
  in_progress: 'In progress',
  reconfirm: 'Needs reconfirmation',
  declined: 'Declined',
  completed: 'Completed (self-reported)',
  cancelled: 'Cancelled',
}

const STATUS_TONE: Record<TaskStatus, string> = {
  unassigned: 'text-danger',
  pending: 'text-ink',
  accepted: 'text-forest',
  in_progress: 'text-forest',
  reconfirm: 'text-warning',
  declined: 'text-danger',
  completed: 'text-muted',
  cancelled: 'text-muted',
}

export function StatusText({
  status,
  acceptedRevision,
}: {
  status: TaskStatus
  acceptedRevision?: number | null
}) {
  const suffix =
    (status === 'accepted' || status === 'in_progress') && acceptedRevision ? ` v${acceptedRevision}` : ''
  return <span className={`font-medium ${STATUS_TONE[status]}`}>{`${STATUS_TEXT[status]}${suffix}`}</span>
}

export const DELIVERY_TEXT: Record<DeliveryState, string> = {
  none: 'No Telegram message',
  pending: 'Telegram pending',
  sent: 'Telegram sent',
  failed: 'Telegram failed',
  unknown: 'Delivery unknown',
  blocked: 'Telegram blocked',
}

export function DeliveryText({ state }: { state: DeliveryState }) {
  const tone =
    state === 'sent' ? 'text-muted' : state === 'pending' || state === 'none' ? 'text-muted' : 'text-danger'
  return <span className={`text-sm ${tone}`}>{DELIVERY_TEXT[state]}</span>
}

/** Current version, with a revision mark when the person's acceptance belongs to an older one. */
export function RevisionCell({
  current,
  accepted,
  lastAccepted,
}: {
  current: number
  accepted: number | null
  lastAccepted: number | null
}) {
  const stale = accepted === null && lastAccepted !== null && lastAccepted < current
  return (
    <span className="tabular-nums">
      <span className="font-medium">v{current}</span>
      {accepted ? <span className="text-muted"> · accepted v{accepted}</span> : null}
      {stale ? (
        <span className="ml-1 rounded-sm bg-revision-wash px-1 text-warning">
          * accepted v{lastAccepted} only
        </span>
      ) : null}
    </span>
  )
}

export function eventTime(iso: string | null, timeZone: string): string {
  if (!iso) return 'No time'
  return formatDueLabel(iso, timeZone, Date.now())
}

export function stamp(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(iso))
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <div role="status" aria-live="polite" className="space-y-3 py-6">
      <span className="sr-only">{label}</span>
      <div className="h-4 w-1/3 animate-pulse rounded bg-rule" />
      <div className="h-4 w-2/3 animate-pulse rounded bg-rule" />
      <div className="h-4 w-1/2 animate-pulse rounded bg-rule" />
    </div>
  )
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const message = error instanceof Error ? error.message : 'Something went wrong.'
  return (
    <div className="space-y-3 py-6">
      <Notice tone="danger">{message}</Notice>
      {retry ? (
        <Button variant="secondary" onClick={retry}>
          Try again
        </Button>
      ) : null}
    </div>
  )
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-rule-strong px-6 py-10 text-center">
      <p className="font-medium">{title}</p>
      {children ? <div className="mt-2 text-sm text-muted">{children}</div> : null}
    </div>
  )
}

/** Native modal dialog: focus is trapped and restored by the browser. */
export function Dialog({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby={`${title}-title`}
      className="m-auto w-[min(34rem,calc(100vw-2rem))] rounded-lg border border-rule bg-paper p-0 text-ink backdrop:bg-ink/40"
    >
      <div className="space-y-4 p-5">
        <h2 id={`${title}-title`} className="display text-xl">
          {title}
        </h2>
        {children}
      </div>
    </dialog>
  )
}
