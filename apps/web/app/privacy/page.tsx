import { LegalPage } from '@/components/legal'

export const metadata = { title: 'Privacy' }

export default function Privacy() {
  return (
    <LegalPage title="Privacy notice" updated="27 November 2026">
      <p>
        Floorline is a hackathon project. This notice describes what the software does with data. It has not
        been reviewed by a lawyer and makes no claim of regulatory compliance.
      </p>
      <h2>What we collect</h2>
      <ul className="list-disc space-y-1 pl-5">
        <li>
          Your numeric Telegram id, display name and username, when you sign in, join an event or use a
          command.
        </li>
        <li>Membership of organisations and events, and your role in them.</li>
        <li>
          Instructions sent through Floorline, every version of them, and who accepted, declined, updated or
          completed them.
        </li>
        <li>Delivery records for the messages the bot posts.</li>
        <li>
          Paired glasses: a label you choose and when they were last connected. No location, camera or motion
          data.
        </li>
      </ul>
      <h2>What we do not collect</h2>
      <p>
        The bot runs in Telegram’s privacy mode. It does not read ordinary group conversation, scrape contacts
        or store messages that are not addressed to it. Floorline never records audio unless you tap to start
        a recording.
      </p>
      <h2>Voice and language models</h2>
      <p>
        When you record a spoken update, the audio is sent to the configured speech-to-text provider, stored
        encrypted only until it is transcribed, and deleted within 15 minutes at most. The transcript is shown
        to you and kept only if you send it. If an event allows natural-language assignments, the instruction
        text is sent to the configured language model provider to propose fields; a coordinator confirms every
        draft. Both features can be turned off per event.
      </p>
      <h2>Retention</h2>
      <p>
        Event records are kept for 90 days after an event by default. Unconfirmed drafts expire after 10
        minutes. Server logs are kept for 14 days and do not contain message text. Messages already posted in
        your Telegram group stay in Telegram.
      </p>
      <h2>Who can see what</h2>
      <p>
        Coordinators and owners of an event see its tasks and history. Staff see their own tasks. Everyone in
        the linked Telegram group sees the bot’s status messages there.
      </p>
      <h2>Your choices</h2>
      <p>
        You can sign glasses out from your account page, withdraw voice consent, and ask your organisation’s
        owner to export or delete event data. Questions can be raised as an issue on the project repository.
      </p>
    </LegalPage>
  )
}
