import {
  AudioInputSource,
  CreateStartUpPageContainer,
  type EvenAppBridge,
  MenuContainerProperty,
  MenuItemProperty,
  OsEventTypeList,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
  waitForEvenAppBridge,
} from '@evenrealities/even_hub_sdk'
import { type Layout, menuIdFromItem, sameStructure } from '@floorline/g2-ui'

/** Normalised input. Only events the SDK actually emits are mapped; nothing is synthesised. */
export type DeviceInput =
  | { kind: 'tap'; source: number | null }
  | { kind: 'next' }
  | { kind: 'previous' }
  | { kind: 'double_tap' }
  | { kind: 'menu'; item: string }
  | { kind: 'overlay_open' }
  | { kind: 'overlay_closed' }
  | { kind: 'exit' }

const CALL_TIMEOUT_MS = 6000

function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out`)), CALL_TIMEOUT_MS)),
  ])
}

function toProperty(box: Layout['boxes'][number]): TextContainerProperty {
  return new TextContainerProperty({
    xPosition: box.x,
    yPosition: box.y,
    width: box.width,
    height: box.height,
    borderWidth: box.border,
    borderColor: 13,
    borderRadius: box.radius,
    paddingLength: box.padding,
    containerID: box.id,
    containerName: box.name,
    content: box.content,
    textColor: box.brightness,
    isEventCapture: box.capture ? 1 : 0,
  })
}

/**
 * The only module that touches the Even Hub SDK. Bridge calls are serialised (the docs warn that concurrent
 * calls can drop the BLE link) and every call has a timeout so one flaky hop cannot hang the app.
 */
export class EvenDevice {
  private bridge: EvenAppBridge | null = null
  private created = false
  private current: Layout | null = null
  private chain: Promise<unknown> = Promise.resolve()
  private pending: Layout | null = null
  private rendering = false
  lastRenderAt = 0

  async connect(timeoutMs = 8000): Promise<boolean> {
    try {
      this.bridge = await Promise.race([
        waitForEvenAppBridge(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('bridge timeout')), timeoutMs)),
      ])
      return true
    } catch {
      this.bridge = null
      return false
    }
  }

  get connected(): boolean {
    return this.bridge !== null
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work, work)
    this.chain = next.catch(() => undefined)
    return next
  }

  /** Coalesces renders: while one is in flight only the newest layout is kept. */
  render(layout: Layout): void {
    this.pending = layout
    if (this.rendering) return
    this.rendering = true
    void this.enqueue(async () => {
      try {
        while (this.pending) {
          const next = this.pending
          this.pending = null
          await this.apply(next)
          this.lastRenderAt = performance.now()
        }
      } finally {
        this.rendering = false
      }
    })
  }

  private async apply(layout: Layout): Promise<void> {
    const bridge = this.bridge
    if (!bridge) return
    const textObject = layout.boxes.map(toProperty)
    const menuObject =
      layout.menu.length > 0
        ? new MenuContainerProperty({ menuItems: layout.menu.map((item) => new MenuItemProperty(item)) })
        : undefined
    if (!this.created) {
      const result = await withTimeout(
        bridge.createStartUpPageContainer(
          new CreateStartUpPageContainer({ containerTotalNum: textObject.length, textObject, menuObject }),
        ),
        'createStartUpPageContainer',
      )
      this.created = true
      if (result !== StartUpPageCreateResult.success) {
        // A page already exists (e.g. after a WebView reload); take it over with a rebuild.
        await withTimeout(
          bridge.rebuildPageContainer(
            new RebuildPageContainer({ containerTotalNum: textObject.length, textObject, menuObject }),
          ),
          'rebuild',
        )
      }
      this.current = layout
      return
    }
    if (sameStructure(this.current, layout)) {
      for (const [i, box] of layout.boxes.entries()) {
        if (this.current?.boxes[i]?.content === box.content) continue
        await withTimeout(
          bridge.textContainerUpgrade(
            new TextContainerUpgrade({
              containerID: box.id,
              containerName: box.name,
              content: box.content,
              contentOffset: 0,
              contentLength: 0,
            }),
          ),
          'textContainerUpgrade',
        )
      }
    } else {
      await withTimeout(
        bridge.rebuildPageContainer(
          new RebuildPageContainer({ containerTotalNum: textObject.length, textObject, menuObject }),
        ),
        'rebuild',
      )
    }
    this.current = layout
  }

  subscribe(onInput: (input: DeviceInput) => void, onAudio: (pcm: Uint8Array) => void): () => void {
    if (!this.bridge) return () => undefined
    return this.bridge.onEvenHubEvent((event) => {
      if (event.audioEvent) {
        onAudio(event.audioEvent.audioPcm)
        return
      }
      if (event.menuItemClickEvent) {
        const item = menuIdFromItem(event.menuItemClickEvent.itemID ?? 0)
        if (item) onInput({ kind: 'menu', item })
        return
      }
      if (event.textEvent) {
        const type = event.textEvent.eventType ?? 0
        if (type === OsEventTypeList.SCROLL_BOTTOM_EVENT) onInput({ kind: 'next' })
        else if (type === OsEventTypeList.SCROLL_TOP_EVENT) onInput({ kind: 'previous' })
        return
      }
      if (event.listEvent) return
      if (event.sysEvent) {
        const type = event.sysEvent.eventType ?? OsEventTypeList.CLICK_EVENT
        switch (type) {
          case OsEventTypeList.CLICK_EVENT:
            onInput({ kind: 'tap', source: event.sysEvent.eventSource ?? null })
            break
          case OsEventTypeList.DOUBLE_CLICK_EVENT:
            onInput({ kind: 'double_tap' })
            break
          case OsEventTypeList.FOREGROUND_ENTER_EVENT:
            onInput({ kind: 'overlay_open' })
            break
          case OsEventTypeList.FOREGROUND_EXIT_EVENT:
            onInput({ kind: 'overlay_closed' })
            break
          case OsEventTypeList.ABNORMAL_EXIT_EVENT:
          case OsEventTypeList.SYSTEM_EXIT_EVENT:
            onInput({ kind: 'exit' })
            break
          default:
            break
        }
      }
    })
  }

  startMicrophone(): Promise<boolean> {
    return this.enqueue(async () =>
      this.bridge
        ? withTimeout(this.bridge.audioControl(true, AudioInputSource.Glasses), 'audioControl')
        : false,
    )
  }

  /** Simulator 0.9.5 returns false here even though frames stop, so the result is advisory only. */
  stopMicrophone(): Promise<void> {
    return this.enqueue(async () => {
      if (!this.bridge) return
      await withTimeout(this.bridge.audioControl(false), 'audioControl').catch(() => undefined)
    })
  }

  showExitDialog(): void {
    void this.enqueue(async () => this.bridge?.shutDownPageContainer(1))
  }

  getItem(key: string): Promise<string | null> {
    return this.enqueue(async () => {
      if (!this.bridge) return null
      const value = await withTimeout(this.bridge.getLocalStorage(key), 'getLocalStorage').catch(() => '')
      return value ? value : null
    })
  }

  setItem(key: string, value: string): Promise<void> {
    return this.enqueue(async () => {
      if (!this.bridge) return
      await withTimeout(this.bridge.setLocalStorage(key, value), 'setLocalStorage').catch(() => false)
    })
  }
}
