import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDestinations, schemaOf } from '../destinations.js';

const JID = '123@g.us';
function setup({ answer = () => ({ status: 200, body: { id: 77 } }), fill = () => ({ send: true, reason: 'expense', payload: { amount: 50, party: 'ADNOC' } }) } = {}) {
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
  const d = createDestinations({ data, ai: () => ({ fill: async (i) => fill(i) }), files: (jid, rel) => path.join(media, rel), fetchImpl,
    journey: (ids, s, note) => steps.push([ids, s, note]) });
  const dest = d.save({ name: 'Books', on: true, url: 'http://app.test/api/drafts', auth: { type: 'bearer', secret: 'k3y' }, sample: '{"amount": 1, "party": "x"}',
    files: 'after', filesUrl: 'http://app.test/api/files/{{id}}', groups: [JID] });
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
  const [x] = d.log();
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
  assert.deepEqual(d.log()[0].files, ['media/1_slip.jpg', 'media/2_invoice.pdf']);
});

test('an app that is down is tried again later; a refused record is not', async () => {
  const down = setup({ answer: () => ({ status: 503 }) });
  down.d.queue(JID, [down.tx]); await down.d.tick();
  assert.equal(down.d.log()[0].status, 'retry');
  await down.d.tick(); // not due yet
  assert.equal(down.calls.length, 1);
  await down.d.tick(Date.now() + 2 * 60000);
  assert.equal(down.calls.length, 2);

  const bad = setup({ answer: () => ({ status: 400, body: { error: 'Pick the kind of voucher' } }) });
  bad.d.queue(JID, [bad.tx]); await bad.d.tick(); await bad.d.tick(Date.now() + 3600e3);
  assert.equal(bad.calls.length, 1);
  assert.equal(bad.d.log()[0].status, 'failed');
  assert.match(bad.d.log()[0].response.body, /Pick the kind/);
});

test('the AI can decide a transaction is not for this app', async () => {
  const { d, tx, calls } = setup({ fill: () => ({ send: false, reason: 'income, not an expense', payload: { amount: null, party: null } }) });
  d.queue(JID, [tx]); await d.tick();
  assert.equal(calls.length, 0);
  assert.equal(d.log()[0].status, 'skipped');
});

test('one stopped mid-send is never resent by itself; Send again does it', async () => {
  const { d, tx, calls, data } = setup();
  d.queue(JID, [tx]);
  const f = path.join(data, 'deliveries.json'), dl = JSON.parse(fs.readFileSync(f, 'utf8'));
  Object.values(dl)[0].status = 'sending'; fs.writeFileSync(f, JSON.stringify(dl));
  d.recover(); await d.tick();
  assert.equal(calls.length, 0);
  assert.equal(d.log()[0].status, 'failed');
  d.again(d.log()[0].key); await d.tick();
  assert.equal(d.log()[0].status, 'sent');
});

test('the key is never shown back, and kept when the form leaves it empty', () => {
  const { d, dest } = setup();
  assert.equal(dest.auth.secret, ''); assert.equal(dest.auth.hasSecret, true);
  const again = d.save({ ...dest, auth: { type: 'bearer', secret: '' } });
  assert.equal(again.auth.hasSecret, true);
  assert.throws(() => d.save({ name: 'x', url: 'ftp://a', sample: '{}' }), /http/);
  assert.throws(() => d.save({ name: 'x', url: 'http://a', sample: 'nope' }), /valid JSON/);
});

test('a lookup can keep only some fields of each item', async () => {
  const { slim } = await import('../destinations.js');
  assert.deepEqual(slim({ subtypes: { a: 1 }, accounts: [{ id: 1, name: 'Fuel', balance: 9 }] }, ['id', 'name']), { subtypes: { a: 1 }, accounts: [{ id: 1, name: 'Fuel' }] });
});

test('the AI filling the record also sees the transaction\'s files', async () => {
  let seen = null;
  const { d, tx } = setup({ fill: (i) => { seen = i; return { send: true, reason: '', payload: { amount: 1, party: 'x' } }; } });
  d.queue(JID, [tx]); await d.tick();
  assert.equal(seen.docs.length, 1);
  assert.equal(seen.docs[0].block.type, 'image');
  assert.equal(seen.docs[0].name, 'slip.jpg');
});
