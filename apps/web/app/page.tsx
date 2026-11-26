import { formatAcceptance, formatAssignment, formatRevision, type MessageTask } from '@floorline/domain'
import Link from 'next/link'
import { ChatMessage, LensFrame, SiteFooter, SiteHeader } from '@/components/site'

const NOW = Date.parse('2026-11-27T09:50:00Z')
const base: MessageTask = {
  reference: 'FL-0042',
  revision: 1,
  instruction: {
    action: 'Escort next speaker',
    location: 'Room A',
    dueAt: '2026-11-27T10:20:00Z',
    priority: 'normal',
    note: null,
    assigneeUserId: 'sam',
  },
  assigneeLabel: 'Sam',
  timeZone: 'Asia/Dubai',
}
const v2: MessageTask = { ...base, revision: 2, instruction: { ...base.instruction, location: 'Room B' } }

const assignmentText = formatAssignment(base, NOW)
const acceptText = formatAcceptance(base, 'Sam', NOW)
const revisionText = formatRevision(
  v2,
  [{ field: 'location', before: 'Room A', after: 'Room B' }],
  1,
  NOW,
  () => 'Sam',
)
const reacceptText = formatAcceptance(v2, 'Sam', NOW)

const STEPS = [
  {
    title: 'Send',
    body: 'A coordinator types one command in the event group they already use. Floorline posts the assignment with its reference and version.',
    art: <ChatMessage author="Floorline" bot text={assignmentText} buttons={['Accept v1', 'Decline']} />,
  },
  {
    title: 'Accept',
    body: 'The instruction appears on the wearer’s G2. One tap accepts version 1, and the group sees who accepted which version.',
    art: (
      <div className="space-y-2">
        <LensFrame
          src="/frames/00-new-v1.png"
          alt="G2 display: NEW FL-0001 v1, Escort next speaker, Room A, Accept"
        />
        <ChatMessage author="Floorline" bot text={acceptText} />
      </div>
    ),
  },
  {
    title: 'Change',
    body: 'The room moves. The coordinator revises it in Telegram. The earlier acceptance stays in the record but no longer counts as current.',
    art: <ChatMessage author="Floorline" bot text={revisionText} buttons={['Confirm v2', 'Decline']} />,
  },
  {
    title: 'Reconfirm',
    body: 'The glasses show only what changed, Was and Now, and ask for version 2. A tap that was meant for version 1 is rejected.',
    art: (
      <LensFrame
        src="/frames/02-changed-v2-card.png"
        alt="G2 display: CHANGED FL-0001 v2. Was Room A, Now Room B. You accepted v1. Confirm version 2."
      />
    ),
  },
  {
    title: 'Complete',
    body: 'A short spoken update is transcribed and shown back before anything is sent. Completion is posted as self-reported.',
    art: (
      <ChatMessage
        author="Floorline"
        bot
        text={'FL-0042 · v2 completed by Sam (self-reported) via Floorline.\nSpeaker is seated in Room B.'}
      />
    ),
  },
]

export default function Home() {
  return (
    <>
      <SiteHeader />
      <main>
        <section className="mx-auto grid max-w-6xl gap-12 px-4 pb-16 pt-12 sm:px-6 md:grid-cols-[1.05fr_1fr] md:pt-20">
          <div className="flex flex-col justify-center">
            <h1 className="display text-[3.1rem] sm:text-[4.4rem]">Keep the floor moving.</h1>
            <p className="mt-6 max-w-[34rem] text-lg leading-relaxed text-ink-soft">
              Confirm changing event instructions on Even G2 while your team stays on Telegram. When a room or
              time changes, the old yes stops counting and the wearer confirms the new version with one tap.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link
                href="/demo"
                className="rounded-md bg-forest px-5 py-3 font-medium text-paper hover:bg-forest-deep"
              >
                See the live demo
              </Link>
              <Link
                href="/docs"
                className="rounded-md border border-rule-strong px-5 py-3 font-medium hover:bg-sheet"
              >
                Read the docs
              </Link>
            </div>
          </div>
          <section className="space-y-3" aria-label="The loop in one change">
            <ChatMessage
              author="Floorline"
              bot
              time="13:50"
              text={revisionText}
              buttons={['Confirm v2', 'Decline']}
            />
            <LensFrame
              src="/frames/02-changed-v2-card.png"
              alt="Even G2 display showing the changed instruction and Confirm version 2"
              caption="Captured from the official Even Hub simulator. Staged event."
            />
            <ChatMessage author="Floorline" bot time="13:51" text={reacceptText} />
          </section>
        </section>

        <section className="border-y border-rule bg-sheet">
          <div className="mx-auto grid max-w-6xl gap-10 px-4 py-16 sm:px-6 md:grid-cols-[1fr_1.1fr]">
            <div>
              <h2 className="display text-[2.2rem] sm:text-[2.8rem]">
                A thumbs-up for Room A is not a yes to Room B.
              </h2>
              <p className="mt-5 max-w-prose leading-relaxed text-ink-soft">
                A speaker liaison is walking a guest through a crowd when the room changes. Their earlier
                reply still sits in the chat, so the coordinator can’t tell whether they saw the change. They
                chase by message, by radio, or in person, and the liaison stops to pull out a phone.
              </p>
            </div>
            <figure
              className="rounded-lg border border-rule bg-paper p-5 pl-8"
              aria-label="Staged example of a group chat"
            >
              <ol className="space-y-3 text-[0.95rem]">
                <li>
                  <span className="text-muted">13:38 Maya</span> Sam, take the next speaker to Room A by 14:20
                </li>
                <li>
                  <span className="text-muted">13:39 Sam</span> ok
                </li>
                <li className="rev-mark rev-bar -ml-2 rounded-sm px-2 py-1">
                  <span className="text-muted">13:50 Maya</span> Change: Room B, Room A is overrunning
                </li>
                <li>
                  <span className="text-muted">14:04 Maya</span> Sam? did you see Room B
                </li>
              </ol>
              <p className="mt-4 text-xs text-muted">
                Staged example. The reply at 13:39 was to the old room.
              </p>
            </figure>
          </div>
        </section>

        <section id="how" className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
          <h2 className="display text-[2.2rem] sm:text-[2.8rem]">How it works</h2>
          <ol className="mt-10 space-y-12">
            {STEPS.map((step, i) => (
              <li
                key={step.title}
                className="grid gap-6 border-t border-rule pt-8 md:grid-cols-[3rem_1fr_1.1fr]"
              >
                <span className="display text-2xl text-muted" aria-hidden="true">
                  {i + 1}
                </span>
                <div>
                  <h3 className="display text-2xl">{step.title}</h3>
                  <p className="mt-2 max-w-prose leading-relaxed text-ink-soft">{step.body}</p>
                </div>
                <div>{step.art}</div>
              </li>
            ))}
          </ol>
        </section>

        <section className="border-y border-rule bg-sheet">
          <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
            <h2 className="display text-[2.2rem] sm:text-[2.8rem]">Built for the people on the floor</h2>
            <div className="mt-10 grid gap-10 md:grid-cols-3">
              <div>
                <h3 className="font-semibold">Coordinators stay in Telegram</h3>
                <p className="mt-2 leading-relaxed text-ink-soft">
                  Assign, revise, hand off and cancel with commands in the group, or from the console and the
                  Mini App. Every reply names the person and the exact version they accepted.
                </p>
              </div>
              <div>
                <h3 className="font-semibold">Liaisons and runners wear G2</h3>
                <p className="mt-2 leading-relaxed text-ink-soft">
                  The people moving through the venue get one instruction at a time, a single tap to accept,
                  and a short spoken update instead of typing.
                </p>
              </div>
              <div>
                <h3 className="font-semibold">Everyone else needs no hardware</h3>
                <p className="mt-2 leading-relaxed text-ink-soft">
                  Staff without glasses use the buttons under each message or /accept in the group. Same
                  versions, same rules, same record.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section className="mx-auto grid max-w-6xl gap-12 px-4 py-16 sm:px-6 md:grid-cols-2">
          <div>
            <h2 className="display text-[2.2rem] sm:text-[2.8rem]">What we checked, and what we didn’t</h2>
            <ul className="mt-6 space-y-4 leading-relaxed text-ink-soft">
              <li>
                Every acceptance is stored against one immutable version. A tap for an older version gets
                refused, on the glasses and in Telegram. We raced revisions against completions in automated
                tests on a real database, and a stale tap against a live revision in the simulator.
              </li>
              <li>
                Telegram delivery is tracked separately from acceptance. If we can’t tell whether a message
                arrived, the console says so instead of sending it twice.
              </li>
              <li>
                Tested in the official Even Hub simulator. Physical G2 and R1 hardware have not been tested
                yet.
              </li>
            </ul>
          </div>
          <div className="space-y-4">
            <LensFrame
              src="/frames/04-stale-tap-rejected.png"
              alt="G2 display: CHANGED AGAIN. FL-0001 is now v4. Your tap was not recorded."
              caption="A tap aimed at v3 arrived after v4 was committed. The server refused it."
            />
            <ul className="space-y-2 text-sm text-muted">
              <li>Works only while Floorline is open on the glasses. It cannot pop up over other apps.</li>
              <li>Not for emergencies, safety calls or dispatch.</li>
              <li>The bot reads only commands addressed to it, not your group’s conversation.</li>
            </ul>
          </div>
        </section>

        <section className="border-t border-rule bg-forest text-paper">
          <div className="mx-auto grid max-w-6xl gap-10 px-4 py-16 sm:px-6 md:grid-cols-[1fr_1.2fr]">
            <h2 className="display text-[2.2rem] sm:text-[2.8rem]">Set up an event in three moves</h2>
            <ol className="space-y-5">
              <li className="border-t border-paper/20 pt-4">
                <p className="font-semibold">Sign in with Telegram and create the event</p>
                <p className="mt-1 text-paper/80">
                  Add the Floorline bot to your event group and link it with a one-time code.
                </p>
              </li>
              <li className="border-t border-paper/20 pt-4">
                <p className="font-semibold">Invite your staff</p>
                <p className="mt-1 text-paper/80">
                  Each person joins through the bot, so their Telegram account is their identity.
                </p>
              </li>
              <li className="border-t border-paper/20 pt-4">
                <p className="font-semibold">Pair the glasses</p>
                <p className="mt-1 text-paper/80">
                  Open Floorline on G2 or in the Even Hub simulator and enter the code it shows.
                </p>
              </li>
              <li className="flex flex-wrap gap-3 pt-2">
                <Link
                  href="/app"
                  className="rounded-md bg-paper px-5 py-3 font-medium text-forest hover:bg-forest-wash"
                >
                  Open the console
                </Link>
                <Link
                  href="/docs#quickstart"
                  className="rounded-md border border-paper/40 px-5 py-3 font-medium hover:bg-forest-deep"
                >
                  Setup guide
                </Link>
              </li>
            </ol>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  )
}
