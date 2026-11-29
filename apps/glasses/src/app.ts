import type { MenuId, QueueResponse, ScreenModel, TaskView, VoiceDraft, VoiceIntent } from '@floorline/g2-ui'
import {
  bootScreen,
  confirmScreen,
  consentScreen,
  detailsScreen,
  emptyScreen,
  endedScreen,
  errorScreen,
  eventScreen,
  INTENT_ORDER,
  obsoleteScreen,
  offlineScreen,
  pairScreen,
  recordingScreen,
  resultScreen,
  taskScreen,
  toLayout,
  transcribingScreen,
  type ViewContext,
  voiceReadyScreen,
  voiceReviewScreen,
} from '@floorline/g2-ui'
import { Api, ApiError, NetworkError, newMutationId, type Tokens } from './api'
import type { DeviceInput, EvenDevice } from './device'
import type { PhoneView } from './phone'

const TOKENS_KEY = 'floorline.tokens'
const FRESH_RENDER_GUARD_MS = 350
const TAP_DEBOUNCE_MS = 250
const MAX_RECORDING_MS = 12_000
const MIN_RECORDING_MS = 600
const RESULT_DWELL_MS = 2500
const POLL_FALLBACK_MS = 3000
const POLL_SAFETY_MS = 15_000
const HEARTBEAT_MS = 10_000

type Mode =
  | { kind: 'boot'; message: string }
  | {
      kind: 'pair'
      challengeId: string
      pollingSecret: string
      code: string
      expiresAt: number
      expired: boolean
    }
  | { kind: 'event' }
  | { kind: 'queue' }
  | { kind: 'details'; taskId: string; page: number }
  | { kind: 'confirm'; taskId: string; revision: number; intent: 'complete' | 'decline' | 'request_handoff' }
  | { kind: 'consent'; taskId: string }
  | { kind: 'voice_ready'; taskId: string; revision: number }
  | { kind: 'recording'; taskId: string; revision: number; startedAt: number; clientDraftId: string }
  | { kind: 'transcribing'; taskId: string; revision: number; draftId: string }
  | { kind: 'voice_review'; taskId: string; draft: VoiceDraft; intent: VoiceIntent; page: number }
  | { kind: 'result'; title: string; taskId: string | null; note: string | null; shownAt: number }
  | { kind: 'offline' }
  | { kind: 'error'; message: string; retry: 'sync' | 'pair' | 'back' }
  | { kind: 'obsolete'; title: string; detail: string }
  | { kind: 'ended'; title: string; detail: string }

export interface AppConfig {
  apiUrl: string
  pairUrlLabel: string
}

export class FloorlineApp {
  private readonly api: Api
  private mode: Mode = { kind: 'boot', message: 'Connecting...' }
  private items: TaskView[] = []
  private focusId: string | null = null
  private page = 0
  private readonly pagesSeen = new Map<string, number>()
  private event: QueueResponse['event'] | null = null
  private user: { id: string; label: string } | null = null
  private sessionId: string | null = null
  private online = true
  private lastSyncAt: number | null = null
  private voiceFeature = false
  private voiceEnabled = false
  private voiceConsent = false
  private busy = false
  private lastTapAt = 0
  private renderRequestedAt = 0
  private model: ScreenModel = bootScreen()
  private socket: WebSocket | null = null
  private socketRetry = 0
  private syncInFlight = false
  private syncQueued = false
  private timers: ReturnType<typeof setInterval>[] = []
  private audioChunks: Uint8Array[] = []
  private pendingMutation: { key: string; id: string } | null = null

  constructor(
    private readonly device: EvenDevice,
    private readonly phone: PhoneView,
    private readonly config: AppConfig,
  ) {
    this.api = new Api(config.apiUrl)
    this.api.onTokens = (tokens) => void this.device.setItem(TOKENS_KEY, tokens ? JSON.stringify(tokens) : '')
  }

  async start(): Promise<void> {
    this.device.subscribe(
      (input) => this.onInput(input),
      (pcm) => this.onAudio(pcm),
    )
    this.render()
    const stored = await this.device.getItem(TOKENS_KEY)
    if (stored) {
      try {
        this.api.setTokens(JSON.parse(stored) as Tokens)
      } catch {
        this.api.setTokens(null)
      }
    }
    if (!this.api.paired) {
      await this.beginPairing()
      return
    }
    await this.openSession()
  }

  // ------------------------------------------------------------------------------------------ rendering

  private ctx(): ViewContext {
    const index = Math.max(
      0,
      this.items.findIndex((t) => t.id === this.focusId),
    )
    return {
      userId: this.user?.id ?? '',
      timeZone: this.event?.timezone ?? 'UTC',
      nowMs: Date.now(),
      index,
      count: this.items.length,
      voiceAvailable: this.voiceFeature && this.voiceEnabled,
    }
  }

  private focused(): TaskView | null {
    return this.items.find((t) => t.id === this.focusId) ?? this.items[0] ?? null
  }

  private find(taskId: string): TaskView | null {
    return this.items.find((t) => t.id === taskId) ?? null
  }

  private seenKey(task: TaskView): string {
    return `${task.id}:${task.currentRevision}:${task.offer?.id ?? ''}`
  }

  private clock(ms: number | null): string | null {
    if (!ms) return null
    const d = new Date(ms)
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }

  private buildModel(): ScreenModel {
    const m = this.mode
    switch (m.kind) {
      case 'boot':
        return bootScreen(m.message)
      case 'pair':
        return pairScreen(
          m.code,
          this.config.pairUrlLabel,
          Math.ceil((m.expiresAt - Date.now()) / 60_000),
          m.expired,
        )
      case 'event':
        return eventScreen(this.event?.name ?? 'Event', this.items.length, this.user?.label ?? '')
      case 'queue': {
        const task = this.focused()
        if (!task) return emptyScreen(this.event?.name ?? '', this.clock(this.lastSyncAt))
        const key = this.seenKey(task)
        const seen = Math.max(this.pagesSeen.get(key) ?? 1, this.page + 1)
        this.pagesSeen.set(key, seen)
        return taskScreen(task, this.ctx(), this.page, seen)
      }
      case 'details': {
        const task = this.find(m.taskId)
        return task
          ? detailsScreen(task, this.ctx(), m.page)
          : obsoleteScreen('NO LONGER ASSIGNED', 'This task left your queue.')
      }
      case 'confirm': {
        const task = this.find(m.taskId)
        return task
          ? confirmScreen(task, m.intent)
          : obsoleteScreen('NO LONGER ASSIGNED', 'This task left your queue.')
      }
      case 'consent':
        return consentScreen()
      case 'voice_ready': {
        const task = this.find(m.taskId)
        return task
          ? voiceReadyScreen(task)
          : obsoleteScreen('NO LONGER ASSIGNED', 'This task left your queue.')
      }
      case 'recording':
        return recordingScreen(Date.now() - m.startedAt, MAX_RECORDING_MS)
      case 'transcribing':
        return transcribingScreen()
      case 'voice_review': {
        const task = this.find(m.taskId)
        return task
          ? voiceReviewScreen(m.draft, task, m.intent, m.page)
          : obsoleteScreen('NO LONGER ASSIGNED', 'This task left your queue.')
      }
      case 'result':
        return resultScreen(m.title, m.taskId ? this.find(m.taskId) : null, m.note)
      case 'offline':
        return offlineScreen(this.clock(this.lastSyncAt), this.focused())
      case 'error':
        return errorScreen(m.message, m.retry === 'pair' ? 'NEW CODE' : m.retry === 'back' ? 'BACK' : 'RETRY')
      case 'obsolete':
        return obsoleteScreen(m.title, m.detail)
      case 'ended':
        return endedScreen(m.title, m.detail)
    }
  }

  private render(): void {
    const next = this.buildModel()
    const changedDecision =
      next.decision &&
      (next.primary?.taskId !== this.model.primary?.taskId ||
        next.primary?.revision !== this.model.primary?.revision ||
        next.id !== this.model.id)
    if (changedDecision) this.renderRequestedAt = performance.now()
    this.model = next
    this.device.render(toLayout(next))
    this.phone.update({
      screen: next,
      eventName: this.event?.name ?? null,
      userLabel: this.user?.label ?? null,
      online: this.online,
      lastSync: this.clock(this.lastSyncAt),
      pairing: this.mode.kind === 'pair' ? { code: this.mode.code, url: this.config.pairUrlLabel } : null,
    })
  }

  private setMode(mode: Mode, resetPage = true): void {
    this.mode = mode
    if (resetPage) this.page = 0
    this.render()
  }

  // ------------------------------------------------------------------------------------------ pairing and session

  private async beginPairing(): Promise<void> {
    this.closeRealtime()
    try {
      const challenge = await this.api.createPairing()
      this.setMode({
        kind: 'pair',
        challengeId: challenge.challengeId,
        pollingSecret: challenge.pollingSecret,
        code: challenge.code,
        expiresAt: Date.parse(challenge.expiresAt),
        expired: false,
      })
      void this.pollPairing()
    } catch (error) {
      this.setMode({
        kind: 'error',
        message:
          error instanceof NetworkError
            ? 'No connection. Check the phone is online.'
            : 'Pairing is unavailable right now.',
        retry: 'pair',
      })
    }
  }

  private async pollPairing(): Promise<void> {
    while (this.mode.kind === 'pair' && !this.mode.expired) {
      const pairing = this.mode
      await new Promise((r) => setTimeout(r, 2000))
      if (this.mode !== pairing) return
      if (Date.now() > pairing.expiresAt) {
        this.setMode({ ...pairing, expired: true })
        return
      }
      try {
        const result = await this.api.pollPairing(pairing.challengeId, pairing.pollingSecret)
        if (
          result.state === 'paired' &&
          result.accessToken &&
          result.refreshToken &&
          result.eventId &&
          result.accessExpiresAt
        ) {
          const tokens: Tokens = {
            accessToken: result.accessToken,
            refreshToken: result.refreshToken,
            eventId: result.eventId,
            accessExpiresAt: result.accessExpiresAt,
          }
          this.api.setTokens(tokens)
          this.api.onTokens(tokens)
          await this.openSession()
          return
        }
        if (result.state === 'expired' || result.state === 'rejected') {
          this.setMode({ ...pairing, expired: true })
          return
        }
        this.render()
      } catch {
        this.render()
      }
    }
  }

  private async openSession(): Promise<void> {
    this.setMode({ kind: 'boot', message: 'Loading your event...' })
    try {
      const [me, session, version, summary] = await Promise.all([
        this.api.me(),
        this.api.session(),
        this.api.version(),
        this.api.eventSummary(),
      ])
      this.user = me.user
      this.sessionId = session.sessionId
      this.voiceFeature = version.features.voice
      this.voiceEnabled = summary.settings.voiceEnabled
      this.voiceConsent = summary.viewer.voiceConsent
      await this.sync()
      this.setMode({ kind: 'event' })
      this.connectRealtime()
      this.startTimers()
    } catch (error) {
      this.handleSessionError(error)
    }
  }

  private handleSessionError(error: unknown): void {
    if (
      error instanceof ApiError &&
      (error.status === 401 ||
        error.code === 'AUTH_REQUIRED' ||
        error.code === 'MEMBERSHIP_REVOKED' ||
        error.status === 404)
    ) {
      this.api.setTokens(null)
      this.api.onTokens(null)
      this.clearData()
      this.setMode({
        kind: 'ended',
        title: 'SESSION ENDED',
        detail:
          error.code === 'MEMBERSHIP_REVOKED'
            ? 'You were removed from this event.'
            : 'Pair the glasses again to continue.',
      })
      return
    }
    if (error instanceof NetworkError) {
      this.online = false
      this.setMode({ kind: 'offline' })
      return
    }
    this.setMode({
      kind: 'error',
      message: error instanceof Error ? error.message : 'Something went wrong',
      retry: 'sync',
    })
  }

  private clearData(): void {
    this.items = []
    this.event = null
    this.focusId = null
    this.closeRealtime()
    for (const t of this.timers) clearInterval(t)
    this.timers = []
  }

  private startTimers(): void {
    for (const t of this.timers) clearInterval(t)
    this.timers = [
      setInterval(() => {
        if (!this.socket || this.socket.readyState !== WebSocket.OPEN) void this.sync()
      }, POLL_FALLBACK_MS),
      setInterval(() => void this.sync(), POLL_SAFETY_MS),
      setInterval(() => void this.api.heartbeat().catch(() => undefined), HEARTBEAT_MS),
      setInterval(() => this.tickResult(), 500),
    ]
  }

  // ------------------------------------------------------------------------------------------ sync

  /**
   * Syncs right away and coalesces bursts: one request in flight, at most one queued behind it. No timer is used,
   * because WebViews pause timers when idle, which delayed pushed changes until the next tap.
   */
  private scheduleSync(): void {
    if (this.syncInFlight) {
      this.syncQueued = true
      return
    }
    void this.sync()
  }

  private async sync(): Promise<void> {
    if (!this.api.paired) return
    if (this.syncInFlight) {
      this.syncQueued = true
      return
    }
    this.syncInFlight = true
    try {
      await this.syncOnce()
    } finally {
      this.syncInFlight = false
      if (this.syncQueued) {
        this.syncQueued = false
        void this.sync()
      }
    }
  }

  private async syncOnce(): Promise<void> {
    try {
      const queue = await this.api.queue()
      const previous = new Map(this.items.map((t) => [t.id, t]))
      this.event = queue.event
      this.items = queue.items
      this.online = true
      this.lastSyncAt = Date.now()
      if (queue.event.status === 'ended' || queue.event.status === 'archived') {
        this.closeRealtime()
        this.setMode({
          kind: 'ended',
          title: 'EVENT ENDED',
          detail: `${queue.event.name} has ended. Nothing more to confirm.`,
        })
        return
      }
      if (!this.focusId || !this.find(this.focusId)) {
        this.focusId = this.items[0]?.id ?? null
        this.page = 0
      }
      await this.reconcileMode(previous)
      if (this.mode.kind === 'offline') this.setMode({ kind: 'queue' })
      else this.render()
    } catch (error) {
      if (error instanceof NetworkError) {
        this.online = false
        if (this.mode.kind === 'queue' || this.mode.kind === 'event') this.setMode({ kind: 'offline' })
        else this.render()
        return
      }
      this.handleSessionError(error)
    }
  }

  /** If the instruction under an open sub-screen changed, that screen is invalid: drop it and say so. */
  private async reconcileMode(previous: Map<string, TaskView>): Promise<void> {
    const m = this.mode
    if (!('taskId' in m) || !m.taskId || m.kind === 'result') return
    const prior = previous.get(m.taskId)
    const now = this.find(m.taskId)
    const revisionOf = 'revision' in m ? m.revision : (prior?.currentRevision ?? null)
    if (now && (revisionOf === null || now.currentRevision === revisionOf)) return
    if (m.kind === 'recording') await this.stopRecording(false)
    if (m.kind === 'transcribing' || m.kind === 'voice_review') {
      const draftId = m.kind === 'transcribing' ? m.draftId : m.draft.id
      void this.api.cancelVoice(draftId).catch(() => undefined)
    }
    if (now) {
      this.focusId = now.id
      this.mode = {
        kind: 'obsolete',
        title: 'CHANGED AGAIN',
        detail: `${now.reference} is now v${now.currentRevision}. Review it before you respond.`,
      }
      return
    }
    let detail = 'This task left your queue.'
    try {
      const latest = await this.api.task(m.taskId)
      detail =
        latest.status === 'cancelled'
          ? `${latest.reference} was cancelled.`
          : latest.status === 'completed'
            ? `${latest.reference} is completed.`
            : latest.assignee?.id !== this.user?.id
              ? `${latest.reference} now belongs to ${latest.assignee?.label ?? 'nobody'}.`
              : detail
    } catch {
      detail = 'This task is no longer assigned to you.'
    }
    this.mode = { kind: 'obsolete', title: 'NO LONGER ASSIGNED', detail }
  }

  private connectRealtime(): void {
    if (!this.api.paired || this.socket) return
    this.api
      .realtimeTicket()
      .then(({ ticket }) => {
        const url = `${this.config.apiUrl.replace(/^http/, 'ws')}/v1/realtime?ticket=${encodeURIComponent(ticket)}`
        const socket = new WebSocket(url)
        this.socket = socket
        socket.onopen = () => {
          this.socketRetry = 0
          this.scheduleSync()
        }
        socket.onmessage = (msg) => {
          try {
            const data = JSON.parse(String(msg.data)) as { type: string }
            if (data.type === 'access_revoked') void this.sync()
            else if (data.type !== 'heartbeat' && data.type !== 'hello' && data.type !== 'watermark')
              this.scheduleSync()
          } catch {
            this.scheduleSync()
          }
        }
        socket.onclose = () => {
          this.socket = null
          if (!this.api.paired) return
          const wait = Math.min(15_000, 1000 * 2 ** this.socketRetry) + Math.random() * 500
          this.socketRetry += 1
          setTimeout(() => this.connectRealtime(), wait)
        }
      })
      .catch(() => {
        const wait = Math.min(15_000, 1000 * 2 ** this.socketRetry)
        this.socketRetry += 1
        setTimeout(() => this.connectRealtime(), wait)
      })
  }

  private closeRealtime(): void {
    const socket = this.socket
    this.socket = null
    if (socket) {
      socket.onclose = null
      socket.close()
    }
  }

  private tickResult(): void {
    const m = this.mode
    if (m.kind === 'recording') {
      if (Date.now() - m.startedAt >= MAX_RECORDING_MS) void this.stopRecording(true)
      else this.render()
      return
    }
    if (m.kind === 'pair' && !m.expired) {
      this.render()
      return
    }
    if (m.kind !== 'result') return
    const task = m.taskId ? this.find(m.taskId) : null
    const settled = !task || ['sent', 'failed', 'unknown', 'blocked', 'none'].includes(task.delivery.state)
    const elapsed = Date.now() - m.shownAt
    if ((settled && elapsed > RESULT_DWELL_MS) || elapsed > 8000) this.setMode({ kind: 'queue' })
  }

  // ------------------------------------------------------------------------------------------ input

  private onInput(input: DeviceInput): void {
    switch (input.kind) {
      case 'tap':
        this.onTap()
        return
      case 'next':
      case 'previous':
        this.onSwipe(input.kind === 'next' ? 1 : -1)
        return
      case 'double_tap':
        void this.back()
        return
      case 'menu':
        void this.onMenu(input.item as MenuId)
        return
      case 'overlay_closed':
        this.scheduleSync()
        return
      case 'exit':
        void this.device.stopMicrophone()
        this.closeRealtime()
        return
      default:
        return
    }
  }

  private onTap(): void {
    const now = performance.now()
    if (now - this.lastTapAt < TAP_DEBOUNCE_MS) return
    this.lastTapAt = now
    const model = this.model
    const primary = model.primary
    if (!primary?.enabled || this.busy) return
    // A decision that just appeared must get its own deliberate tap; an earlier tap is not carried over.
    if (
      model.decision &&
      now - Math.max(this.renderRequestedAt, this.device.lastRenderAt) < FRESH_RENDER_GUARD_MS
    )
      return
    void this.runPrimary(primary)
  }

  private onSwipe(direction: 1 | -1): void {
    const m = this.mode
    const pages = this.model.page?.count ?? 1
    if (m.kind === 'voice_review') {
      const i = INTENT_ORDER.indexOf(m.intent)
      const next = INTENT_ORDER[(i + direction + INTENT_ORDER.length) % INTENT_ORDER.length]!
      this.setMode({ ...m, intent: next })
      return
    }
    if (m.kind === 'details') {
      const page = Math.max(0, Math.min(pages - 1, m.page + direction))
      if (page !== m.page) this.setMode({ ...m, page })
      return
    }
    if (m.kind !== 'queue') return
    const nextPage = this.page + direction
    if (nextPage >= 0 && nextPage < pages) {
      this.page = nextPage
      this.render()
      return
    }
    if (this.items.length > 1) this.moveFocus(direction)
  }

  private moveFocus(direction: 1 | -1): void {
    const index = this.items.findIndex((t) => t.id === this.focusId)
    const next = this.items[(Math.max(0, index) + direction + this.items.length) % this.items.length]
    this.focusId = next?.id ?? null
    this.setMode({ kind: 'queue' })
  }

  private async back(): Promise<void> {
    const m = this.mode
    switch (m.kind) {
      case 'queue':
      case 'event':
      case 'pair':
      case 'ended':
        this.device.showExitDialog()
        return
      case 'recording':
        await this.stopRecording(false)
        this.setMode({ kind: 'voice_ready', taskId: m.taskId, revision: m.revision })
        return
      case 'transcribing':
        void this.api.cancelVoice(m.draftId).catch(() => undefined)
        this.setMode({ kind: 'queue' })
        return
      case 'voice_review':
        void this.api.cancelVoice(m.draft.id).catch(() => undefined)
        this.setMode({ kind: 'queue' })
        return
      default:
        this.setMode({ kind: 'queue' })
    }
  }

  private async onMenu(item: MenuId): Promise<void> {
    const task =
      this.mode.kind === 'queue'
        ? this.focused()
        : 'taskId' in this.mode && this.mode.taskId
          ? this.find(this.mode.taskId)
          : this.focused()
    switch (item) {
      case 'details':
        if (task) this.setMode({ kind: 'details', taskId: task.id, page: 0 })
        return
      case 'report':
        if (task) this.startVoiceFlow(task)
        return
      case 'complete':
      case 'decline':
      case 'handoff_request':
        if (task)
          this.setMode({
            kind: 'confirm',
            taskId: task.id,
            revision: task.currentRevision,
            intent: item === 'handoff_request' ? 'request_handoff' : item,
          })
        return
      case 'decline_offer':
        if (task?.offer) await this.respondToOffer(task, 'decline')
        return
      case 'next':
        this.moveFocus(1)
        return
      case 'refresh':
        if (this.mode.kind === 'pair') await this.beginPairing()
        else await this.sync()
        return
      case 'back':
        await this.back()
        return
      case 'sign_out':
        await this.api.signOut(this.sessionId)
        this.clearData()
        await this.beginPairing()
        return
    }
  }

  // ------------------------------------------------------------------------------------------ actions

  private async runPrimary(primary: NonNullable<ScreenModel['primary']>): Promise<void> {
    const task = primary.taskId ? this.find(primary.taskId) : null
    switch (primary.kind) {
      case 'accept':
        if (task && primary.revision)
          await this.mutate(task, 'accept', primary.revision, `ACCEPTED v${primary.revision}`)
        return
      case 'accept_handoff':
        if (task) await this.respondToOffer(task, 'accept')
        return
      case 'report':
        if (task) this.startVoiceFlow(task)
        return
      case 'complete_preview':
        if (task)
          this.setMode({
            kind: 'confirm',
            taskId: task.id,
            revision: task.currentRevision,
            intent: 'complete',
          })
        return
      case 'confirm_complete':
        if (task && primary.revision)
          await this.mutate(task, 'complete', primary.revision, `COMPLETED v${primary.revision}`)
        return
      case 'confirm_decline':
        if (task && primary.revision) await this.mutate(task, 'decline', primary.revision, 'DECLINED')
        return
      case 'confirm_request_handoff':
        if (task && primary.revision)
          await this.mutate(task, 'request_handoff', primary.revision, 'HANDOFF REQUESTED')
        return
      case 'allow_voice':
        await this.allowVoice()
        return
      case 'record_start':
        if (task && primary.revision) await this.startRecording(task, primary.revision)
        return
      case 'record_stop':
        await this.stopRecording(true)
        return
      case 'voice_cancel':
        await this.back()
        return
      case 'voice_confirm':
        await this.confirmVoice()
        return
      case 'open_event':
      case 'back':
        this.setMode({ kind: 'queue' })
        return
      case 'refresh':
      case 'retry_sync':
        await this.sync()
        return
      case 'retry':
        if (this.mode.kind === 'error' && this.mode.retry === 'pair') await this.beginPairing()
        else if (this.mode.kind === 'error' && this.mode.retry === 'back') this.setMode({ kind: 'queue' })
        else if (this.api.paired) await this.openSession()
        else await this.beginPairing()
        return
      case 'pair_refresh':
      case 'pair_again':
        await this.beginPairing()
        return
      default:
        return
    }
  }

  /** Reuses the mutation id when the same action on the same revision is retried, so a lost response cannot double-apply. */
  private mutationIdFor(key: string): string {
    if (this.pendingMutation?.key !== key) this.pendingMutation = { key, id: newMutationId() }
    return this.pendingMutation.id
  }

  private async withBusy<T>(work: () => Promise<T>): Promise<T | undefined> {
    if (this.busy) return undefined
    this.busy = true
    try {
      return await work()
    } finally {
      this.busy = false
    }
  }

  private applyTask(task: TaskView | null | undefined): void {
    if (!task) return
    const index = this.items.findIndex((t) => t.id === task.id)
    if (index >= 0) this.items[index] = task
  }

  private async handleMutationError(error: unknown, task: TaskView): Promise<void> {
    if (error instanceof ApiError) {
      if (error.code === 'STALE_REVISION' || error.code === 'OFFER_EXPIRED') {
        this.applyTask(error.data?.currentTask)
        await this.sync()
        const latest = this.find(task.id)
        this.setMode(
          latest
            ? {
                kind: 'obsolete',
                title: 'CHANGED AGAIN',
                detail: `${latest.reference} is now v${latest.currentRevision}. Your tap was not recorded. Review the new version.`,
              }
            : {
                kind: 'obsolete',
                title: 'NO LONGER ASSIGNED',
                detail: `${task.reference} changed. Your tap was not recorded.`,
              },
        )
        return
      }
      this.setMode({ kind: 'error', message: error.message, retry: 'back' })
      return
    }
    if (error instanceof NetworkError) {
      this.online = false
      this.setMode({
        kind: 'error',
        message: 'No connection. We will check whether it was recorded when you are back online.',
        retry: 'sync',
      })
    }
  }

  private async mutate(
    task: TaskView,
    action: 'accept' | 'decline' | 'complete' | 'request_handoff' | 'progress',
    revision: number,
    title: string,
    note: string | null = null,
  ): Promise<void> {
    await this.withBusy(async () => {
      const mutationId = this.mutationIdFor(`${task.id}:${revision}:${action}:${note ?? ''}`)
      const call = () => this.api.action(task.id, { action, expectedRevision: revision, note, mutationId })
      try {
        let result: Awaited<ReturnType<typeof call>>
        try {
          result = await call()
        } catch (error) {
          if (!(error instanceof NetworkError)) throw error
          await new Promise((r) => setTimeout(r, 1500))
          result = await call()
        }
        this.pendingMutation = null
        this.applyTask(result.task)
        this.setMode({
          kind: 'result',
          title: result.replayed || result.noChange ? `${title} (ALREADY RECORDED)` : title,
          taskId: task.id,
          note: null,
          shownAt: Date.now(),
        })
        this.scheduleSync()
      } catch (error) {
        await this.handleMutationError(error, task)
      }
    })
  }

  private async respondToOffer(task: TaskView, decision: 'accept' | 'decline'): Promise<void> {
    const offer = task.offer
    if (!offer) return
    await this.withBusy(async () => {
      const mutationId = this.mutationIdFor(`${task.id}:${offer.id}:${decision}`)
      try {
        const result = await this.api.handoff(task.id, offer.id, {
          decision,
          expectedRevision: offer.expectedRevision,
          mutationId,
        })
        this.pendingMutation = null
        this.applyTask(result.task)
        await this.sync()
        this.setMode({
          kind: 'result',
          title: decision === 'accept' ? `TRANSFER ACCEPTED v${result.appliedRevision}` : 'TRANSFER DECLINED',
          taskId: decision === 'accept' ? task.id : null,
          note: null,
          shownAt: Date.now(),
        })
      } catch (error) {
        await this.handleMutationError(error, task)
      }
    })
  }

  // ------------------------------------------------------------------------------------------ voice

  private startVoiceFlow(task: TaskView): void {
    if (!this.voiceFeature || !this.voiceEnabled) {
      this.setMode({
        kind: 'error',
        message: 'Voice is not available for this event. Use the menu to complete or decline.',
        retry: 'back',
      })
      return
    }
    if (!this.voiceConsent) {
      this.setMode({ kind: 'consent', taskId: task.id })
      return
    }
    this.setMode({ kind: 'voice_ready', taskId: task.id, revision: task.currentRevision })
  }

  private async allowVoice(): Promise<void> {
    if (this.mode.kind !== 'consent') return
    const taskId = this.mode.taskId
    await this.withBusy(async () => {
      try {
        await this.api.consent(true)
        this.voiceConsent = true
        const task = this.find(taskId)
        if (task) this.setMode({ kind: 'voice_ready', taskId, revision: task.currentRevision })
        else this.setMode({ kind: 'queue' })
      } catch {
        this.setMode({ kind: 'error', message: 'Could not save your choice. Try again.', retry: 'back' })
      }
    })
  }

  private async startRecording(task: TaskView, revision: number): Promise<void> {
    this.audioChunks = []
    const ok = await this.device.startMicrophone().catch(() => false)
    if (!ok) {
      this.setMode({
        kind: 'error',
        message: 'Microphone unavailable. Use the menu to complete or decline instead.',
        retry: 'back',
      })
      return
    }
    this.setMode({
      kind: 'recording',
      taskId: task.id,
      revision,
      startedAt: Date.now(),
      clientDraftId: newMutationId(),
    })
  }

  private onAudio(pcm: Uint8Array): void {
    if (this.mode.kind !== 'recording') return
    this.audioChunks.push(pcm)
  }

  private async stopRecording(submit: boolean): Promise<void> {
    const m = this.mode
    if (m.kind !== 'recording') return
    await this.device.stopMicrophone()
    const chunks = this.audioChunks
    this.audioChunks = []
    if (!submit) return
    const length = chunks.reduce((n, c) => n + c.length, 0)
    const durationMs = (length / 32_000) * 1000
    if (durationMs < MIN_RECORDING_MS) {
      this.setMode({
        kind: 'error',
        message: "Didn't catch that. Tap and speak a little longer.",
        retry: 'back',
      })
      return
    }
    const pcm = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) {
      pcm.set(chunk, offset)
      offset += chunk.length
    }
    this.setMode({ kind: 'transcribing', taskId: m.taskId, revision: m.revision, draftId: '' })
    try {
      const draft = await this.api.uploadVoice(m.taskId, m.revision, m.clientDraftId, pcm)
      if (this.mode.kind !== 'transcribing') return
      this.mode = { kind: 'transcribing', taskId: m.taskId, revision: m.revision, draftId: draft.id }
      await this.awaitTranscript(draft)
    } catch (error) {
      const task = this.find(m.taskId)
      if (task) await this.handleMutationError(error, task)
    }
  }

  private async awaitTranscript(initial: VoiceDraft): Promise<void> {
    let draft = initial
    const started = Date.now()
    while (['uploaded', 'processing'].includes(draft.status) && Date.now() - started < 20_000) {
      await new Promise((r) => setTimeout(r, 700))
      if (this.mode.kind !== 'transcribing' || this.mode.draftId !== draft.id) return
      draft = await this.api.voiceDraft(draft.id)
    }
    if (this.mode.kind !== 'transcribing') return
    if (draft.status === 'ready' && draft.transcript) {
      this.setMode({
        kind: 'voice_review',
        taskId: draft.taskId,
        draft,
        intent: draft.proposedIntent ?? 'progress',
        page: 0,
      })
      return
    }
    const message =
      draft.errorCode === 'NO_SPEECH'
        ? "Didn't catch that. Try again or use the menu."
        : draft.errorCode === 'TOO_LONG'
          ? 'That update is too long to show. Keep it to a sentence or two.'
          : draft.errorCode === 'REVISION_CHANGED'
            ? 'The instruction changed while you were speaking. Review it first.'
            : 'Transcription is not available right now. Use the menu instead.'
    this.setMode({ kind: 'error', message, retry: 'back' })
  }

  private async confirmVoice(): Promise<void> {
    const m = this.mode
    if (m.kind !== 'voice_review') return
    const task = this.find(m.taskId)
    if (!task) return
    await this.withBusy(async () => {
      try {
        const result = await this.api.confirmVoice(m.draft.id, {
          expectedRevision: m.draft.revision,
          intent: m.intent,
          mutationId: this.mutationIdFor(`voice:${m.draft.id}:${m.intent}`),
        })
        this.pendingMutation = null
        this.applyTask(result.task)
        const title =
          m.intent === 'complete'
            ? `COMPLETED v${m.draft.revision}`
            : m.intent === 'decline'
              ? 'DECLINED'
              : m.intent === 'handoff_request'
                ? 'HANDOFF REQUESTED'
                : 'UPDATE RECORDED'
        this.setMode({
          kind: 'result',
          title,
          taskId: task.id,
          note: m.draft.transcript,
          shownAt: Date.now(),
        })
        this.scheduleSync()
      } catch (error) {
        await this.handleMutationError(error, task)
      }
    })
  }
}
