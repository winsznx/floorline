import type {
  EditMessageTextParams,
  SendMessageParams,
  TgChatMember,
  TgMessage,
  TgUpdate,
  TgUser,
} from './types'

/**
 * How a failed call should be treated by the outbox.
 * - retry: Telegram refused before executing (flood control); safe to retry after `retryAfterSeconds`.
 * - permanent: Telegram rejected the request (bad chat, no rights); retrying will not help.
 * - ambiguous: the request may have executed (timeout, dropped connection, 5xx); never retry blindly.
 */
export type TelegramFailureKind = 'retry' | 'permanent' | 'ambiguous'

export class TelegramError extends Error {
  constructor(
    readonly kind: TelegramFailureKind,
    readonly errorCode: number | null,
    readonly description: string,
    readonly retryAfterSeconds: number | null = null,
    readonly migrateToChatId: number | null = null,
  ) {
    super(`Telegram ${kind}: ${errorCode ?? 'network'} ${description}`)
    this.name = 'TelegramError'
  }
}

interface ApiEnvelope<T> {
  ok: boolean
  result?: T
  error_code?: number
  description?: string
  parameters?: { retry_after?: number; migrate_to_chat_id?: number }
}

export interface TelegramClientOptions {
  token: string
  baseUrl?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

export class TelegramClient {
  private readonly base: string
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch

  constructor(private readonly options: TelegramClientOptions) {
    if (!/^\d+:[A-Za-z0-9_-]{30,}$/.test(options.token))
      throw new Error('TELEGRAM_BOT_TOKEN has an unexpected format')
    this.base = `${options.baseUrl ?? 'https://api.telegram.org'}/bot${options.token}`
    this.timeoutMs = options.timeoutMs ?? 10_000
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  get botId(): string {
    return this.options.token.split(':')[0]!
  }

  async call<T>(method: string, params: object = {}, timeoutMs = this.timeoutMs): Promise<T> {
    let response: Response
    try {
      response = await this.fetchImpl(`${this.base}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      const reason = error instanceof Error ? error.name : 'network'
      throw new TelegramError('ambiguous', null, `request did not complete (${reason})`)
    }
    let envelope: ApiEnvelope<T>
    try {
      envelope = (await response.json()) as ApiEnvelope<T>
    } catch {
      throw new TelegramError(
        response.status >= 500 ? 'ambiguous' : 'permanent',
        response.status,
        'unreadable response',
      )
    }
    if (envelope.ok && envelope.result !== undefined) return envelope.result
    const code = envelope.error_code ?? response.status
    const description = envelope.description ?? 'unknown error'
    if (code === 429) {
      throw new TelegramError('retry', code, description, envelope.parameters?.retry_after ?? 5)
    }
    if (code >= 500) throw new TelegramError('ambiguous', code, description)
    throw new TelegramError(
      'permanent',
      code,
      description,
      null,
      envelope.parameters?.migrate_to_chat_id ?? null,
    )
  }

  getMe(): Promise<TgUser> {
    return this.call<TgUser>('getMe')
  }

  sendMessage(params: SendMessageParams): Promise<TgMessage> {
    return this.call<TgMessage>('sendMessage', params)
  }

  editMessageText(params: EditMessageTextParams): Promise<TgMessage | true> {
    return this.call<TgMessage | true>('editMessageText', params)
  }

  answerCallbackQuery(params: {
    callback_query_id: string
    text?: string
    show_alert?: boolean
  }): Promise<true> {
    return this.call<true>('answerCallbackQuery', params)
  }

  getChatAdministrators(chatId: string | number): Promise<TgChatMember[]> {
    return this.call<TgChatMember[]>('getChatAdministrators', { chat_id: chatId })
  }

  getChatMember(chatId: string | number, userId: string | number): Promise<TgChatMember> {
    return this.call<TgChatMember>('getChatMember', { chat_id: chatId, user_id: userId })
  }

  getUpdates(params: {
    offset?: number
    timeout?: number
    allowed_updates?: readonly string[]
  }): Promise<TgUpdate[]> {
    return this.call<TgUpdate[]>('getUpdates', params, ((params.timeout ?? 0) + 10) * 1000)
  }

  setWebhook(params: {
    url: string
    secret_token: string
    allowed_updates: readonly string[]
    drop_pending_updates?: boolean
    max_connections?: number
  }): Promise<true> {
    return this.call<true>('setWebhook', params)
  }

  deleteWebhook(dropPendingUpdates = false): Promise<true> {
    return this.call<true>('deleteWebhook', { drop_pending_updates: dropPendingUpdates })
  }

  getWebhookInfo(): Promise<{
    url: string
    pending_update_count: number
    last_error_date?: number
    last_error_message?: string
  }> {
    return this.call('getWebhookInfo')
  }

  setMyCommands(
    commands: { command: string; description: string }[],
    scope?: { type: string },
  ): Promise<true> {
    return this.call<true>('setMyCommands', scope ? { commands, scope } : { commands })
  }

  setChatMenuButton(params: {
    menu_button: { type: 'web_app'; text: string; web_app: { url: string } }
  }): Promise<true> {
    return this.call<true>('setChatMenuButton', params)
  }
}

export function displayName(user: Pick<TgUser, 'first_name' | 'last_name'>): string {
  return [user.first_name, user.last_name].filter(Boolean).join(' ').slice(0, 40)
}
