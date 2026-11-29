# Floorline

Confirm changing event instructions without taking out your phone.

When a room or time changes mid-event, the old "ok" stops counting. The wearer sees only what changed on Even G2 and confirms the new version with one tap, while the coordinator never leaves Telegram.

| Assigned from Telegram: v1                                                                                | Room changed: confirm v2                                                                                                                            | Spoken update, reviewed before sending                                                                                                       |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| ![G2 display: NEW FL-0003 v1, Escort next speaker, Room A 17:30, ACCEPT](evidence/live/05-fl3-new-v1.png) | ![G2 display: CHANGED FL-0003 v2, Was Room A, Now Room B, 17:30 unchanged, You accepted v1, CONFIRM VERSION 2](evidence/live/06-fl3-changed-v2.png) | ![G2 display: SEND THIS? Speaker is seated in room B. All done. Send as Completion. MARK COMPLETE v2](evidence/live/07-fl3-voice-review.png) |

Captured live on 29 November 2026: a real Telegram group and bot, the production server, and the deployed glasses app in the official Even Hub simulator 0.9.5. The matching Telegram thread is in [`evidence/live/08-fl3-telegram-thread.png`](evidence/live/08-fl3-telegram-thread.png). Physical G2 and R1 hardware have not been tested.

**Film (2 min):** [youtu.be/dt0ZOyL0Zdk](https://youtu.be/dt0ZOyL0Zdk)

**Live:** [floorline-web.vercel.app](https://floorline-web.vercel.app) · [try the demo, no sign-in](https://floorline-web.vercel.app/demo) · [docs](https://floorline-web.vercel.app/docs) · [glasses package (.ehpk)](https://github.com/winsznx/floorline/releases/tag/v1.0.0) · Telegram bot: [@floorline_bot](https://t.me/floorline_bot)

## The problem

A speaker liaison is walking a guest through a crowd when the room changes. Their "ok" from ten minutes ago is still in the event group, but it was an ok to Room A. The coordinator can't tell whether they saw Room B, so they chase by message or radio, and the liaison stops to pull out a phone.

Floorline makes every acknowledgement belong to one exact version of the instruction. Coordinators keep working in the Telegram group they already use. Staff wearing Even G2 see one instruction, accept it with a tap, and when a detail changes they see only what changed (Was / Now) and confirm the new version. An acceptance of v1 is kept as history and never counts for v2. A tap that was meant for v1 and arrives after v2 is refused.

Why G2: the people who get changed instructions are the ones with full hands, walking. Why Telegram: event teams already coordinate there, and the attributed replies land in the record they already read.

## Run it

Prerequisites: Node 22.12+ (24 recommended), pnpm 12, Docker, and a Telegram bot token from @BotFather if you want the real bot.

```bash
cp .env.example .env            # fill TELEGRAM_BOT_TOKEN, TELEGRAM_BOT_USERNAME; SESSION_SECRET and TOKEN_HASH_PEPPER with `openssl rand -base64 48`
pnpm install --frozen-lockfile
docker compose up -d postgres
pnpm db:migrate
pnpm dev                        # API :4100, worker, web :3100, glasses :5173
```

Then open the glasses build in the official simulator:

```bash
npm install -g @evenrealities/evenhub-cli @evenrealities/evenhub-simulator
evenhub-simulator http://localhost:5173
```

Locally the worker long-polls Telegram (`TELEGRAM_TRANSPORT=polling`), so no public URL is needed. Without a bot token the API, web console, demo and glasses still run; Telegram delivery stays pending.

Package the glasses app: `VITE_API_URL=https://your-api VITE_WEB_URL=https://your-web pnpm package:glasses` writes `apps/glasses/release/floorline.ehpk` (validated by `evenhub pack`).

## How it works

```
Telegram group ──/assign, /revise, buttons──▶ API (webhook, secret header) ──▶ Postgres
      ▲                                              │  one transaction: state + immutable revision
      │                                              │  + acknowledgement + journal + outbox row
      └──── attributed replies ◀── worker (outbox) ◀─┘
                                                     │ NOTIFY after commit
G2 glasses (Even Hub WebView) ◀── WebSocket hint + REST ──┘   taps carry expectedRevision
```

Commands (address them to the bot in the group):

```
/assign to=@liaison; action=Escort next speaker; location=Room A; due=14:20
/revise FL-0001 v1; location=Room B
/accept FL-0001 v2                     (or the Accept / Confirm buttons, or a tap on G2)
/complete FL-0001 v2; note=Speaker delivered
/handoff FL-0001 v2; to=@runner        (ownership moves only when the recipient accepts)
/cancel FL-0001 v2; reason=Session cancelled
```

Task states: `pending → accepted → in_progress → completed`; any material revision of an accepted task moves it to `reconfirm`; `declined` needs an explicit reissue; `cancelled` and `completed` are terminal.

Invariants the database and services enforce:

- revisions are immutable; `accepted_revision` is either null or equal to `current_revision` (CHECK constraint);
- one acceptance per (task, revision, person); progress and completion need a current acceptance;
- every write takes the event row lock, checks `expectedRevision`, and records an idempotency result keyed by the client's mutation id;
- state change, journal entry and Telegram outbox row commit together; Telegram is called only afterwards by the worker;
- a send that may or may not have reached Telegram (timeout, 5xx) becomes `unknown` and is never retried blindly.

## Sponsor integrations

| Capability                                                   | Service and API                                                                                  | Where                                                          |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| Native G2 rendering, 3 text containers, flicker-free updates | Even Hub SDK 0.0.16 `createStartUpPageContainer`, `rebuildPageContainer`, `textContainerUpgrade` | `apps/glasses/src/device.ts`                                   |
| Layout measured with the firmware font                       | `@evenrealities/pretext` `measureTextWrap`, `getTextWidth`                                       | `packages/g2-ui/src/layout.ts`                                 |
| Tap, swipe, double tap, menu, lifecycle                      | `onEvenHubEvent` sysEvent / textEvent / `menuItemClickEvent`                                     | `apps/glasses/src/device.ts`                                   |
| Contextual menu per screen                                   | `menuObject` on create/rebuild                                                                   | `packages/g2-ui/src/screens.ts`                                |
| Voice updates                                                | `audioControl(true, AudioInputSource.Glasses)`, 16 kHz s16le PCM, server-side transcription      | `apps/glasses/src/app.ts`, `packages/core/src/providers.ts`    |
| Packaging                                                    | `evenhub pack` → `.ehpk`                                                                         | `apps/glasses/scripts/manifest.mjs`                            |
| Group commands and attributed replies                        | Telegram Bot API `setWebhook` (secret token), `sendMessage` with `reply_parameters`              | `apps/api/src/routes/telegram.ts`, `apps/worker/src/outbox.ts` |
| One-tap buttons bound to actor and revision                  | `callback_data` tokens, `answerCallbackQuery`                                                    | `packages/core/src/telegram-ingest.ts`                         |
| Group linking checked against real admins                    | `getChatAdministrators`, `my_chat_member`                                                        | `packages/core/src/telegram-ingest.ts`                         |
| Coordinator Mini App                                         | Telegram Mini Apps `initData` validated server-side                                              | `apps/web/app/tg`, `packages/telegram/src/init-data.ts`        |
| Browser sign-in through the bot                              | private-chat `/start login_CODE` + Approve button                                                | `packages/core/src/auth.ts`                                    |

## Tests and evidence

```bash
pnpm test                 # unit: command grammar, diff, state machine, time zones, glasses screens
pnpm test:integration     # real Postgres (docker compose up -d postgres-test)
pnpm exec playwright test # browser: demo loop and phone layouts (WEB_URL=... to target a deployment)
```

What has actually been run:

**Live, with the real bot in a real Telegram group, against production (29 November 2026).** Coordinator and wearer are two Telegram accounts on the build team; the wearer's glasses are the official simulator running the deployed bundle.

| Step                                                                                       | Path                                         | Telegram reply after commit                     |
| ------------------------------------------------------------------------------------------ | -------------------------------------------- | ----------------------------------------------- |
| `/assign` creates FL-0001 v1, shown on the glasses                                         | group command                                | 0.29 s                                          |
| Accept v1                                                                                  | tap on G2 (simulator)                        | 0.26 s                                          |
| Accept v1 on FL-0002                                                                       | Telegram inline button                       | 0.17 s                                          |
| `/revise FL-0001 v1; location=Room B` creates v2; the glasses show Was Room A / Now Room B | group command                                | posted                                          |
| Accept for v1 replayed by the wearer after v2                                              | REST, wearer's session                       | refused, `409 STALE_REVISION`, nothing recorded |
| Confirm v2                                                                                 | Telegram inline button                       | recorded against v2                             |
| Spoken "Speaker is seated in room B, all done here"                                        | G2 mic, Groq Whisper, review screen, confirm | completed v2, 0.48 s                            |

The 2-minute reminder fired on its own. After the voice update was confirmed, the stored audio was gone and the draft transcript cleared. Sample size is one run per step: these show the loop works end to end, not latency percentiles. Frames: `evidence/live`.

Also:

- 77 unit and integration tests. The integration suite runs on real Postgres and covers a stale v1 tap after v2 (409, no acceptance, no reply), two concurrent revisions against v1 (exactly one wins), a completion racing a revision across 6 interleavings (never completes an obsolete version), idempotent replay, handoff invalidation, tenant isolation and filtered sync.
- In the simulator, a tap aimed at v3 reached the server after v4 committed. It was refused and the glasses showed "Your tap was not recorded" (`evidence/simulator/04-stale-tap-rejected.png`).
- Playwright runs the public demo loop against production, including the stale-tap refusal.

Not measured: latency percentiles over many runs, transcription accuracy across speakers and noise, and anything on physical G2 or R1 hardware.

## Security, privacy and limits

- The bot stays in privacy mode and reads only commands addressed to it, replies to its messages and button presses. Unaddressed text is not stored.
- Sign-in uses Telegram identity through the bot or Mini App. There are no passwords and no Google sign-in inside the WebView. Glasses pair with a one-time code plus a secret only the device holds. Refresh tokens rotate, and reuse revokes the session.
- Cookies are honoured only from the web origin, with a CSRF header and an Origin check. Glasses and the Mini App use bearer tokens.
- Voice audio is stored encrypted only until it is transcribed, deleted within 15 minutes at most, and nothing is sent until the wearer confirms the text.
- Floorline works only while it is open on the glasses (G2 shows one app at a time). It is not for emergencies or dispatch. Completion is self-reported.
- Telegram delivery is tracked separately from acceptance and can be pending, failed or unknown. A coordinator reconciles unknowns explicitly.

## Deployment

- Web and console: Vercel (`apps/web`), proxying `/api` to the API so cookies stay first-party.
- Glasses WebView bundle: static on Vercel (`apps/glasses`).
- API, worker and Postgres: one image (`deploy/Dockerfile`), run with `deploy/docker-compose.prod.yml` behind an existing Caddy reverse proxy.
- `pnpm --filter @floorline/api set-webhook` points the bot at `API_PUBLIC_URL/integrations/telegram/webhook`.

## Built during the hackathon

All code in this repository was written during the Heads Up build window (from 23 November 2026). It uses open-source libraries (Fastify, Next.js, Drizzle, Zod, SWR, Tailwind) and the official Even Realities SDK, CLI, simulator and `pretext`. The Even Hub starter skills (`even-realities/everything-evenhub`) were read for API reference; no code was copied from them.

MIT licensed. See [LICENSE](LICENSE).
