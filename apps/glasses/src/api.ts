import type { QueueResponse, TaskView, VoiceDraft, VoiceIntent } from '@floorline/g2-ui'

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly data: { currentTask?: TaskView } | null = null,
  ) {
    super(message)
  }
}

/** No response at all: the request may or may not have reached the server. */
export class NetworkError extends Error {}

export interface Tokens {
  accessToken: string
  accessExpiresAt: string
  refreshToken: string
  eventId: string
}

export interface ActionResult {
  appliedRevision: number
  replayed: boolean
  noChange: boolean
  task: TaskView | null
}

export function newMutationId(): string {
  return `g2_${crypto.randomUUID().replaceAll('-', '')}`
}

export class Api {
  private tokens: Tokens | null = null
  private refreshing: Promise<void> | null = null
  onTokens: (tokens: Tokens | null) => void = () => undefined

  constructor(readonly baseUrl: string) {}

  setTokens(tokens: Tokens | null): void {
    this.tokens = tokens
  }

  get eventId(): string | null {
    return this.tokens?.eventId ?? null
  }

  get paired(): boolean {
    return this.tokens !== null
  }

  private async raw(
    method: string,
    path: string,
    body?: unknown,
    auth = true,
    binary?: Uint8Array,
  ): Promise<Response> {
    const headers: Record<string, string> = {}
    if (binary) headers['content-type'] = 'application/octet-stream'
    else if (body !== undefined) headers['content-type'] = 'application/json'
    if (auth && this.tokens) headers.authorization = `Bearer ${this.tokens.accessToken}`
    try {
      return await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: binary ? (binary as BodyInit) : body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(binary ? 20_000 : 10_000),
      })
    } catch {
      throw new NetworkError('No connection')
    }
  }

  private async refresh(): Promise<void> {
    if (!this.tokens) throw new ApiError(401, 'AUTH_REQUIRED', 'Pair again')
    if (!this.refreshing) {
      const refreshToken = this.tokens.refreshToken
      this.refreshing = (async () => {
        const res = await this.raw('POST', '/v1/auth/refresh', { refreshToken }, false)
        const json = (await res.json().catch(() => null)) as {
          data?: Tokens
          error?: { code: string; message: string }
        } | null
        if (!res.ok || !json?.data) {
          this.tokens = null
          this.onTokens(null)
          throw new ApiError(
            res.status,
            json?.error?.code ?? 'AUTH_REQUIRED',
            json?.error?.message ?? 'Pair again',
          )
        }
        this.tokens = json.data
        this.onTokens(json.data)
      })().finally(() => {
        this.refreshing = null
      })
    }
    await this.refreshing
  }

  private async request<T>(method: string, path: string, body?: unknown, binary?: Uint8Array): Promise<T> {
    if (this.tokens && Date.parse(this.tokens.accessExpiresAt) - Date.now() < 30_000) await this.refresh()
    let res = await this.raw(method, path, body, true, binary)
    if (res.status === 401 && this.tokens) {
      await this.refresh()
      res = await this.raw(method, path, body, true, binary)
    }
    const json = (await res.json().catch(() => null)) as {
      data?: T
      error?: { code: string; message: string }
    } | null
    if (!res.ok) {
      throw new ApiError(
        res.status,
        json?.error?.code ?? 'SERVICE_UNAVAILABLE',
        json?.error?.message ?? 'Request failed',
        (json?.data as { currentTask?: TaskView }) ?? null,
      )
    }
    return json!.data as T
  }

  async createPairing(): Promise<{
    challengeId: string
    code: string
    pollingSecret: string
    expiresAt: string
  }> {
    const res = await this.raw('POST', '/v1/pairing/challenges', {}, false)
    const json = (await res.json().catch(() => null)) as {
      data?: { challengeId: string; code: string; pollingSecret: string; expiresAt: string }
      error?: { code: string; message: string }
    } | null
    if (!res.ok || !json?.data)
      throw new ApiError(
        res.status,
        json?.error?.code ?? 'SERVICE_UNAVAILABLE',
        json?.error?.message ?? 'Pairing unavailable',
      )
    return json.data
  }

  async pollPairing(
    challengeId: string,
    pollingSecret: string,
  ): Promise<{ state: string } & Partial<Tokens>> {
    const res = await this.raw('POST', '/v1/pairing/poll', { challengeId, pollingSecret }, false)
    const json = (await res.json().catch(() => null)) as {
      data?: { state: string } & Partial<Tokens>
      error?: { code: string; message: string }
    } | null
    if (!res.ok || !json?.data)
      throw new ApiError(
        res.status,
        json?.error?.code ?? 'SERVICE_UNAVAILABLE',
        json?.error?.message ?? 'Pairing failed',
      )
    return json.data
  }

  queue(): Promise<QueueResponse> {
    return this.request('GET', `/v1/events/${this.eventId}/queue`)
  }

  task(taskId: string): Promise<TaskView> {
    return this.request('GET', `/v1/events/${this.eventId}/tasks/${taskId}`)
  }

  me(): Promise<{
    user: { id: string; label: string }
    events: { id: string; name: string; label: string | null; memberCode: string | null }[]
  }> {
    return this.request('GET', '/v1/me')
  }

  eventSummary(): Promise<{
    name: string
    status: string
    viewer: { voiceConsent: boolean }
    settings: { voiceEnabled: boolean }
  }> {
    return this.request('GET', `/v1/events/${this.eventId}`)
  }

  version(): Promise<{ features: { voice: boolean } }> {
    return this.request('GET', '/v1/version')
  }

  action(
    taskId: string,
    body: { action: string; expectedRevision: number; note?: string | null; mutationId: string },
  ): Promise<ActionResult> {
    return this.request('POST', `/v1/events/${this.eventId}/tasks/${taskId}/actions`, body)
  }

  handoff(
    taskId: string,
    offerId: string,
    body: { decision: 'accept' | 'decline'; expectedRevision: number; mutationId: string },
  ): Promise<ActionResult> {
    return this.request(
      'POST',
      `/v1/events/${this.eventId}/tasks/${taskId}/handoffs/${offerId}/actions`,
      body,
    )
  }

  consent(consent: boolean): Promise<unknown> {
    return this.request('POST', `/v1/events/${this.eventId}/voice-consent`, { consent })
  }

  uploadVoice(
    taskId: string,
    expectedRevision: number,
    clientDraftId: string,
    pcm: Uint8Array,
  ): Promise<VoiceDraft> {
    return this.request(
      'POST',
      `/v1/events/${this.eventId}/tasks/${taskId}/voice-drafts?expectedRevision=${expectedRevision}&clientDraftId=${clientDraftId}`,
      undefined,
      pcm,
    )
  }

  voiceDraft(draftId: string): Promise<VoiceDraft> {
    return this.request('GET', `/v1/events/${this.eventId}/voice-drafts/${draftId}`)
  }

  confirmVoice(
    draftId: string,
    body: { expectedRevision: number; intent: VoiceIntent; mutationId: string },
  ): Promise<ActionResult> {
    return this.request('POST', `/v1/events/${this.eventId}/voice-drafts/${draftId}/confirm`, body)
  }

  cancelVoice(draftId: string): Promise<unknown> {
    return this.request('DELETE', `/v1/events/${this.eventId}/voice-drafts/${draftId}`)
  }

  heartbeat(): Promise<unknown> {
    return this.request('POST', `/v1/events/${this.eventId}/session/heartbeat`, {})
  }

  realtimeTicket(): Promise<{ ticket: string }> {
    return this.request('POST', '/v1/realtime/tickets', { eventId: this.eventId })
  }

  async signOut(sessionId: string | null): Promise<void> {
    if (sessionId) await this.request('DELETE', `/v1/devices/${sessionId}`).catch(() => undefined)
    this.tokens = null
    this.onTokens(null)
  }

  session(): Promise<{ sessionId: string; eventId: string; userId: string }> {
    return this.request('GET', '/v1/session')
  }
}
