/** Screen identifiers from the product spec (G01 to G20). */
export type ScreenId =
  | 'G01_boot'
  | 'G02_pair'
  | 'G03_event'
  | 'G04_empty'
  | 'G05_new'
  | 'G06_accepted'
  | 'G07_changed'
  | 'G08_details'
  | 'G09_voice_ready'
  | 'G10_recording'
  | 'G11_transcribing'
  | 'G12_voice_review'
  | 'G13_confirm'
  | 'G14_offer'
  | 'G15_result'
  | 'G16_offline'
  | 'G17_error'
  | 'G18_obsolete'
  | 'G19_consent'
  | 'G20_ended'

export type MenuId =
  | 'details'
  | 'report'
  | 'complete'
  | 'decline'
  | 'handoff_request'
  | 'decline_offer'
  | 'next'
  | 'refresh'
  | 'back'
  | 'sign_out'

export interface MenuItem {
  id: MenuId
  label: string
}

/** What a deliberate tap does on this exact rendering. Bound to the task and revision that were on screen. */
export interface PrimaryAction {
  label: string
  kind: string
  taskId?: string
  revision?: number
  offerId?: string
  enabled: boolean
}

export interface ScreenModel {
  id: ScreenId
  header: string
  headerRight?: string
  body: string[]
  primary: PrimaryAction | null
  menu: MenuItem[]
  /** True when the content asks for a decision; taps that arrive right after it appears are dropped. */
  decision: boolean
  /** Text-only refresh (timers, delivery state) that should not cause a full page rebuild. */
  page?: { index: number; count: number }
}
