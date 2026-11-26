import { ConsoleProviders } from '@/components/console'

export const metadata = { title: 'Console' }

export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  return <ConsoleProviders>{children}</ConsoleProviders>
}
