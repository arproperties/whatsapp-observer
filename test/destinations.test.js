import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDestinations, schemaOf, fillPrompt, csvList } from '../destinations.js';

const JID = '123@g.us';
function setup({ answer = () => ({ status: 200, body: { id: 77 } }), fill = () => ({ send: true, reason: 'expense', payload: { amount: 50, party: 'ADNOC' } }), extra = {}, settleMs = 0 } = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'dest-'));
  const media = path.join(data, 'g'); fs.mkdirSync(path.join(media, 'media'), { recursive: true });
  fs.writeFileSync(path.join(media, 'media', '1_slip.jpg'), 'jpgbytes');
  const calls = [], steps = [];
  const fetchImpl = async (url, o) => {
    calls.push({ url, ...o });
    const a = answer(url, o, calls.length);
    if (a instanceof Error) throw a;
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status });
  };
  const d = createDestinations({ data, ai: () => ({ fill: async (i) => fill(i) }), files: (jid, rel) => path.join(media, rel), fetchImpl, settleMs,
    journey: (ids, s, note) => steps.push([ids, s, note]) });
  const dest = d.save({ name: 'Books', on: true, url: 'http://app.test/api/drafts', auth: { type: 'bearer', secret: 'k3y' }, sample: '{"amount": 1, "party": "x"}',
    files: 'after', filesUrl: 'http://app.test/api/files/{{id}}', groups: [JID], ...extra });
  const tx = { id: 't1', amount: 50, party: 'ADNOC', sources: [{ id: 'm1', time: '10:00', name: 'Ali', text: 'paid', file: 'media/1_slip.jpg' }] };
  return { d, dest, tx, calls, steps, data };
}

test('the sample JSON becomes a strict schema, every value nullable', () => {
  const s = schemaOf({ a: 1, b: 'x', c: [{ d: true }] });
  assert.deepEqual(s.required, ['a', 'b', 'c']);
  assert.equal(s.additionalProperties, false);
  assert.deepEqual(s.properties.a, { anyOf: [{ type: 'number' }, { type: 'null' }] }); // 1 in the sample still allows 1312.5
  assert.equal(s.properties.c.items.properties.d.anyOf[0].type, 'boolean');
});

test('a transaction is sent once with the key, then its files go to the new record', async () => {
  const { d, tx, calls, steps } = setup();
  d.queue(JID, [tx]);
  await d.tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'http://app.test/api/drafts');
  assert.equal(calls[0].headers.Authorization, 'Bearer k3y');
  assert.deepEqual(JSON.parse(calls[0].body), { amount: 50, party: 'ADNOC' });
  assert.equal(calls[1].url, 'http://app.test/api/files/77');
  assert.ok(calls[1].body instanceof FormData);
  const [x] = d.log().items;
  assert.equal(x.status, 'sent'); assert.equal(x.remoteId, 77); assert.deepEqual(x.files, ['media/1_slip.jpg']);
  assert.equal(steps.at(-1)[1], 'done');
  // the same transaction again: nothing more is sent
  d.queue(JID, [tx]); await d.tick();
  assert.equal(calls.length, 2);
});

test('a new file on a sent transaction is added to the same record, nothing else is resent', async () => {
  const { d, tx, calls, data } = setup();
  d.queue(JID, [tx]); await d.tick();
  fs.writeFileSync(path.join(data, 'g', 'media', '2_invoice.pdf'), '%PDF');
  d.queue(JID, [{ ...tx, sources: [...tx.sources, { id: 'm2', time: '10:05', name: 'Ali', text: 'invoice', file: 'media/2_invoice.pdf' }] }]);
  await d.tick();
  assert.equal(calls.length, 3);
  assert.equal(calls[2].url, 'http://app.test/api/files/77');
  assert.deepEqual(d.log().items[0].files, ['media/1_slip.jpg', 'media/2_invoice.pdf']);
});

test('an app that is down is tried again later; a refused record is not', async () => {
  const down = setup({ answer: () => ({ status: 503 }) });
  down.d.queue(JID, [down.tx]); await down.d.tick();
  assert.equal(down.d.log().items[0].status, 'retry');
  await down.d.tick(); // not due yet
  assert.equal(down.calls.length, 1);
  await down.d.tick(Date.now() + 2 * 60000);
  assert.equal(down.calls.length, 2);

  const bad = setup({ answer: () => ({ status: 400, body: { error: 'Pick the kind of voucher' } }) });
  bad.d.queue(JID, [bad.tx]); await bad.d.tick(); await bad.d.tick(Date.now() + 3600e3);
  assert.equal(bad.calls.length, 1);
  assert.equal(bad.d.log().items[0].status, 'failed');
  assert.match(bad.d.log().items[0].response.body, /Pick the kind/);
});

test('the AI can decide a transaction is not for this app', async () => {
  const { d, tx, calls } = setup({ fill: () => ({ send: false, reason: 'income, not an expense', payload: { amount: null, party: null } }) });
  d.queue(JID, [tx]); await d.tick();
  assert.equal(calls.length, 0);
  assert.equal(d.log().items[0].status, 'skipped');
});

test('one stopped mid-send is never resent by itself; Send again does it', async () => {
  const { d, tx, calls, data } = setup();
  d.queue(JID, [tx]);
  const f = path.join(data, 'deliveries.json'), dl = JSON.parse(fs.readFileSync(f, 'utf8'));
  Object.values(dl)[0].status = 'sending'; fs.writeFileSync(f, JSON.stringify(dl));
  d.recover(); await d.tick();
  assert.equal(calls.length, 0);
  assert.equal(d.log().items[0].status, 'failed');
  d.again(d.log().items[0].key); await d.tick();
  assert.equal(d.log().items[0].status, 'sent');
});

test('the key is never shown back, and kept when the form leaves it empty', () => {
  const { d, dest } = setup();
  assert.equal(dest.auth.secret, ''); assert.equal(dest.auth.hasSecret, true);
  const again = d.save({ ...dest, auth: { type: 'bearer', secret: '' } });
  assert.equal(again.auth.hasSecret, true);
  assert.throws(() => d.save({ name: 'x', url: 'ftp://a', sample: '{}' }), /http/);
  assert.throws(() => d.save({ name: 'x', url: 'http://a', sample: 'nope' }), /valid JSON/);
});

test('the AI filling the record also sees the transaction\'s files', async () => {
  let seen = null;
  const { d, tx } = setup({ fill: (i) => { seen = i; return { send: true, reason: '', payload: { amount: 1, party: 'x' } }; } });
  d.queue(JID, [tx]); await d.tick();
  assert.equal(seen.docs.length, 1);
  assert.equal(seen.docs[0].block.type, 'image');
  assert.equal(seen.docs[0].name, 'slip.jpg');
});

const later = (min) => Date.now() + min * 60000, posts = (calls) => calls.filter((c) => c.method === 'POST' && c.url.endsWith('/drafts')).length;
test('no answer, or a server error, on a new record: never resent by itself, even when details change', async () => {
  for (const a of [new Error('timeout'), { status: 500 }, { status: 502 }]) {
    const { d, tx, calls } = setup({ answer: () => a });
    d.queue(JID, [tx]); await d.tick(); await d.tick(later(500));
    d.queue(JID, [{ ...tx, amount: 60 }]); await d.tick(later(500));
    assert.equal(calls.length, 1); assert.equal(d.log().items[0].status, 'failed'); assert.match(d.log().items[0].error, /may have been saved/);
    d.again(d.log().items[0].key); await d.tick(); assert.equal(calls.length, 2);
  }
});
test('an app that could not be reached at all is tried again', async () => {
  const { d, tx, calls } = setup({ answer: (u, o, n) => (n === 1 ? Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) : { status: 200, body: { id: 5 } }) });
  d.queue(JID, [tx]); await d.tick(); assert.equal(d.log().items[0].status, 'retry');
  await d.tick(later(2)); assert.equal(d.log().items[0].status, 'sent'); assert.equal(posts(calls), 2);
});
test('a problem with the files never makes a second record', async () => {
  let broken = true;
  const { d, tx, calls } = setup({ answer: (u) => (u.includes('/files/') && broken ? new Error('cut off') : { status: 200, body: { id: 5 } }) });
  d.queue(JID, [tx]); await d.tick(); await d.tick(later(500));
  assert.equal(posts(calls), 1); assert.equal(d.log().items[0].status, 'sent'); assert.match(d.log().items[0].error, /Files/);
  broken = false; d.queue(JID, [tx]); await d.tick();
  assert.equal(posts(calls), 1); assert.deepEqual(d.log().items[0].files, ['media/1_slip.jpg']); assert.equal(d.log().items[0].error, '');
});
// a small app with one record that can be read, changed and deleted
function appWith(extra = {}) {
  const app = { rec: null, gone: false };
  const s = setup({ extra: { updateUrl: 'http://app.test/api/drafts/{{id}}' }, fill: (i) => ({ send: i.tx.amount !== 0, reason: 'r', payload: { amount: i.tx.amount, party: i.tx.party } }), ...extra,
    answer: (u, o) => {
      if (u.includes('/files/')) return { status: 200 };
      if (o.method === 'GET') return app.gone ? { status: 404 } : { status: 200, body: app.rec };
      if (o.method === 'DELETE') { app.gone = true; return { status: 200, body: { ok: true } }; }
      app.rec = JSON.parse(o.body); return { status: 200, body: { id: 9 } };
    } });
  return { ...s, app };
}
test('changed details update the same record', async () => {
  const { d, tx, calls, app } = appWith();
  d.queue(JID, [tx]); await d.tick(); d.queue(JID, [{ ...tx, amount: 75 }]); await d.tick();
  assert.equal(posts(calls), 1); assert.equal(app.rec.amount, 75);
  d.queue(JID, [{ ...tx, amount: 80 }]); await d.tick(); assert.equal(app.rec.amount, 80); assert.equal(d.log().items[0].error, '');
});
test('a record a person changed, or posted, is never written over', async () => {
  const { d, tx, app } = appWith();
  d.queue(JID, [tx]); await d.tick(); app.rec = { amount: 50, party: 'Fixed by hand' };
  for (const amount of [75, 76]) { d.queue(JID, [{ ...tx, amount }]); await d.tick(); assert.equal(app.rec.party, 'Fixed by hand'); assert.match(d.log().items[0].error, /Changed by someone/); }
  app.gone = true; d.queue(JID, [{ ...tx, amount: 77 }]); await d.tick();
  assert.equal(app.rec.amount, 50); assert.match(d.log().items[0].error, /no longer open/i);
});
test('a skipped one is sent when its details change', async () => {
  const { d, tx, calls } = appWith();
  d.queue(JID, [{ ...tx, amount: 0 }]); await d.tick(); assert.equal(d.log().items[0].status, 'skipped');
  d.queue(JID, [tx]); await d.tick(); assert.equal(d.log().items[0].status, 'sent'); assert.equal(posts(calls), 1);
});
test('details that change while a record is being sent follow it', async () => {
  let hook = () => {}; const x = appWith({ fill: async (i) => { const h = hook; hook = () => {}; h(); return { send: true, reason: '', payload: { amount: i.tx.amount, party: '' } }; } });
  hook = () => x.d.queue(JID, [{ ...x.tx, amount: 90 }]);
  x.d.queue(JID, [x.tx]); await x.d.tick(); await x.d.tick();
  assert.equal(posts(x.calls), 1); assert.equal(x.app.rec.amount, 90);
});

test('a new record waits for more news first, and each piece of news starts the wait again', async (t) => {
  const start = Date.now(); let clock = start; t.mock.method(Date, 'now', () => clock);
  const at = (min) => { clock = start + min * 60000; return clock; };
  const { d, tx, calls } = setup({ settleMs: 5 * 60000 });
  d.queue(JID, [tx]); await d.tick(at(0));
  assert.equal(calls.length, 0);
  at(4); d.queue(JID, [{ ...tx, party: 'ENOC' }]);                  // a second message, 4 minutes on
  await d.tick(at(6)); assert.equal(calls.length, 0);              // 6 minutes after the first, 2 after the second
  await d.tick(at(10)); assert.equal(posts(calls), 1);
  assert.equal(d.log().items[0].party, 'ENOC');                          // sent once, with the newest details
});
test('later details that say it is not for this app take out the untouched record', async () => {
  const { d, tx, calls, app, steps } = appWith();
  d.queue(JID, [tx]); await d.tick();
  d.queue(JID, [{ ...tx, amount: 0 }]); await d.tick();             // now the AI says: not for this app
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.url === 'http://app.test/api/drafts/9'));
  const [x] = d.log().items;
  assert.equal(x.status, 'skipped'); assert.equal(x.remoteId, ''); assert.equal(x.removed, 9);
  assert.match(steps.at(-1)[2], /Removed #9/);
  d.queue(JID, [tx]); await d.tick();                               // and back: it belongs here after all
  assert.equal(posts(calls), 2); assert.equal(d.log().items[0].status, 'sent');
});
test('a record a person changed, or posted, is never taken out', async () => {
  const touched = appWith();
  touched.d.queue(JID, [touched.tx]); await touched.d.tick(); touched.app.rec = { amount: 50, party: 'Fixed by hand' };
  touched.d.queue(JID, [{ ...touched.tx, amount: 0 }]); await touched.d.tick();
  assert.ok(!touched.calls.some((c) => c.method === 'DELETE'));
  assert.equal(touched.d.log().items[0].status, 'sent'); assert.match(touched.d.log().items[0].error, /not for/);

  const posted = appWith();
  posted.d.queue(JID, [posted.tx]); await posted.d.tick(); posted.app.gone = true;
  posted.d.queue(JID, [{ ...posted.tx, amount: 0 }]); await posted.d.tick();
  assert.ok(!posted.calls.some((c) => c.method === 'DELETE'));
  assert.equal(posted.d.log().items[0].remoteId, 9); assert.match(posted.d.log().items[0].error, /not for/);
});

test('the log comes a page at a time, newest first, without skipping rows saved in the same millisecond', () => {
  const { d, data } = setup();
  const rows = {}; for (let i = 0; i < 7; i++) rows['k' + i] = { key: 'k' + i, status: 'sent', at: 1000 + Math.floor(i / 2), tx: { amount: i } };
  fs.writeFileSync(path.join(data, 'deliveries.json'), JSON.stringify(rows));
  const seen = []; let page = d.log({ limit: 3 });
  for (;;) { seen.push(...page.items.map((x) => x.key)); if (!page.next) break; page = d.log({ before: page.next, limit: 3 }); }
  assert.deepEqual(seen, ['k6', 'k4', 'k5', 'k2', 'k3', 'k0', 'k1']);
  assert.equal(d.log({ before: '999:zz' }).items.length, 0);
});

test('the log can show one destination only, with counts per destination for the filter', async () => {
  const { d, dest, tx } = setup({ answer: (url) => (url.includes('hr') ? { status: 400 } : { status: 200, body: { id: 77 } }) });
  const hr = d.save({ name: 'HR', on: true, url: 'http://app.test/api/hr', sample: '{"name": "x"}', groups: [JID] });
  d.queue(JID, [tx]); await d.tick();
  assert.equal(d.log().items.length, 2);
  assert.deepEqual(d.log({ dest: hr.id }).items.map((x) => x.dest), ['HR']);
  assert.deepEqual(d.log({ dest: dest.id }).items.map((x) => x.dest), ['Books']);
  assert.deepEqual(d.log().counts, { [dest.id]: { n: 1, failed: 0 }, [hr.id]: { n: 1, failed: 1 } });
});

test('reference lists: saved with the destination, never shown back in full, kept on the next save, given to the AI', async () => {
  let seen;
  const { d, dest, tx } = setup({ fill: (i) => { seen = i; return { send: false, reason: 'Cyprain Azih is not in Employees', payload: { amount: null, party: null } }; } });
  const csv = '﻿employee_code,full_name\r\nE001,Kevin Paul\r\nE002,Shahid Khan\r\n\r\n';
  const saved = d.save({ ...dest, refs: [{ name: 'Employees', text: csv }] });
  assert.deepEqual([saved.refs[0].name, saved.refs[0].rows, saved.refs[0].columns, saved.refs[0].text], ['Employees', 2, ['employee_code', 'full_name'], undefined]);
  // the page sends a kept list back by id only (renamed here): the text stays
  const again = d.save({ ...dest, refs: [{ id: saved.refs[0].id, name: 'Staff' }] });
  assert.equal(again.refs[0].name, 'Staff');
  d.queue(JID, [tx]); await d.tick();
  assert.deepEqual(seen.refs, [{ name: 'Staff', text: 'employee_code,full_name\nE001,Kevin Paul\nE002,Shahid Khan' }]);
  // not on the list: "Not for this app", nothing sent
  const [x] = d.log().items;
  assert.deepEqual([x.status, x.reason], ['skipped', 'Cyprain Azih is not in Employees']);
  // removed when the page leaves it out
  assert.deepEqual(d.save({ ...dest, refs: [] }).refs, []);
  // a kept list that no longer exists, an empty file, a binary file, too many rows: refused
  assert.throws(() => d.save({ ...dest, refs: [{ id: 'gone', name: 'X' }] }), /was not uploaded/);
  assert.throws(() => csvList('\n \n'), /is empty/);
  assert.throws(() => csvList('a,b\n\u0001\u0002'), /not a CSV/);
  assert.throws(() => csvList('name\n' + 'x\n'.repeat(2001)), /2001 rows/);
});

test('the AI gets the lists in its instructions only when there are some', () => {
  const p = fillPrompt({ name: 'HR', instructions: 'Only people in Employees.', refs: [{ name: 'Employees', text: 'code,name\nE1,Kevin Paul' }] });
  assert.match(p, /<list name="Employees">\ncode,name\nE1,Kevin Paul\n<\/list>/);
  assert.match(p, /set send to false/);
  assert.doesNotMatch(fillPrompt({ name: 'HR', instructions: '' }), /<list/);
});
