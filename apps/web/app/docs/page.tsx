import { COMMAND_USAGE } from '@floorline/domain'
import Link from 'next/link'
import { SiteFooter, SiteHeader } from '@/components/site'

export const metadata = {
  title: 'Docs',
  description:
    'Set up Floorline: link a Telegram group, invite staff, pair Even G2, and the full command reference.',
}

const SECTIONS = [
  ['quickstart', 'Quickstart'],
  ['commands', 'Bot commands'],
  ['glasses', 'Using the glasses'],
  ['simulator', 'Even Hub simulator'],
  ['rules', 'How versions work'],
  ['privacy', 'Privacy and permissions'],
  ['troubleshooting', 'Troubleshooting'],
  ['self-host', 'Run it yourself'],
  ['faq', 'FAQ'],
] as const

const COMMANDS: { usage: string; who: string; what: string }[] = [
  {
    usage: COMMAND_USAGE.assign!,
    who: 'Coordinator',
    what: 'Assign work to a linked member. Use due=HH:mm for today in the event time zone, or an ISO time with offset.',
  },
  {
    usage: '/assign to=@handle; text=Take the next speaker to Room A by 14:20',
    who: 'Coordinator',
    what: 'Natural-language draft (if the event allows it). You confirm the parsed fields before anything is sent.',
  },
  {
    usage: COMMAND_USAGE.revise!,
    who: 'Coordinator',
    what: 'Change fields of the exact version you name. Omitted fields stay. Use field=none to clear location, due or note.',
  },
  { usage: COMMAND_USAGE.cancel!, who: 'Coordinator', what: 'Cancel an open task.' },
  {
    usage: COMMAND_USAGE.handoff!,
    who: 'Coordinator',
    what: 'Offer the task to someone else. The current owner keeps it until the recipient accepts.',
  },
  {
    usage: COMMAND_USAGE.reissue!,
    who: 'Coordinator',
    what: 'Send a declined or unassigned task again, to the same or another person.',
  },
  {
    usage: COMMAND_USAGE.status!,
    who: 'Coordinator or assignee',
    what: 'Current version, status and who accepted what.',
  },
  {
    usage: COMMAND_USAGE.accept!,
    who: 'Assignee',
    what: 'Accept that exact version. A version that is no longer current is refused.',
  },
  {
    usage: COMMAND_USAGE.decline!,
    who: 'Assignee',
    what: 'Decline, or hand back work you already accepted.',
  },
  { usage: COMMAND_USAGE.progress!, who: 'Assignee', what: 'Post an update after accepting.' },
  { usage: COMMAND_USAGE.complete!, who: 'Assignee', what: 'Mark complete. Posted as self-reported.' },
  { usage: COMMAND_USAGE.mytasks!, who: 'Anyone', what: 'Your open tasks, sent privately.' },
  {
    usage: COMMAND_USAGE.floorline_connect!,
    who: 'Group admin who is a coordinator',
    what: 'Links the group to an event. The console shows the exact command.',
  },
]

function H2({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <h2 id={id} className="display scroll-mt-20 border-t border-rule pt-10 text-[1.9rem]">
      {children}
    </h2>
  )
}

export default function Docs() {
  const repo = process.env.NEXT_PUBLIC_REPO_URL
  return (
    <>
      <SiteHeader />
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-10 px-4 py-12 sm:px-6 lg:grid-cols-[13rem_1fr]">
        <nav aria-label="On this page" className="min-w-0 lg:sticky lg:top-20 lg:self-start">
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm lg:block lg:space-y-2">
            {SECTIONS.map(([id, label]) => (
              <li key={id}>
                <a href={`#${id}`} className="text-ink-soft hover:text-ink">
                  {label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <main className="min-w-0 max-w-[46rem] space-y-6 leading-relaxed text-ink-soft [&_strong]:text-ink">
          <h1 className="display text-[2.8rem] text-ink">Floorline docs</h1>
          <p>
            Floorline links one Telegram group to one event. Coordinators assign and revise work in that
            group. Staff accept the exact version, on Even G2 or with the buttons in Telegram. When a detail
            changes, the earlier acceptance stays in the record but stops counting, and the person confirms
            the new version.
          </p>

          <H2 id="quickstart">Quickstart</H2>
          <ol className="list-decimal space-y-3 pl-5">
            <li>
              <Link href="/sign-in" className="text-forest underline">
                Sign in with Telegram
              </Link>
              . You approve the sign-in in a private chat with the bot.
            </li>
            <li>
              Create an organisation and an event. Pick the event’s time zone; due times are read in it.
            </li>
            <li>
              In the event’s Telegram page, create a link code. Add the bot to your group (you must be a group
              admin) and send the command it shows. Confirm the group in the console. The bot posts a short
              notice in the group.
            </li>
            <li>
              In Members, create an invitation and share the Telegram link in the group. People who are in the
              linked group join straight away; others wait for approval.
            </li>
            <li>Start the event in Settings.</li>
            <li>
              Each wearer opens Floorline on G2 (or the simulator), reads the six-character code and enters it
              at{' '}
              <Link href="/pair" className="text-forest underline">
                /pair
              </Link>
              .
            </li>
            <li>
              Send <strong>/assign</strong> in the group. The assignment appears in the group and on the
              wearer’s glasses.
            </li>
          </ol>

          <H2 id="commands">Bot commands</H2>
          <p>
            Address commands to the bot in groups (for example /assign@your_bot). Privacy mode stays on, so
            the bot never sees ordinary conversation. Fields are separated by semicolons; values cannot
            contain a semicolon. Every command that changes a task names the version it responds to, such as{' '}
            <strong>FL-0042 v2</strong>.
          </p>
          <div className="space-y-4">
            {COMMANDS.map((c) => (
              <div key={c.usage} className="border-l-2 border-rule pl-4">
                <p className="break-words font-medium text-ink">
                  <code>{c.usage}</code>
                </p>
                <p className="text-sm">
                  <span className="text-muted">{c.who}. </span>
                  {c.what}
                </p>
              </div>
            ))}
          </div>
          <p>
            Members are matched by Telegram @handle, or by member code such as M3 when someone has no handle.
            If two people match, Floorline asks you to use the code.
          </p>

          <H2 id="glasses">Using the glasses</H2>
          <ul className="list-disc space-y-2 pl-5">
            <li>
              <strong>Tap</strong> the temple (or the R1 ring) to do the action in the box at the bottom:
              Accept, Confirm version 2, Report update.
            </li>
            <li>
              <strong>Swipe</strong> to move between tasks, or through the pages of a long change. Confirm
              only appears after you have seen every changed field.
            </li>
            <li>
              <strong>Tap then hold</strong> opens the menu: details, complete, decline, ask for a handoff,
              refresh, sign out.
            </li>
            <li>
              <strong>Double tap</strong> goes back, or asks to close Floorline from the main screen.
            </li>
            <li>
              A spoken update is transcribed and shown back before it is sent. Swipe to choose whether it is
              an update, a completion, a decline or a handoff request.
            </li>
          </ul>
          <p>
            Floorline only works while it is open on the glasses. When you come back to it, it fetches the
            latest version before you can respond.
          </p>

          <H2 id="simulator">Even Hub simulator</H2>
          <p>
            No glasses are needed to try Floorline. Install the official tools and point the simulator at the
            glasses build:
          </p>
          <pre className="overflow-x-auto rounded-md border border-rule bg-sheet p-3 text-sm text-ink">
            <code>{`npm install -g @evenrealities/evenhub-cli @evenrealities/evenhub-simulator
evenhub-simulator <glasses URL>`}</code>
          </pre>
          <p>
            In the simulator window, click is a tap, double click is a double tap and the arrow keys swipe.
            The simulator records from your computer’s microphone. You can also sideload the packaged{' '}
            <strong>floorline.ehpk</strong> to real glasses from the Even Hub developer tools.
          </p>
          <p>
            Want to try it with no setup? The{' '}
            <Link href="/demo" className="text-forest underline">
              demo
            </Link>{' '}
            creates a staged event and can pair a simulator as its wearer.
          </p>

          <H2 id="rules">How versions work</H2>
          <ul className="list-disc space-y-2 pl-5">
            <li>
              Every change to the action, place, time, priority, note or assignee creates a new version.
              Whitespace-only edits do not.
            </li>
            <li>
              An acceptance belongs to one version forever. After a change it is shown as history, and the
              task waits for the new version.
            </li>
            <li>
              Any response for a version that is no longer current is refused, whether it comes from the
              glasses, a Telegram button or a command.
            </li>
            <li>
              Progress and completion are only possible after the current version is accepted. Completion is
              self-reported; Floorline does not check the work happened.
            </li>
            <li>
              A handoff moves ownership only when the recipient accepts the full instruction. Nothing is
              reassigned automatically.
            </li>
            <li>
              If an edited Telegram command arrives and the task has not changed since, it becomes a revision.
              If the task moved on, Floorline asks for an explicit /revise.
            </li>
          </ul>

          <H2 id="privacy">Privacy and permissions</H2>
          <p>
            The bot runs in privacy mode and reads only commands addressed to it, replies to its own messages
            and button presses. It stores the people linked to the event, the instructions sent through it and
            the actions taken on them. Voice recordings are sent to the speech service, deleted after
            transcription and never kept longer than 15 minutes. See the{' '}
            <Link href="/privacy" className="text-forest underline">
              privacy notice
            </Link>
            .
          </p>

          <H2 id="troubleshooting">Troubleshooting</H2>
          <dl className="space-y-3">
            <div>
              <dt className="font-medium text-ink">The bot ignores /assign in the group</dt>
              <dd>
                Address it to the bot (/assign@your_bot). Check the group is linked on the Telegram page and
                the event is started.
              </dd>
            </div>
            <div>
              <dt className="font-medium text-ink">“No active event member matches @name”</dt>
              <dd>
                That person has not joined through an invitation, or has no Telegram username. Use their
                member code from the Members page.
              </dd>
            </div>
            <div>
              <dt className="font-medium text-ink">A task shows “Delivery unknown”</dt>
              <dd>
                Telegram did not confirm the message. Check the group. Mark it as seen, or send it again
                knowing it may appear twice.
              </dd>
            </div>
            <div>
              <dt className="font-medium text-ink">The glasses say “Connection lost”</dt>
              <dd>
                Actions are disabled until Floorline can fetch the latest version again. Check the phone’s
                connection and tap Retry.
              </dd>
            </div>
          </dl>

          <H2 id="self-host">Run it yourself</H2>
          <p>
            The server is a TypeScript API, a background worker and PostgreSQL. You need your own Telegram bot
            from @BotFather and, for voice, a speech-to-text key.
            {repo ? (
              <>
                {' '}
                Setup steps are in the{' '}
                <a href={repo} className="text-forest underline">
                  repository README
                </a>
                .
              </>
            ) : null}
          </p>

          <H2 id="faq">FAQ</H2>
          <dl className="space-y-3">
            <div>
              <dt className="font-medium text-ink">Does everyone need glasses?</dt>
              <dd>
                No. Anyone can respond with the buttons under each message or with commands in the group.
              </dd>
            </div>
            <div>
              <dt className="font-medium text-ink">
                Does it work when Floorline is not open on the glasses?
              </dt>
              <dd>
                No. G2 shows one app at a time and Floorline cannot pop up over another. Telegram keeps
                working for everyone.
              </dd>
            </div>
            <div>
              <dt className="font-medium text-ink">Who sees the messages?</dt>
              <dd>
                Everyone in the linked Telegram group sees the status messages. Instructions and history in
                the console are visible to the event’s coordinators and to each assignee for their own tasks.
              </dd>
            </div>
            <div>
              <dt className="font-medium text-ink">Does it replace our radios?</dt>
              <dd>
                No. It is for routine instructions that change. Anything urgent or safety-related belongs on
                your radio channel.
              </dd>
            </div>
            <div>
              <dt className="font-medium text-ink">Has it been tested on real G2 glasses?</dt>
              <dd>Not yet. It has been built and tested in the official Even Hub simulator.</dd>
            </div>
          </dl>
        </main>
      </div>
      <SiteFooter />
    </>
  )
}
