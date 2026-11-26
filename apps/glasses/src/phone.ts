import type { ScreenModel } from '@floorline/g2-ui'

export interface PhoneState {
  screen: ScreenModel
  eventName: string | null
  userLabel: string | null
  online: boolean
  lastSync: string | null
  pairing: { code: string; url: string } | null
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/**
 * The phone side of the plugin. The glasses carry the work; this page only explains state and mirrors what the
 * lenses show, so a wearer can check pairing or sync without guessing.
 */
export class PhoneView {
  private readonly root: HTMLElement

  constructor(root: HTMLElement) {
    this.root = root
  }

  update(state: PhoneState): void {
    this.root.replaceChildren()
    const header = el('header', 'ph-header')
    header.append(
      el('p', 'ph-mark', 'Floorline'),
      el(
        'p',
        `ph-status ${state.online ? 'is-online' : 'is-offline'}`,
        state.online ? 'Connected' : 'Offline',
      ),
    )
    this.root.append(header)

    if (state.pairing) {
      const card = el('section', 'ph-card')
      card.append(
        el('p', 'ph-label', 'Pair these glasses'),
        el('p', 'ph-code', state.pairing.code),
        el(
          'p',
          'ph-copy',
          `Open ${state.pairing.url} on any device, sign in with Telegram and enter this code. The code is also on your lenses.`,
        ),
      )
      this.root.append(card)
    } else if (state.eventName) {
      const card = el('section', 'ph-card')
      card.append(el('p', 'ph-label', 'Event'), el('p', 'ph-title', state.eventName))
      if (state.userLabel) card.append(el('p', 'ph-copy', `Signed in as ${state.userLabel}`))
      if (state.lastSync) card.append(el('p', 'ph-meta', `Last sync ${state.lastSync}`))
      this.root.append(card)
    }

    const mirror = el('section', 'ph-mirror')
    mirror.setAttribute('aria-label', 'What your glasses show')
    mirror.append(el('p', 'ph-label', 'On your glasses'))
    const lens = el('div', 'ph-lens')
    lens.append(
      el('p', 'ph-lens-head', [state.screen.header, state.screen.headerRight].filter(Boolean).join('   ')),
    )
    for (const line of state.screen.body) lens.append(el('p', 'ph-lens-line', line))
    if (state.screen.primary)
      lens.append(
        el(
          'p',
          `ph-lens-action${state.screen.primary.enabled ? '' : ' is-disabled'}`,
          state.screen.primary.label,
        ),
      )
    mirror.append(lens)
    this.root.append(mirror)

    const help = el('section', 'ph-help')
    help.append(
      el(
        'p',
        'ph-meta',
        'Tap the temple or ring to act. Swipe to move between tasks. Tap then hold for more options. Double tap to go back.',
      ),
      el(
        'p',
        'ph-meta',
        'Floorline only shows updates while it is open on your glasses. It is not for emergencies.',
      ),
    )
    this.root.append(help)
  }

  fatal(message: string): void {
    this.root.replaceChildren()
    const card = el('section', 'ph-card')
    card.append(el('p', 'ph-mark', 'Floorline'), el('p', 'ph-copy', message))
    this.root.append(card)
  }
}
