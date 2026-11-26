/** The subset of Bot API objects Floorline reads. Fields follow https://core.telegram.org/bots/api (Bot API 10.5). */

export interface TgUser {
  id: number
  is_bot: boolean
  first_name: string
  last_name?: string
  username?: string
}

export interface TgChat {
  id: number
  type: 'private' | 'group' | 'supergroup' | 'channel'
  title?: string
  username?: string
  first_name?: string
}

export interface TgMessageEntity {
  type: string
  offset: number
  length: number
}

export interface TgMessage {
  message_id: number
  date: number
  edit_date?: number
  chat: TgChat
  from?: TgUser
  text?: string
  entities?: TgMessageEntity[]
  reply_to_message?: TgMessage
  migrate_to_chat_id?: number
  migrate_from_chat_id?: number
  new_chat_members?: TgUser[]
  left_chat_member?: TgUser
}

export interface TgCallbackQuery {
  id: string
  from: TgUser
  message?: TgMessage
  data?: string
  chat_instance: string
}

export interface TgChatMember {
  status: 'creator' | 'administrator' | 'member' | 'restricted' | 'left' | 'kicked'
  user: TgUser
  can_post_messages?: boolean
  is_member?: boolean
}

export interface TgChatMemberUpdated {
  chat: TgChat
  from: TgUser
  date: number
  old_chat_member: TgChatMember
  new_chat_member: TgChatMember
}

export interface TgUpdate {
  update_id: number
  message?: TgMessage
  edited_message?: TgMessage
  callback_query?: TgCallbackQuery
  my_chat_member?: TgChatMemberUpdated
}

export interface InlineKeyboardButton {
  text: string
  callback_data?: string
  url?: string
}

export interface ReplyMarkup {
  inline_keyboard: InlineKeyboardButton[][]
}

export interface SendMessageParams {
  chat_id: string | number
  text: string
  reply_parameters?: { message_id: number; allow_sending_without_reply?: boolean }
  reply_markup?: ReplyMarkup
  link_preview_options?: { is_disabled: boolean }
}

export interface EditMessageTextParams {
  chat_id: string | number
  message_id: number
  text: string
  reply_markup?: ReplyMarkup
  link_preview_options?: { is_disabled: boolean }
}

export const ALLOWED_UPDATES = ['message', 'edited_message', 'callback_query', 'my_chat_member'] as const

export const TELEGRAM_TEXT_LIMIT = 4096
export const CALLBACK_DATA_LIMIT_BYTES = 64
export const CALLBACK_ANSWER_LIMIT = 200
