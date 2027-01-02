# WA Observer: wa.saifholdinggroup.com

A Node.js app that is linked to a WhatsApp number as a linked device and saves every **group** message (text, photos, files, voice notes) to one CSV per group per day. It shows them live on a web page. Private chats are ignored.

Live: https://wa.saifholdinggroup.com (Hostinger Node.js hosting, runs 24/7).

## Files

| File | What it is |
|---|---|
| `server.js` | Everything on the server: WhatsApp connection (Baileys 7, no browser), saving CSVs and media, web server, sign-in, API |
| `replies.js` | AI agents, per-group reply settings, and sending replies typed on the page |
| `books.js` | Transactions: what the AI is told, the list per group, what counts as missing, and the question to the group |
| `common.js` | The common way: what the AI is told, the record list per group, and the question to the group |
| `jarvis.js` | Jarvis on the dashboard: answers spoken questions from the groups' messages, agents and open items. Answers only, sends nothing |
| `mcp.js` | App tools: MCP connectors (e.g. the procurement app). WA Observer is the MCP client: it reads each app's tools, gives them to the agent of the linked groups, and makes and logs every call |
| `destinations.js` | Send to apps: other apps (Ledgerly, saifsys, ...) that receive the transactions, set up on the page; the AI fills each app's own JSON structure, plain code sends it once, retries and logs it |
| `lib.js` | File helpers: CSVs, attachments, group folders, sign-in limits |
| `test/` | Tests: `npm test` (no WhatsApp needed) |
| `public/home.html` | The viewer: the crew (every group's agent on a ring around the Jarvis hub, with today's messages and its status); click one to open its group. Groups open in a side panel with AI settings (including the pause), typed replies, messages per day, search and CSV download. "Send to apps" and "Link WhatsApp" popups (QR, Reconnect, Unlink, Forget login) |
| `public/fx.js` | Shared look and effects: serif headings, film grain, glass, pill and magnetic buttons, blur-up reveals, scrambling labels, tilt with glare, glowing cursor, circle reveals. Off with "reduce motion" |
| `public/fonts/` | Instrument Serif (SIL Open Font License), served from here because the page allows no outside fonts |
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
- `agents.json`, `group-ai.json`: agents, and each group's agent, rules, on/off and keep-learning switches
- `journeys.json`: what happened to each recent group message (steps, outcome, the AI's reason), for the live page. Last 400, at most 3 days
- `transactions.json`, `transactions-asked.json`: transactions found per group (newest 1000), and when the group was last asked for details
- `records.json`, `records-asked.json`: the same for groups on the common way
- `mcp.json`, `mcp-calls.json`: App tools connectors (with their keys and the tools read from each app), and the last 500 tool calls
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

Each group has its own agent, which always carries the group's name and can have a persona. It has its own rules and on/off switch; every group starts **off**. Private chats are never read or answered.

An agent can also have **reference lists** (optional): up to 5 CSV files of 2,000 rows each, for example your employees with code and full name. The agent reads them with its rules in every call for its group (replies, records, transactions, reminders), writes a name exactly as a list has it, and follows what the rules say about the lists, such as "someone not in Employees is an outsider: don't record them; if a name fits two employees, the full name is missing" (then **ask in the group for missing details** asks for it). Keep only the columns needed. The page shows a list's rows and columns, never its contents; upload a new file to replace it.

Rules don't have to be written by hand. **Learn from chat** reads the group's last week (text only, newest 400 messages; an "ok boss" or "noted" is kept under the message it answers, so the AI sees approvals and accepted instructions, and greetings that answer nothing are left out) and drafts rules: what the group is for, who handles what, recurring questions and how the team answers them, tone, and when to stay quiet. The draft is only used once you save it. **Keep learning** redoes this by itself once a day, only while AI replies are on, and saves the result straight away, so check the rules now and then: with it on, what people write in the group shapes the agent's rules. Each learning run counts toward `AI_DAILY_LIMIT`.

Small talk ("ok", "okay boss", "noted sir 👍", "good morning all", "thanks bro"), emojis, stickers and voice notes are skipped for free. A lone "yes" or "no" is still checked, since it can answer the agent. Other messages wait for a pause (click the Pause node on the page to set it per group: quiet time 5–30 s, default 8 s, and an optional head start of 1–5 minutes in which a person can answer first; the AI then reads that answer and stays quiet), then a small model (Claude Haiku 5.5) checks whether they relate to the agent, and only then does the main model write a reply or decide none is needed. Replies carry no "AI Reply" label. The app remembers a fingerprint of everything it sends (`sent.json`, 3 days), so no copy of the app ever answers its own messages. Anyone in the group can get an answer, including the linked phone. With "Also answer messages from the linked phone" unticked, a message typed there cancels the AI reply instead (a person answered). Messages this app sends are never answered. At most 5 AI replies per group per hour.

**Daily reminder** (off by default, per group): at the chosen time the main model reads the last 3 days of the chat and sends one short message about what is still open: unanswered questions, requests with no sign they were done, missing proof. Nothing open, nothing sent. It sees that pictures, videos and voice notes were sent, not what is in them. It works only while AI replies are on, retries every 10 minutes after a problem, and skips the day if it is more than an hour late.

Recent messages, sender names and pictures of a group with AI on, and the last week of a group's chat when its rules are learned, are sent to Anthropic (the Claude API).

**Common way** (per group, off by default): one AI step for any kind of group, with no fixed fields. The group's rules decide whether it replies, keeps a record (a summary, details, what is missing) or stays quiet. Records are in the group's **Records** tab, can be asked about in the group (**Ask in the group for missing details**), and go to linked apps like transactions do. It replaces the transactions check for that group.

**Pacing**: what the app writes by itself (replies, questions, reminders) waits 1 to 3 minutes and shows "typing…" before it is sent. A reply is dropped if a person answers meanwhile. A restart loses messages still waiting, so none is sent late or twice. Messages typed on the page go out at once.

## Transactions

**Check transactions** (per group, off by default) changes the agent's job: instead of replying, it reads the group's messages, pictures and PDFs and keeps a list of expenses, income, own transfers and refunds in the group's **Transactions** tab. It reads after 45 quiet seconds (at most 4 minutes), and only while AI replies are on. An invoice, its bank proof and "paid" become one transaction. Other talk adds nothing.

The AI only reads; `books.js` decides what is missing. Every paid transaction needs amount, date, party, purpose, company, account and payment proof (the project or building is recorded when shown, never asked for); an expense also needs a tax invoice (not for salaries, government and utility payments, and not once someone in the group says none exists for it). Own transfers need less, and unpaid requests are not chased. The group's rules can change what the AI looks for, for example names of companies or which payments need no invoice.

**Ask in the group for missing details** (off by default) sends one message for up to 5 transactions after 10 quiet minutes, at most every 30 minutes, once per transaction. Switching it on never asks about what is already on the list. Nothing is posted to any other system.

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

## Send to apps

Transactions read from a group can go to other apps automatically, with no approval step. Click **Send to apps** and add a destination in three steps: any name, the endpoint (method and URL), a key (sent as `Authorization: Bearer` or an own header; never shown back on the page), the groups that feed it, one **sample JSON** of what the endpoint accepts, plain-language **instructions** for the AI (it writes names and codes, never the app's own ids: the app matches them) and how **files** go (none, with the data as a multipart form, or after the record to its own address with `{{id}}`).

A record from the **common way** goes to other apps only once it is complete: nothing missing by the group's rules, or marked complete on the Records tab. Until then the agent asks the group for what is missing (when asking is on). Transactions are not held back: they go as drafts, marked not confirmed where needed. When filling an app, the record's own details (checked by the agent, for example against its employee list) come before the chat's wording.

For each new or changed transaction the AI fills exactly the sample's structure, reading the transaction, its messages and its files (invoice, bank slip), or decides it does not belong in that app and says why. Then plain code sends it:

- a new record waits 5 minutes after the transaction's last message before it is sent, so the bank slip or "paid by" message that follows a photo is read first (it matters when two apps share a group, such as one Ledgerly company each);
- once per destination and transaction (`deliveries.json`), with an `Idempotency-Key` header; new files on a sent transaction are added to the same record;
- when later details say a sent record is not for that app after all, it is deleted there (DELETE on the update address), but only when it is still exactly as it was sent; one a person changed or posted stays, and the log says to check it;
- changed details go to the same record too, when an **update address** is set (PUT, such as `https://app/api/drafts/{{id}}`). The app reads the record there first (GET, same address): one that a person changed, or that is gone (posted or deleted), is left alone and the log says so;
- a skipped one is looked at again when its details change (an unpaid bill that gets paid);
- an app that is down (can't be reached, or answers 503, 408 or 429) is tried again after 1, 5, 30 and 120 minutes; a refused record (other 4xx) is not, and the log shows the app's answer;
- a new record is never resent by itself when it may have arrived (no answer came back, another 5xx, or a restart mid-send): check the app, then use **Send again** on the page.

The page shows every delivery with what was sent and what came back, **Check connection**, and **Preview** (what the AI would send for the latest transaction, without sending). App-specific rules, such as amounts in fils or a note's length limit, go in the instructions, not the code.

## App tools (MCP)

Apps with an MCP server (Model Context Protocol, the standard way for an AI to use an app) give the group's agent tools, for example `get_po` and `approve_po` in the procurement app. This is separate from Send to apps, which stays as it is.

Click **App tools**, then **New connector**: a name, the app's **MCP address** (Streamable HTTP), the **header** its key goes in (e.g. `X-Api-Key`) and the **key** (never shown back), and the groups that can use it. **Check connection** reads the app's tools; untick any the agent should not use, then turn it **on**.

In a linked group the agent gets these tools in every AI call (plain replies and the common way). It looks things up before it answers, and uses a tool that changes data only when the messages clearly ask for it and the group's rules allow it for that person, so write who may do what in the rules (e.g. "Only Ihtisham and Francis may approve a PO"). It says something was done only when the app's answer shows it. Safeguards in plain code:

- a tool the app does not mark read-only (`readOnlyHint`) is never called twice with the same input within a day: the agent gets the earlier answer instead;
- when such a call gets no answer, it is not known whether it was done: it is never tried again by itself, and the agent tells the group to check the app;
- at most 6 rounds of tool calls per AI call; every call is logged on the page with what was sent and what came back.

## Test mode

With `NO_WHATSAPP=1` the pipeline still runs: a **Test message** button sends a typed message, with an optional photo or PDF, through it as if posted in the group. Replies are only saved in the chat on the page, never sent to WhatsApp. The test route is refused when WhatsApp is on.

## Deploy to Hostinger

1. Zip `server.js`, `lib.js`, `replies.js`, `books.js`, `common.js`, `destinations.js`, `mcp.js`, `jarvis.js`, `package.json`, `package-lock.json` and `public/`. Every `.js` file at the top must be in it: a missing one stops the app from starting.
2. Upload the zip to the site's `public_html`.
3. Start a Node.js build: Node 22, app type **other**, entry file **server.js**, npm, no build script.
4. Delete the zip.

A cron job opens `/health` every 2 minutes so Hostinger keeps the app running. Hostinger stops a copy after 5 minutes without web requests; another copy takes over the WhatsApp connection within seconds, and WhatsApp redelivers anything missed.

## Open items

1. Point an uptime monitor at `/health/whatsapp` so someone is told when WhatsApp disconnects.
2. Push to another system is built but off. Check with the owner before turning it on.

Don't change other sites or cron jobs on the Hostinger account: this app is separate from them.
