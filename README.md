# WA Observer: wa.saifholdinggroup.com

A Node.js app that is linked to a WhatsApp number as a linked device and saves every **group** message (text, photos, files, voice notes) to one CSV per group per day. It shows them live on a web page. Private chats are ignored.

Live: https://wa.saifholdinggroup.com (Hostinger Node.js hosting, runs 24/7).

## Files

| File | What it is |
|---|---|
| `server.js` | Everything on the server: WhatsApp connection (Baileys 7, no browser), saving CSVs and media, web server, sign-in, API |
| `replies.js` | AI agents, per-group reply settings, and sending replies typed on the page |
| `lib.js` | File helpers: CSVs, attachments, group folders, sign-in limits |
| `test/` | Tests: `npm test` (no WhatsApp needed) |
| `public/home.html` | The viewer: groups (newest first), messages per day, search, CSV download, "Link WhatsApp" popup (QR, Reconnect, Unlink, Forget login) |
| `public/login.html` | Sign-in page |

## Run locally

```
npm install
set DATA_DIR=C:\some\test-folder
set VIEWER_PASSWORD=test
set API_TOKEN=test
set SESSION_SECRET=test
set NO_WHATSAPP=1
node server.js
```

Open http://localhost:3000. Leave out `NO_WHATSAPP=1` to connect to WhatsApp, and scan the QR code to link this computer as its own device. **Never copy the live `auth/` folder here**: two connections on one login keep throwing each other off. Once linked, real group messages are saved in the local `DATA_DIR`.

## Settings

Read from environment variables, or from `DATA_DIR/settings.json`:

| Setting | Use |
|---|---|
| `DATA_DIR` | Where data lives (the only environment variable set on Hostinger) |
| `VIEWER_PASSWORD` | Password for the web page |
| `API_TOKEN` | Token for apps (`X-Api-Token` header) |
| `SESSION_SECRET` | Signs the sign-in cookie |
| `TIMEZONE` | Default `Asia/Dubai` |
| `CLAUDE_API_KEY` | Claude key for AI replies. Without it agents never reply. Can be added to `settings.json` or a separate `ai-settings.json` in `DATA_DIR` without a restart |
| `AI_MODEL` | Model that writes replies (default `claude-opus-5-6`) |
| `AI_DAILY_LIMIT` | Most AI checks a day, all groups together (default 300) |
| `PUSH_URL`, `PUSH_KEY` | Optional push of new messages to another system; off unless both are set |

Never commit real values.

## Data (`DATA_DIR`)

- `groups/<group>/<YYYY-MM-DD>.csv`: messages, Dubai time
- `groups/<group>/media/`: attachments (25 MB limit each)
- `auth/`: WhatsApp login. **Deleting it logs WhatsApp out.**
- `agents.json`, `group-ai.json`: agents, and each group's agent, rules and on/off switch
- `ai-queue/`, `ai-status.json`, `ai-usage.json`, `outbox/`: messages waiting for the AI, its last result per group, today's count, typed replies
- `.groups.json`: WhatsApp group numbers and names
- `pending-media/`: attachments that failed to download; tried again for about a day and a half
- `tidied/`: backups of folders that were saved without a group name, after their messages moved to the named group
- `.connected`: touched while WhatsApp is connected (used by `/health/whatsapp`)
- `.login-fails.json`: wrong-password counts (5 per address, 30 in total, per 10 minutes)
- `.ids`: message IDs already saved (no duplicates)
- `.owner`, `.state.json`: Hostinger may run more than one copy of the app; only the copy holding `.owner` connects to WhatsApp, the others serve pages and read `.state.json`
- `observer.log`

On Hostinger: `domains/wa.saifholdinggroup.com/data/` (not reachable from the web).

## AI replies

An agent has a name and a persona. Each group has its own agent, rules and on/off switch; every group starts **off**. Private chats are never read or answered.

"ok", emojis, stickers and voice notes are skipped for free. Other messages wait for an 8 second pause, then a small model (Claude Haiku 5.5) checks whether they relate to the agent, and only then does the main model write a reply or decide none is needed. AI replies end with `AI Reply`; replies typed on the page don't. Anyone in the group can get an answer, including the linked phone. With "Also answer messages from the linked phone" unticked, a message typed there cancels the AI reply instead (a person answered). Messages this app sends are never answered. At most 20 AI replies per group per hour.

Recent messages, sender names and pictures of a group with AI on are sent to Anthropic (the Claude API).

## API

Send `X-Api-Token: <token>` (or `Authorization: Bearer <token>`).

| Address | Returns |
|---|---|
| `GET /health` | Connection status (no token) |
| `GET /health/whatsapp` | 200, or 503 once WhatsApp has been down for 5 minutes. Point an uptime monitor here (no token) |
| `GET /groups` | All groups, newest message first, with `last_message_at` |
| `GET /groups/<group>/` | One group's days and attachments |
| `GET /groups/<group>/today.csv` or `/<YYYY-MM-DD>.csv` | One day's messages |
| `GET /groups/<group>/media/<file>` | An attachment |

## Deploy to Hostinger

1. Zip `server.js`, `lib.js`, `replies.js`, `package.json`, `package-lock.json` and `public/`.
2. Upload the zip to the site's `public_html`.
3. Start a Node.js build: Node 22, app type **other**, entry file **server.js**, npm, no build script.
4. Delete the zip.

A cron job opens `/health` every 2 minutes so Hostinger keeps the app running. Hostinger stops a copy after 5 minutes without web requests; another copy takes over the WhatsApp connection within seconds, and WhatsApp redelivers anything missed.

## Open items

1. Point an uptime monitor at `/health/whatsapp` so someone is told when WhatsApp disconnects.
2. Push to another system is built but off. Check with the owner before turning it on.

Don't change other sites or cron jobs on the Hostinger account: this app is separate from them.
