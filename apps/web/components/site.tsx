import Link from 'next/link'

export function Wordmark({ className = '' }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <svg width="22" height="22" viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="7" fill="#234d36" />
        <path d="M8 21h16" stroke="#f4f5f1" strokeWidth="3" strokeLinecap="round" />
        <path d="M8 13h10" stroke="#f4f5f1" strokeWidth="3" strokeLinecap="round" />
        <circle cx="23.5" cy="12.5" r="2.5" fill="#c98a12" />
      </svg>
      <span className="display text-[1.15rem] tracking-tight">Floorline</span>
    </span>
  )
}

const NAV = [
  { href: '/#how', label: 'How it works' },
  { href: '/demo', label: 'Demo' },
  { href: '/docs', label: 'Docs' },
]

export function SiteHeader() {
  return (
    <header className="border-b border-rule bg-paper/95 backdrop-blur supports-[backdrop-filter]:bg-paper/80 sticky top-0 z-20">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <Link href="/" aria-label="Floorline home">
          <Wordmark />
        </Link>
        <nav aria-label="Main" className="flex items-center gap-1 text-sm">
          {NAV.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="hidden rounded-md px-3 py-2 text-ink-soft hover:bg-forest-wash sm:inline-block"
            >
              {item.label}
            </Link>
          ))}
          <Link
            href="/app"
            className="rounded-md bg-forest px-3 py-2 font-medium text-paper hover:bg-forest-deep"
          >
            Open console
          </Link>
        </nav>
      </div>
    </header>
  )
}

export function SiteFooter() {
  const repo = process.env.NEXT_PUBLIC_REPO_URL
  return (
    <footer className="border-t border-rule">
      <div className="mx-auto grid max-w-6xl gap-8 px-4 py-10 text-sm text-muted sm:grid-cols-[1fr_auto] sm:px-6">
        <div className="space-y-2">
          <Wordmark className="text-ink" />
          <p className="max-w-md">
            Built for the Heads Up: Even Realities hackathon. Not affiliated with Even Realities or Telegram.
            Not for emergencies or safety-critical dispatch.
          </p>
        </div>
        <nav aria-label="Footer" className="grid grid-cols-2 gap-x-8 gap-y-2 sm:grid-cols-3">
          <Link href="/docs" className="hover:text-ink">
            Docs
          </Link>
          <Link href="/demo" className="hover:text-ink">
            Demo
          </Link>
          <Link href="/app" className="hover:text-ink">
            Console
          </Link>
          {repo ? (
            <a href={repo} className="hover:text-ink">
              Source code
            </a>
          ) : null}
          <Link href="/privacy" className="hover:text-ink">
            Privacy
          </Link>
          <Link href="/terms" className="hover:text-ink">
            Terms
          </Link>
        </nav>
      </div>
    </footer>
  )
}

/** A real frame captured from the official Even Hub simulator, shown on a lens-coloured ground. */
export function LensFrame({ src, alt, caption }: { src: string; alt: string; caption?: string }) {
  return (
    <figure className="space-y-2">
      <div className="lens p-2">
        {/* biome-ignore lint/performance/noImgElement: fixed-size simulator captures must stay pixel-exact */}
        <img src={src} alt={alt} width={576} height={288} className="block h-auto w-full" />
      </div>
      {caption ? <figcaption className="text-xs text-muted">{caption}</figcaption> : null}
    </figure>
  )
}

/** Renders a bot or person message the way it reads in a Telegram group. */
export function ChatMessage({
  author,
  text,
  time,
  bot = false,
  buttons = [],
}: {
  author: string
  text: string
  time?: string
  bot?: boolean
  buttons?: string[]
}) {
  return (
    <div className="max-w-md rounded-lg border border-rule bg-sheet px-3 py-2 text-[0.9rem] leading-snug shadow-[0_1px_0_rgba(22,33,27,0.04)]">
      <p className="mb-0.5 flex items-baseline justify-between gap-3 text-xs">
        <span className={bot ? 'font-semibold text-forest' : 'font-semibold text-ink'}>{author}</span>
        {time ? <span className="text-muted">{time}</span> : null}
      </p>
      <p className="whitespace-pre-line">{text}</p>
      {buttons.length > 0 ? (
        <div className="mt-2 grid grid-cols-2 gap-1">
          {buttons.map((b) => (
            <span
              key={b}
              className="rounded-md bg-forest-wash px-2 py-1 text-center text-xs font-medium text-forest"
            >
              {b}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}
