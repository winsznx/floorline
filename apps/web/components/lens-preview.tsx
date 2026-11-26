import type { ScreenModel } from '@floorline/g2-ui'

/**
 * Browser rendering of the same ScreenModel the glasses build. It approximates the 576 x 288 layout with web fonts,
 * so it is labelled as a preview and never presented as the official simulator.
 */
export function LensPreview({
  screen,
  onTap,
  disabled,
}: {
  screen: ScreenModel
  onTap?: () => void
  disabled?: boolean
}) {
  return (
    <div className="lens aspect-[2/1] w-full p-[2.2%] font-sans text-[clamp(0.62rem,1.6vw,0.95rem)] leading-[1.35] text-lens-glow">
      <div className="flex h-full flex-col">
        <p className="flex justify-between gap-2 opacity-60">
          <span className="truncate">{screen.header}</span>
          {screen.headerRight ? <span className="shrink-0">{screen.headerRight}</span> : null}
        </p>
        <div className="mt-[2%] space-y-[0.2em]" aria-live="polite">
          {screen.body.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lines are positional on the display
            <p key={i}>{line}</p>
          ))}
        </div>
        {screen.primary ? (
          <button
            type="button"
            onClick={onTap}
            disabled={disabled || !screen.primary.enabled || !onTap}
            className="mt-auto w-full rounded-[8px] border-2 border-lens-glow/90 py-[1.4%] text-center tracking-wide text-lens-glow enabled:hover:bg-lens-glow/10 disabled:opacity-50"
          >
            {screen.primary.enabled ? screen.primary.label : `(${screen.primary.label})`}
          </button>
        ) : null}
      </div>
    </div>
  )
}
