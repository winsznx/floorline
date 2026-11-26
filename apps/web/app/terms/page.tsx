import { LegalPage } from '@/components/legal'

export const metadata = { title: 'Terms' }

export default function Terms() {
  return (
    <LegalPage title="Terms of use" updated="27 November 2026">
      <p>Floorline is provided as a hackathon project, as is, with no warranty and no service level.</p>
      <h2>Not for emergencies</h2>
      <p>
        Do not use Floorline for emergencies, safety-critical instructions or dispatch. Messages can be
        delayed, the glasses only show Floorline while it is open, and delivery to Telegram can fail or be
        uncertain. Keep your radio and safety procedures in place.
      </p>
      <h2>Your responsibilities</h2>
      <ul className="list-disc space-y-1 pl-5">
        <li>Only link Telegram groups you administer, and tell members the bot is there.</li>
        <li>Only invite people who have agreed to receive instructions this way.</li>
        <li>Follow Telegram’s terms and the rules of the venues and events you work at.</li>
      </ul>
      <h2>Completion is self-reported</h2>
      <p>
        When someone marks a task complete, Floorline records what they said. It does not verify that the work
        happened.
      </p>
      <h2>The demo</h2>
      <p>
        The public demo uses staged people and a staged group. Demo data is deleted automatically after it
        expires.
      </p>
    </LegalPage>
  )
}
