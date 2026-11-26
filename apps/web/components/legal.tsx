import { SiteFooter, SiteHeader } from './site'

export function LegalPage({
  title,
  updated,
  children,
}: {
  title: string
  updated: string
  children: React.ReactNode
}) {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto max-w-[44rem] space-y-5 px-4 py-12 leading-relaxed text-ink-soft sm:px-6 [&_h2]:pt-4 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-ink">
        <h1 className="display text-[2.6rem] text-ink">{title}</h1>
        <p className="text-sm text-muted">Last updated {updated}</p>
        {children}
      </main>
      <SiteFooter />
    </>
  )
}
