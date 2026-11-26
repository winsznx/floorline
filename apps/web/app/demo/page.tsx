import { SiteFooter, SiteHeader } from '@/components/site'
import { Demo } from './demo'

export const metadata = {
  title: 'Live demo',
  description:
    'Run the Floorline loop in an isolated staged event: assign, accept, change, reject a stale tap, reconfirm and complete.',
}

export default function DemoPage() {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
        <Demo />
      </main>
      <SiteFooter />
    </>
  )
}
