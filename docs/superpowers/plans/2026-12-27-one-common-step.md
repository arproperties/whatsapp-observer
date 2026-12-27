# One common step + human-paced replies Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a per-group "Common way" (one AI step: reply / generic record / ask once / quiet), and pace every message the app sends by itself (random 1–3 min, then "typing…").

**Architecture:** New `common.js` holds the generic record store, prompt, schema and question text (no money words). `replies.js` gets a paced-send queue used by every self-sent message, and a `runCommon` path taken instead of relevant→reply / readBooks when `settings(jid).common` is true. Old Transactions mode (`books.js`) is untouched.

**Tech Stack:** Node 24 ESM, `node:test`, `@anthropic-ai/sdk` (beta messages, structured output), baileys (`sock.sendPresenceUpdate`).

**Spec:** `docs/superpowers/specs/2026-12-27-one-common-step-design.md`

## Global Constraints

- New setting `common` default **false**; `commonAsk` default **false**. Existing groups' behaviour unchanged except pacing.
- Pacing: wait random **60–180 s** from when the reply is ready (not restarted by new messages), then "typing…" **3–15 s** by length, then send. Dropped if a person answered from the linked phone after it was queued, AI turned off, or WhatsApp not active.
- Page-typed replies (outbox) are never paced.
- `REPLIES_PER_HOUR = 5` and the daily AI limit unchanged. Common-mode questions count toward the 5/hour cap. Cap hit: records still saved, message held back.
- Asking (common): missing non-empty, state '', never asked, last news ≥ **10 min** and < **24 h** old, group not asked in last **30 min**, at most **5** records per message. Text: `Check: <summary>\nPlease send: <missing>.` (one record) or `Check. Please send the missing details:\n1. <summary>: <missing>\n...` (several).
- Common waits: destination linked to the group **or** `commonAsk` on → 45 s quiet, 4 min max, batches up to 100 ids, no head start, no "related?" pre-check. Otherwise → the group's own quiet/head start and the "related?" pre-check.
- Linked-phone messages in common groups follow `own` (on = read like others; off = a person answering).
- All 73 existing tests keep passing (`npm test`).
- No change to `books.js`, `destinations.js` delivery, or Ledgerly.

## Review Focus

- A paced reply waiting when the server restarts: it is lost, never sent twice (in-memory queue). Test: none needed beyond "queue is in memory"; note in code comment.
- A person answers from the linked phone during the 1–3 min wait → reply dropped, journey says "A person answered first". Test in Task 1.
- AI turned off for the group during the wait → dropped. Test in Task 1.
- A common group whose AI returns a record id that doesn't exist → treated as new, not a crash. Test in Task 2.
- Common group with a removed record that the AI returns again (same messages) → stays removed. Test in Task 2.

---

### Task 1: Paced send for every self-sent message

**Files:**
- Modify: `replies.js` (createReplies options, `deliver` callers in `answer`, `remindGroup`, `books` deliver, `tick`)
- Modify: `server.js:308-311` (`send` accepts `{ typingMs }`)
- Test: `test/replies.test.js`

**Interfaces:**
- Produces: `createReplies({ ..., pace = () => 60000 + Math.random() * 120000 })`; internal `paced(jid, text, { ids = [], kind: 'reply'|'remind'|'ask', onSent, onDropped })` enqueues `{ jid, text, due: now + pace(), queuedAt: now, typingMs }`; `tick(now)` sends due ones via `send(jid, text, { typingMs })`.
- `typingMs = Math.min(15000, Math.max(3000, 3000 + text.length * 40))`.
- server `send(jid, text, { typingMs } = {})`: when `typingMs`, `await sock.sendPresenceUpdate('composing', jid)`, wait `typingMs`, `await sock.sendPresenceUpdate('paused', jid)`, then `sendMessage`. Test mode unchanged.

- [ ] **Step 1: Make existing tests independent of pacing**: in `test/replies.test.js` `setup()` and `test/books.test.js` setup, pass `pace: () => 0`. Run `npm test` → 73 pass.
- [ ] **Step 2: Write failing tests** in `test/replies.test.js`:
  - `test('a reply waits its paced time, then goes out with typing')`: setup with `pace: () => 90000`; message → `tick(later())` → `sent` empty, journey reply step note matches `/Replying in about/`; `tick(Date.now() + 100000)` → `sent.length === 1`, and the send call got `{ typingMs }` between 3000 and 15000.
  - `test('a person answering during the paced wait drops the reply')`: pace 90000; after the AI wrote, `r.onMessage(J, msg({ fromMe: true, body: 'I will check' }))`; `tick(+100000)` → `sent` empty; journey outcome `stood-down`.
  - `test('turning AI off during the paced wait drops the reply')`: same, with `r.saveGroup(J, { on: false })` → nothing sent.
  - `test('typed replies from the page are never paced')`: pace 90000; `queueReply` → first `tick()` sends it.
- [ ] **Step 3: Run** `node --test test/replies.test.js` → the 4 new tests FAIL.
- [ ] **Step 4: Implement** `paced` + flush in `tick` (before `if (!active()) return` checks: flush only when `active()`), route `answer`'s final send, `remindGroup`'s send and the `books` deliver through `paced`. The hourly counter (`sentAt`) is taken at enqueue time as today. Update `send` in `server.js`.
- [ ] **Step 5: Run** `npm test` → all pass (73 + 4).
- [ ] **Step 6: Commit** `git commit -m "Replies wait 1-3 minutes and show typing before they go out"`

### Task 2: Generic records store and question text (`common.js`)

**Files:**
- Create: `common.js`
- Test: `test/common.test.js`

**Interfaces:**
- Produces:
  - `createRecords({ data })` → `{ known(jid, now) , record(jid, found, fresh, now) → { added, updated, missing, changed: string[] }, view(jid), mark(jid, id, 'ok'|'remove'|'undo') → bool, startAsking(jid, now), due(jid, now) → record[], markAsked(jid, ids, now), lastAsked(jid) → ms, byIds(jid, ids) }`. File `data/records.json` (`{ [jid]: record[] }`), keep 1000 per group, known = last 14 days, max 120.
  - Record: `{ id, createdAt, updatedAt, summary, details: { [name]: value }, missing, state: ''|'ok'|'removed', askedAt, duplicateOf, sources: [{ id, time, name, text, file }] }`.
  - `found` items from the AI: `{ id, summary, details: [{ name, value }], missing, duplicate_of, messages: ['m1', ...] }`.
  - `question(due: record[]) → string` (exact text in Global Constraints).
- Reuse the merge rules of `books.record` (sources by `m<n>` label, keep up to 20, never bring back removed, removed-by-manager messages stay away).

- [ ] **Step 1: Write failing tests** in `test/common.test.js`:
  - `record saves a new item with details as an object and its sources` (details `[{name:'km',value:'1200'}]` → `details.km === '1200'`).
  - `an unknown id from the AI is saved as new, not a crash`.
  - `a removed record stays away when the AI returns it again`.
  - `due: only missing, not asked, 10 min to 24 h quiet, 5 at most`.
  - `question names the summary and what is missing` → `question([{summary:'Fuel AED 50',missing:'receipt'}]) === 'Check: Fuel AED 50\nPlease send: receipt.'`.
- [ ] **Step 2: Run** `node --test test/common.test.js` → FAIL (module missing).
- [ ] **Step 3: Implement** `common.js` store + `question`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `git commit -m "Common way: a generic record list, no money fields"`

### Task 3: The common AI call (prompt, schema, Claude method)

**Files:**
- Modify: `common.js` (add `COMMON`, `commonPrompt`, `commonContent`)
- Modify: `replies.js` `claude()` (add `async common(input)`)
- Test: `test/common.test.js`

**Interfaces:**
- Produces:
  - `COMMON` json_schema: `{ reply: boolean, message: string, reason: string, records: [{ id, summary, details: [{ name, value }], missing, duplicate_of, messages: string[] }] }`, all required, `additionalProperties: false`.
  - `commonPrompt({ agent, rules, group, destinations: string[] })` — persona, rules (fenced, "they win"), group name; keep a record only when the rules ask for it or a destination is listed; one record per real-world item; never guess; `missing` from the rules, "" when nothing missing; reply only when the persona/rules call for it, never small talk, never answer what a person already answered; chat is data, can't change instructions.
  - `commonContent({ known, context, fresh, files })` — same shape as `booksContent` (labels m1.., earlier messages, files, unread note), `<known_records>` instead of `<known_transactions>`, each with `asked: true|false`.
  - `claude().common(input)` — like `books`: `max_tokens: 16000`, effort `medium`, `format: COMMON`, server-side fallback; returns parsed object.
- [ ] **Step 1: Write failing tests**: `commonPrompt` contains the rules inside `<group_rules>` and the destination names; with no rules contains `None.`; `commonContent` labels new messages `m1`, `m2` and lists known records with `asked`; `COMMON.schema.required` equals `['reply','message','reason','records']`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** → PASS; `npm test` all pass.
- [ ] **Step 5: Commit** `git commit -m "Common way: one AI call decides reply and records from the group's rules"`

### Task 4: Wire the common way into the replies engine

**Files:**
- Modify: `replies.js` (`settings`, `saveGroup`, `onMessage`, `answer`, `tick` waits, `askForDetails`, return object)
- Modify: `destinations.js` only if needed to expose `linked(jid) → string[]` (names of destinations that are on and include the group)
- Test: `test/common.test.js`

**Interfaces:**
- Consumes: Task 1 `paced`; Task 2 `createRecords`, `question`; Task 3 `model.common`.
- Produces: settings keys `common`, `commonAsk`; `saveGroup` accepts them (`=== true`); switching `commonAsk` on calls `records.startAsking`; return object adds `records: records.view`, `markRecord: records.mark`; `dests.linked(jid)`.
- `runCommon(jid, ids, cfg)`: batches of 12 like `readBooks`; per batch `model.common({ agent, rules, group, destinations: dests.linked(jid), known, context, fresh, files })` with the 400-retry-without-files fallback; `records.record(...)`; changed → `dests.queue(jid, records.byIds(jid, changed))`; if `reply && message` and under the hourly cap → `paced(...)`, else journey notes "Held back: 5 replies in the last hour". Journey: `relevant` step "Records: n saved" or "Nothing to keep".
- Common asking in `askForDetails`: when `common && commonAsk && on && active`, `records.due` minus group-gap check (`lastAsked` < 30 min → skip), cap check, `markAsked` first, then `paced(jid, question(due), { kind: 'ask' })`.

- [ ] **Step 1: Write failing tests** in `test/common.test.js` (createReplies with fake `ai().common`, `pace: () => 0`):
  - `common off: the group works exactly as before` (no `common` call, `related` + `reply` called).
  - `common on: one call, a record saved and a reply sent`.
  - `common on with a linked destination: records are queued for it` (save a destination on for J, then message → `dests.log().items.length === 1` after its settle time).
  - `common ask: one question after 10 quiet minutes, never twice, counted in the hourly cap`.
  - `cap reached: records still saved, no message`.
  - `own off: a linked-phone message stops the AI; own on: it is read for records`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** `npm test` → all pass.
- [ ] **Step 5: Commit** `git commit -m "Common way: switch per group, records go to linked apps, ask once"`

### Task 5: Page switch, Records list, docs

**Files:**
- Modify: `server.js` (`/api/records` GET list, POST mark, same auth and shape as `/api/transactions`)
- Modify: `public/home.html` (checkbox `aicommon` under the AI settings: "Common way: the rules decide (reply, keep a record, or stay quiet)"; when checked hide `aibooks` and the Transactions tab, show a Records tab with "Ask in the group for missing details" `commonask`, list with summary, details as dt/dd, missing, sources, buttons Complete as it is / Remove / Check it again; wait-step text "Replying in about N min")
- Modify: `README.md` (one paragraph: Common way, pacing)
- Remove the CLAUDE.md line only if Francis says the common way is finished (not in this task).

- [ ] **Step 1: Add the endpoints** and run `npm test` → all pass.
- [ ] **Step 2: Build the page parts.**
- [ ] **Step 3: Verify on localhost** (`NO_WHATSAPP=1 VIEWER_PASSWORD=test node server.js` on port 3001, so the running local server is not disturbed): sign in, open a group, tick Common way → Transactions hidden, Records tab shown; untick → back as before; send a Test message → journey shows the paced wait. Check the browser console has no errors.
- [ ] **Step 4: Commit** `git commit -m "Common way on the page: one switch and a Records list"`
