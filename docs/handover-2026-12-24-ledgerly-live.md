# Handover: Ledgerly drafts from WhatsApp, going live (24 Dec 2026)

Where we stopped on 23 Dec (night, laptop). Give this file to Claude at the office and say "continue from here".

## Goal

New messages and photos in the WhatsApp **Accounting** group go through the AI and arrive in **live Ledgerly** as **draft** vouchers (PV for expenses, JV for transfers between Ain Al Reem's own accounts), with the photo attached and unsure items marked "Not confirmed". No manual approval in WA Observer; the accountant posts the drafts in Ledgerly. The rules come from the `ledgerly-bookkeeper` skill (the bookkeeping part, not the browser steps).

## Where things are

| | State |
|---|---|
| WA Observer code | On GitHub `main` (PR #2 merged, commit a1a4216): Send to apps, Test message, Send to node. 62 tests pass. **Not on Hostinger yet**: live still runs the old version. |
| Ledgerly code | One change, `server/auth.js` (+22 lines, key login for other apps). On GitHub branch **`api-key-login`** (commit ef16729). **Not merged into `main`, no pull request, not on Hostinger.** Ledgerly's own test suite has not been run on it. |
| Tested | Only on the laptop: local WA Observer (test mode) to a local test copy of Ledgerly (database `ledgerly_wa_test`, from the 7 Dec backup). Drafts #1 Al Banan (PV), #2 Gulf Sands (PV, VAT inside), #3 Main to Ayla AED 15,000 (JV, balanced). Automatic retry also worked when Ledgerly was down. |
| Rules | Saved only in the laptop's local settings. Full text below, to paste on live. |

The key login is **off** unless `API_KEY` and `API_KEY_USER` are set on the server. Without them Ledgerly behaves exactly as today. The key acts as one user, so give it a dedicated user with the accountant role.

## Morning steps, in order

Ask Francis before each step that changes Ledgerly (he is careful with the accounting app).

**Before starting:** `git pull` in both repos (`whatsapp-observer` and `Ledgerly-1-Dec-2026/Accounting`). Only that Accounting folder, not other copies.

**A. Live Ledgerly**
1. In live Ledgerly (UI): create a user, for example "WA Observer", role **accountant**, with its own email. Check that account **1213002 Blue Credit Card-7054** exists in the chart.
2. Run Ledgerly's tests on branch `api-key-login` (needs a test Postgres, see `tests/helpers/db.js`), then open a pull request and merge into `main` once Francis says yes.
3. Update live Ledgerly on Hostinger the usual way (see commit c1a8b06, "Go live on Hostinger web hosting with PGlite").
4. In Hostinger, Ledgerly's Node.js app, environment variables: `API_KEY` = a new long random secret (generate it on the day; never commit it or put it in chat logs), `API_KEY_USER` = the WA Observer user's email. Restart the app.
5. Check: a request with `Authorization: Bearer <key>` to `/api/accounts` returns 200; a wrong key returns 401. The normal sign-in still works.

**B. Live WA Observer** (https://wa.saifholdinggroup.com)
6. Deploy the latest `main` to Hostinger with the README's upload steps (the file list must include `destinations.js`, or the app won't start).
7. Check the page opens and WhatsApp stays connected (do not unlink or re-link).

**C. Set up on the live page (Francis can do this himself)**
8. Accounting group settings: AI **on**, **Transactions on**, "ask in group" **off** (so nothing is posted in the group).
9. **Send to apps**, then **New**:
   - Name: `Ledgerly expenses`
   - Endpoint: `POST https://<live Ledgerly address>/api/vouchers/drafts`
   - Key: Bearer, the same `API_KEY`
   - Groups: Accounting
   - Sample JSON and Instructions: below
   - Lookup: name `accounts`, URL `https://<live Ledgerly address>/api/accounts`, fields `id, code, name, type, subtype`
   - Files: **After**, URL `https://<live Ledgerly address>/api/attachments/voucher_draft/{{id}}`, field `files`
   - More: id path `id`
10. Press **Check**, then **Preview** (both send nothing). If the preview looks right, switch it **on**.
11. Stop running the Chrome `ledgerly-bookkeeper` skill on the Accounting group, so nothing is drafted twice.
12. Watch the first real expense: the Send to node turns green with the draft number, then check it under Vouchers, Draft · Not posted.

## Sample JSON (paste as is)

The ids are from the test copy; the AI takes the real ids from the accounts lookup.

```json
{
  "type": "PV",
  "date": "2026-12-23",
  "party": "ADNOC",
  "reference": "INV-1001",
  "narration": "ADNOC fuel top-up, paid from Main bank (WhatsApp Accounting group, 23.12.2026)",
  "cash_account_id": 715,
  "lines": [
    {
      "account_id": 740,
      "description": "Fuel",
      "amount": 50000,
      "vat": "included",
      "debit": 0,
      "credit": 0
    }
  ],
  "not_confirmed": false,
  "confirm_note": ""
}
```

## Instructions (paste as is)

```text
Company: only Ain Al Reem Properties LLC. Skip (send false) anything for Madar Al Wadi Contracting, Two Bhai Restaurant, Ranimas, Heroes Zone, the JVC School build or Prime Elite, except when Ain Al Reem itself funds one of them (see PV funding).
Skip completely anything paid from or into the Mashreq Al Islami account ending 417: it belongs to Madar Al Wadi.
Skip income and refunds.

Voucher type:
- PV for an expense: party = the vendor; cash_account_id = the Ain Al Reem bank or card it was paid from; one line: account_id = the expense account that fits, amount = total paid, vat = "included" if the invoice shows VAT inside the total, "added" only if the amount given is before VAT, else "none".
- PV for inter-company funding (Ain Al Reem pays a sibling company): party = the sibling; account_id = its Due From Related Parties account (e.g. 1250001 Madaralwadi Building Contracting LLC); vat "none". Narration: "Inter-company funding transfer - Ain Al Reem <bank> to <company> <their bank> (WhatsApp Accounting group, DD.MM.YYYY)."
- JV for a transfer between Ain Al Reem's own accounts (own account payment): party and cash_account_id null; two lines, no amount or vat: line 1 debit = amount on the destination account, description "Transfer in from <source> account"; line 2 credit = amount on the source account, description "Transfer out to <destination> account". Debits must equal credits. Narration: "Internal bank transfer - Ain Al Reem Properties LLC <source> to Ain Al Reem Properties LLC <destination> (own account payment, WhatsApp Accounting group, DD.MM.YYYY). Ref <ref>"

Accounts (by code, find the id in the accounts lookup):
1212001 Management, 1212002 Ayla, 1212003 Main, 1212004 Park (Ain Al Reem banks).
Emirates NBD account numbers: ...4701 Main, ...4702 Ayla, ...4703 Park, ...4704 Management.
Card ending 7054: 1213002 Blue Credit Card-7054.
Empower or district cooling bills: 5110003 Chiller Fee Paid.
3300001 Shareholders current account: never choose it yourself; if a message says to charge the owner, use it and still flag not confirmed.
Card ending 1498 is the owner Mr. Aron Akhtar's personal card: record it, flag not confirmed, ask if it is personal.
If an account code above is not in the lookup, leave that account null and flag it.

Narration for an expense: vendor, what it was for, the card or account used if stated, and the WhatsApp date as DD.MM.YYYY. At most 250 characters.
reference: the invoice, receipt or bank reference number.
When anything is unsure or missing (company, account, bank, invoice, personal or not), still send it with not_confirmed true and a specific question in confirm_note. Never hold it back.
confirm_note: at most 450 characters, short numbered points.
Amounts in lines (amount, debit, credit) are in fils: AED x 100 as a whole number, e.g. AED 1,312.50 is 131250.
```

## Things to know

- Ledgerly amounts given as numbers are fils (AED x 100). Narration max 255 characters, "What needs confirming" max 500: the instructions already cover this.
- Each transaction is sent once per app. If Ledgerly is down, it retries after 1, 5, 30 and 120 minutes. A send cut off midway waits for **Send again**.
- When the skill's rules change in claude.ai, paste the changed rules into the Instructions box too; the program does not sync with skills.
- The Test message button shows only when WhatsApp is off, so it won't appear on live.
