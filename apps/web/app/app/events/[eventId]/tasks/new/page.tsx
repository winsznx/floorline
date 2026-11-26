'use client'

import { useRouter } from 'next/navigation'
import { useEvent } from '@/components/event-context'
import { CreateTaskForm } from '@/components/tasks'
import { Notice } from '@/components/ui'

export default function NewTaskPage() {
  const { event, members } = useEvent()
  const router = useRouter()
  if (!event.viewer.isCoordinator)
    return <Notice tone="warning">Only coordinators of this event can send assignments.</Notice>
  return (
    <div className="max-w-2xl space-y-6">
      <h2 className="display text-2xl">New assignment</h2>
      {event.status !== 'active' ? (
        <Notice tone="warning">Start the event before sending assignments.</Notice>
      ) : null}
      <CreateTaskForm
        eventId={event.id}
        timeZone={event.timezone}
        members={members}
        onCreated={(task) => router.push(`/app/events/${event.id}/tasks/${task.id}`)}
      />
    </div>
  )
}
