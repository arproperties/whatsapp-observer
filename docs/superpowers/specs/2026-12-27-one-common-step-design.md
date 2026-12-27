# One common step for every group, and human-paced replies (27 Dec 2026)

## Why

WA Observer grew one layer per kind of group: plain replies (JVC School), then a money layer for Accounting (`books.js`: fixed money fields, fixed "Accounts check" questions), then more special cases. Each new kind of group (drivers sharing km photos, attendance...) would need another layer, more code and a bigger form. Francis wants one simple, common system:

**message → AI reads it with the group's rules → it replies, reminds, saves a record (sent on to any destination linked to the group), or stays quiet.**

Rules = the group's instruction box, plus what it learns from the chat when learning is on (both exist today). A new kind of group needs only rules, never new code.

Second problem, seen on live (JVC School group): replies go out about 8 seconds after the chat goes quiet, with no "typing…". That looks like a bot and risks a WhatsApp ban.

## Goals

1. One common AI step per group, the same code for every kind of group, driven only by the group's rules (and agent persona).
2. Records are generic: no money fields in code. Destinations ("Send to apps") shape them, as they already do from their own sample and instructions.
3. Asking the group for missing details is generic: the AI says what is still missing for a record (from the rules); plain code decides when to ask and makes sure it is asked once.
4. Human pacing for every message the app sends to a group by itself (AI replies, questions about missing details, daily reminder): a random 1 to 3 minute wait, then "typing…", then the message.

## Non-goals

- No change to Ledgerly. No change to how destinations deliver (`destinations.js` keeps working as is).
- No new kinds of group logic, no per-scenario fields, no new questions to Francis about what each group does.
- Not removing the old Transactions mode now. That is a later, separate decision once every group has moved.

## Anti-goals (a failure even if it works)

- Anything that disturbs what runs today: the Accounting group, the Ledgerly destination, JVC School replies, tomorrow's go-live. Existing groups keep their current behaviour until Francis switches each one over himself.
- A bigger or more confusing settings form. The new way adds one switch, and when it is on the Transactions switches are hidden.
- More messages in groups than today (ban risk). The 5 replies per hour cap and the daily AI limit stay.

## Approaches

- **A. One common step (picked by Francis).** One AI call per batch reads the messages with the group's rules and decides reply / record / nothing. Records are generic. Built next to the old Transactions mode, switched on per group.
- B. Keep the money layer and let the rules box choose its fields and questions. Less work, but still a separate layer per kind of group: the problem stays. Rejected.

## Design (decided)

### Per-group switch
- New group setting `common` (default **false**). Existing groups, settings and data are untouched.
- With `common` on, the group uses the new step; `books` / `booksAsk` are ignored for it (kept in the file, not deleted, so switching back restores the old way).
- Page: one checkbox in the group's AI settings, e.g. "Common way (rules decide: reply, record or stay quiet)". When on, the Transactions checkbox and tab are hidden and a "Records" list is shown instead (same look as today's transactions list: summary, details, missing, OK / Remove).

### The common step (replaces relevant → reply for common groups)
After the pause, one main-model call gets:
- the agent persona, the group's rules, the group name;
- earlier messages and the new ones (labels m1, m2 ...), with their files (as the transaction reader does today: pictures and PDFs, falling back to text when Claude refuses a file);
- the group's known records from the last 14 days (id, summary, details, missing, whether already asked), so it updates instead of repeating;
- whether any destination is linked to this group (names only).

It returns (structured output):
```
{ reply: bool, message: string, reason: string,
  records: [ { id: string ("" = new), summary: string, details: { <name>: <text> ... } as a list of {name, value},
               missing: string ("" = nothing missing), duplicate_of: string, messages: ["m1", ...] } ] }
```
- `records` is empty unless the rules (or a linked destination) call for keeping something. The prompt says: keep a record only when the group's rules ask for it or a destination is linked; one record per real-world item (an invoice, its proof and "paid" are one record); never guess; use the rules to say what is missing.
- Messages from the linked phone follow the group's existing "answer messages from our own number" setting (`own`): on = read like any other message (also for records); off = a person answering, stop. (Claude's call.)
- Waiting: a group with a destination linked or asking on uses today's transaction wait (45 s quiet, 4 min at most, batches up to 100, no head start), because an invoice and its proof come minutes apart; any other common group uses its own quiet time and head start, as reply groups do now. (Claude's call.)
- Reply follows today's reply rules (persona, rules, don't answer what a person already answered, no small talk). The cheap "related?" pre-check stays in front of it for groups with no destination linked and asking off; with either on, the main call always runs (records can come from any message). (Claude's call.)

### Records (generic, new file `data/records.json`, per group)
- Stored like transactions today: `id, createdAt, updatedAt, summary, details{}, missing, state ('' | ok | removed), askedAt, duplicateOf, sources[] (message id, time, name, text, file)`.
- Same merge rules as `books.record`: update by id, keep sources, never bring back a removed one.
- Changed records go to `dests.queue(jid, records)` exactly as transactions do now. Destinations receive the record object (with `sources`, `jid`) as their `tx`: `fillContent` already sends whatever object it is given.

### Asking for missing details (generic)
- Plain code, same timing as today's Accounts check: a record is asked about only if `missing` is not empty, its state is '', it has not been asked before, its last news is 10+ minutes old and under 24 hours old, the group was not asked in the last 30 minutes, at most 5 records per message.
- The question text is built by code from the record's `summary` and `missing` (no money words in code), e.g. `Check: <summary>\nPlease send: <missing>.`
- Only when the group allows it: a group setting "Ask in the group for missing details" (reuse the meaning of today's `booksAsk`, as `commonAsk`, default off).

### Human pacing (every group, old and common)
- Every message the app sends to a group by itself (AI reply, missing-details question, daily reminder) goes through one paced send: wait a random 60 to 180 seconds counted from the last message in the group, show "typing…" (WhatsApp presence `composing`) for 3 to 15 seconds depending on the reply length, then send.
- During the wait: if a person answers from the linked phone, or the group's AI is turned off, or WhatsApp disconnects, the reply is dropped (as today's checks after the AI call).
- This applies to existing groups too, from the first release (Francis asked for it for JVC School on live). It is the one deliberate change to today's behaviour.
- The wait is counted once, from when the reply is ready: it does not restart when others post (a busy chat would push it back forever). The reply is still sent unless a person answered from the linked phone, AI was turned off, or WhatsApp disconnected. (Builder's call, by Claude.)
- Messages a person types on the page are sent at once (unchanged).
- The 5 replies per hour cap and the daily AI limit are unchanged. Missing-details questions count toward the cap. When the cap is hit, the common step still runs and saves records; only the message is held back. (Claude's call.)

### Journeys on the page
- Common groups show the same steps: filter → wait → read (the common step) → reply and/or "Records: n saved" → Send to. The wait step shows the paced wait ("Replying in about 2 min").

## Constraints
- Must not break the 73 existing tests; old Transactions mode keeps its tests.
- Same Claude call style as today (`api.beta.messages.create`, structured output, server-side fallback).
- Deploy = GitHub push; nothing pushed without Francis's OK.

## Left to the builder
- Exact prompt wording, schema shape for `details` (list of name/value pairs is fine), file names of new modules.
- How "typing…" is passed from `replies.js` to the WhatsApp socket in `server.js`.
- Exact page layout of the switch and the Records list, keeping it as small as today's Transactions part.
