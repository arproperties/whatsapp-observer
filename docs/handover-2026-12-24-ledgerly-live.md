# Handover: Ledgerly drafts from WhatsApp, going live (24 Dec 2026)

## For Francis

At the office, open Claude in the `whatsapp-observer` project and type:

> git pull, then run docs/handover-2026-12-24-ledgerly-live.md

That's all. You don't need to remember anything below: Claude leads every step and tells you exactly what to click, one step at a time.

## For Claude: how to run this

- **You lead.** Do each step below yourself where you can; where only Francis can (Hostinger panel, Ledgerly or WA Observer screens), tell him exactly what to click and type, one step per message, and wait until he says done.
- **Keep it simple.** Short messages, plain words, no git or tech terms he doesn't need. Don't give him choices or background unless he asks. He finds long explanations confusing.
- **Ask before anything that changes Ledgerly** (deploy, settings, restart). He is careful with the accounting app. Work only in `Ledgerly-1-Dec-2026/Accounting`, never other copies.
- **The key.** Live Ledgerly has no key yet: the key login is new. Generate **one new** random key (e.g. `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`). The same key goes in exactly two places: Ledgerly's Hostinger setting `API_KEY`, and the **Key** field in WA Observer's Send to apps. Give it to him only at the moment he pastes it. Never commit it or write it in any file.

## Goal

New messages and photos in the WhatsApp **Accounting** group go through the AI and arrive in **live Ledgerly** as **draft** vouchers (PV for expenses, JV for transfers between Ain Al Reem's own accounts), with the photo attached and unsure items marked "Not confirmed". No manual approval in WA Observer; the accountant posts the drafts in Ledgerly. The rules come from the `ledgerly-bookkeeper` skill (the bookkeeping part, not the browser steps).

## Where things are

| | State |
|---|---|
| WA Observer code | On GitHub `main` (commit 5a89beb, 27 Dec): Send to apps with **no lookups** (removed 27 Dec: the AI sends account **codes**, not Ledgerly ids). 73 tests pass. **Not on Hostinger yet**: live still runs the old version. |
| Ledgerly code | One change, `server/auth.js` (+22 lines, key login for other apps). Merged into `main` on GitHub (commit ef16729; the branch was deleted). **Not on Hostinger yet.** Ledgerly's own test suite has not been run on it. |
| Tested | Only on the laptop: local WA Observer (test mode) to a local test copy of Ledgerly (database `ledgerly_wa_test`, from the 7 Dec backup). Drafts #1 Al Banan (PV), #2 Gulf Sands (PV, VAT inside), #3 Main to Ayla AED 15,000 (JV, balanced). Automatic retry also worked when Ledgerly was down. |
| Rules | Saved only in the laptop's local settings. Full text below, to paste on live. |

The key login is **off** unless `API_KEY` and `API_KEY_USER` are set on the server. Without them Ledgerly behaves exactly as today. The key acts as one user, so give it a dedicated user with the accountant role.

## Steps, in order

**0.** `git pull` in both repos (`whatsapp-observer` and `Ledgerly-1-Dec-2026/Accounting`).

**A. Live Ledgerly**
1. Francis, in live Ledgerly: create a user "WA Observer", role **accountant**, with its own email (ask him for the email he used). Check that account **1213002 Blue Credit Card-7054** exists in the chart.
2. The key-login change is already in `main`. Update live Ledgerly on Hostinger the usual way (see commit c1a8b06, "Go live on Hostinger web hosting with PGlite"; find out with Francis how he deploys it).
3. Generate the key (see above). Francis, in Hostinger, Ledgerly's Node.js app, environment variables: add `API_KEY` = the key, `API_KEY_USER` = the WA Observer user's email. Restart the app.
4. Check: `Authorization: Bearer <key>` to `/api/accounts` returns 200; a wrong key returns 401; his normal sign-in still works.

**B. Live WA Observer** (https://wa.saifholdinggroup.com)
5. Deploy the latest `main` to Hostinger with the README's upload steps (the file list must include `destinations.js`, or the app won't start). Francis may deploy it himself: just guide him.
6. Check the page opens and WhatsApp stays connected (never unlink or re-link).

**C. Set up on the live page** (guide Francis field by field)
7. Accounting group settings: AI **on**, **Transactions on**, "ask in group" **off** (so nothing is posted in the group).
8. **Send to apps**, then **New**:
   - Name: `Ledgerly expenses`
   - Endpoint: `POST https://<live Ledgerly address>/api/vouchers/drafts`
   - Key: Bearer, the same key as step 3
   - Groups: Accounting
   - Sample JSON and Instructions: below
   - Files: **After**, URL `https://<live Ledgerly address>/api/attachments/voucher_draft/{{id}}`, field `files`
   - More: id path `id`; update address `https://<live Ledgerly address>/api/vouchers/drafts/{{id}}` (so a draft gets later details)
9. Press **Check**, then **Preview** (both send nothing). If the preview looks right, switch it **on**.
10. Tell Francis to stop running the Chrome `ledgerly-bookkeeper` skill on the Accounting group, so nothing is drafted twice.
11. Watch the first real expense: the Send to node turns green with the draft number; check it in Ledgerly under Vouchers, Draft · Not posted.

## Sample JSON (paste as is)

Accounts go as codes (`cash_account_code`, `account_code`). Until Ledgerly reads them (see "Still open" below), drafts arrive with the accounts empty and the accountant picks them.

```json
{
  "type": "PV",
  "date": "2026-12-23",
  "party": "ADNOC",
  "reference": "INV-1001",
  "narration": "ADNOC fuel top-up, paid from Main bank (WhatsApp Accounting group, 23.12.2026)",
  "cash_account_code": "1212003",
  "lines": [
    {
      "account_code": "5110001",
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
- PV for an expense: party = the vendor; cash_account_code = the code of the Ain Al Reem bank or card it was paid from; one line: account_code = the code of the expense account that fits, amount = total paid, vat = "included" if the invoice shows VAT inside the total, "added" only if the amount given is before VAT, else "none".
- PV for inter-company funding (Ain Al Reem pays a sibling company): party = the sibling; account_code = the code of its Due From Related Parties account (e.g. 1250001 Madaralwadi Building Contracting LLC); vat "none". Narration: "Inter-company funding transfer - Ain Al Reem <bank> to <company> <their bank> (WhatsApp Accounting group, DD.MM.YYYY)."
- JV for a transfer between Ain Al Reem's own accounts (own account payment): party and cash_account_code null; two lines, no amount or vat: line 1 debit = amount, account_code = the destination account's code, description "Transfer in from <source> account"; line 2 credit = amount, account_code = the source account's code, description "Transfer out to <destination> account". Debits must equal credits. Narration: "Internal bank transfer - Ain Al Reem Properties LLC <source> to Ain Al Reem Properties LLC <destination> (own account payment, WhatsApp Accounting group, DD.MM.YYYY). Ref <ref>"

Accounts (write the code; Ledgerly matches it):
1212001 Management, 1212002 Ayla, 1212003 Main, 1212004 Park (Ain Al Reem banks).
Emirates NBD account numbers: ...4701 Main, ...4702 Ayla, ...4703 Park, ...4704 Management.
Card ending 7054: 1213002 Blue Credit Card-7054.
Empower or district cooling bills: 5110003 Chiller Fee Paid.
3300001 Shareholders current account: never choose it yourself; if a message says to charge the owner, use it and still flag not confirmed.
Card ending 1498 is the owner Mr. Aron Akhtar's personal card: record it, flag not confirmed, ask if it is personal.
If you are not sure which code fits, leave that account null and flag it.

Narration for an expense: vendor, what it was for, the card or account used if stated, and the WhatsApp date as DD.MM.YYYY. At most 250 characters.
reference: the invoice, receipt or bank reference number.
When anything is unsure or missing (company, account, bank, invoice, personal or not), still send it with not_confirmed true and a specific question in confirm_note. Never hold it back.
confirm_note: at most 450 characters, short numbered points.
Amounts in lines (amount, debit, credit) are in fils: AED x 100 as a whole number, e.g. AED 1,312.50 is 131250.
```

## Things to know

- Ledgerly amounts given as numbers are fils (AED x 100). Narration max 255 characters, "What needs confirming" max 500: the instructions already cover this.
- Each transaction is sent once per app. If Ledgerly is down, it retries after 1, 5, 30 and 120 minutes. If a draft may already have been saved (no answer came back), it waits for **Send again**: check Ledgerly first. Later details update the same draft, unless someone changed or posted it.
- When the skill's rules change in claude.ai, paste the changed rules into the Instructions box too; the program does not sync with skills.
- The Test message button shows only when WhatsApp is off, so it won't appear on live.

## Done: Ledgerly reads account codes (live 28 Dec 2026)

**28 Dec: the code is done and pushed** (Ledgerly `main`, commit 8bf07fb; worked in `~/Sites/Accounting`, same repo). `codesToIds` in `server/vouchers.js` turns `cash_account_code` and `lines[].account_code` into ids before `draftFields`; an unknown code, a parent or closed account, or an expense on a PV (CFO rule) stays empty, the draft is marked Not confirmed and `confirm_note` says why. An id that is sent wins. Test added in `tests/vouchers.test.js`; full suite 120/123, the one failure is the saifsys sync "waiting check" test, failing the same without this change. The same push carried the owner's "Supplier refund" commit (63c277a). **Deployed to live Ledgerly on 28 Dec** (Hostinger build 01a2bbab, owner's go): drafts from WhatsApp now arrive with their accounts filled. Below is how it was before, kept for reference.

Half done on purpose (27 Dec). WA Observer sends `cash_account_code` and `lines[].account_code` (chart codes such as 1212003). Ledgerly's draft API (`server/vouchers.js`, `draftFields`) only reads `cash_account_id` / `account_id` and ignores unknown fields, so drafts save fine with the accounts empty.

To finish, in `Ledgerly-1-Dec-2026/Accounting` only, with Francis's yes for every step: in `draftFields`, when an id is missing but a code is given, find the account by code in the company's chart and use its id; an unknown code stays empty and is noted in `confirm_note`. Add a test. Then deploy Ledgerly. Nothing changes in WA Observer.
