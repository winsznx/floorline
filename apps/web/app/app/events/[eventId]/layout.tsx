import { EventScope } from '@/components/event-context'

export default async function EventLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ eventId: string }>
}) {
  const { eventId } = await params
  return <EventScope eventId={eventId}>{children}</EventScope>
}
