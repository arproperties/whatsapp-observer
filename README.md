# WA Observer: wa.saifholdinggroup.com

A Node.js app that is linked to a WhatsApp number as a linked device and saves every **group** message (text, photos, files, voice notes) to one CSV per group per day. It shows them live on a web page. Private chats are ignored.

Live: https://wa.saifholdinggroup.com (Hostinger Node.js hosting, runs 24/7).

## Files

| File | What it is |
|---|---|
| `server.js` | Everything on the server: WhatsApp connection (Baileys 7, no browser), saving CSVs and media, web server, sign-in, API |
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

Open http://localhost:3000. Leave out `NO_WHATSAPP=1` to connect to WhatsApp, but **don't link the live number locally**: two connections on one login keep throwing each other off.

## Settings

Read from environment variables, or from `DATA_DIR/settings.json`:

| Setting | Use |
|---|---|
| `DATA_DIR` | Where data lives (the only environment variable set on Hostinger) |
| `VIEWER_PASSWORD` | Password for the web page |
| `API_TOKEN` | Token for apps (`X-Api-Token` header) |
| `SESSION_SECRET` | Signs the sign-in cookie |
| `TIMEZONE` | Default `Asia/Dubai` |
| `PUSH_URL`, `PUSH_KEY` | Optional push of new messages to another system; off unless both are set |

Never commit real values.

## Data (`DATA_DIR`)

- `groups/<group>/<YYYY-MM-DD>.csv`: messages, Dubai time
- `groups/<group>/media/`: attachments (25 MB limit each)
- `auth/`: WhatsApp login. **Deleting it logs WhatsApp out.**
- `.ids`: message IDs already saved (no duplicates)
- `.owner`, `.state.json`: Hostinger may run more than one copy of the app; only the copy holding `.owner` connects to WhatsApp, the others serve pages and read `.state.json`
- `observer.log`

On Hostinger: `domains/wa.saifholdinggroup.com/data/` (not reachable from the web).

## API

Send `X-Api-Token: <token>` (or `Authorization: Bearer <token>`).

| Address | Returns |
|---|---|
| `GET /health` | Connection status (no token) |
| `GET /groups` | All groups, newest message first, with `last_message_at` |
| `GET /groups/<group>/` | One group's days and attachments |
| `GET /groups/<group>/today.csv` or `/<YYYY-MM-DD>.csv` | One day's messages |
| `GET /groups/<group>/media/<file>` | An attachment |

## Deploy to Hostinger

1. Zip `server.js`, `package.json`, `package-lock.json` and `public/`.
2. Upload the zip to the site's `public_html`.
3. Start a Node.js build: Node 22, app type **other**, entry file **server.js**, npm, no build script.
4. Delete the zip.

A cron job opens `/health` every 2 minutes so Hostinger keeps the app running. Hostinger stops a copy after 5 minutes without web requests; another copy takes over the WhatsApp connection within seconds, and WhatsApp redelivers anything missed.

## Open items

1. Replace the password sign-in with a secret access link (`?key=...`) that sets the cookie and removes the key from the address bar.
2. Two groups were saved without their name (folder `120363435325255785` and `_`).
3. Push to another system is built but off. Check with the owner before turning it on.

Don't change other sites or cron jobs on the Hostinger account: this app is separate from them.
