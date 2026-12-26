import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createReplies } from '../replies.js';
import { missing, question } from '../books.js';

const J = '120363000000000002@g.us', MIN = 60000;
const tx = (o = {}) => ({ id: '', kind: 'expense', status: 'done', amount: 100, currency: 'AED', date: '2026-12-22', party: 'Sample Supplier', purpose: 'Cleaning', company: 'Company A', account: 'Bank 1234', project: 'Site A', invoice_no: '', invoice: 'missing', proof: true, note: '', duplicate_of: '', messages: ['m1'], ...o });
function setup({ found = [tx()], on = true, ask = true, sendFails } = {}) {
  const sent = [], calls = { books: 0, reply: 0, related: 0 }, data = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-')), state = { found };
  const r = createReplies({
    data, pace: () => 0, send: async (jid, text) => { if (sendFails) throw new Error('x'); sent.push(text); },
    files: () => [{ id: 'f', block: {} }],
    context: (jid, ids) => ({ group: 'Accounting', context: [], images: [], fresh: ids.map((id) => ({ id, time: '2026-12-22 11:02:10', name: 'A', type: 'document', body: 'AED 100 SAMPLE SUPPLIER.pdf', media: 'media/a.pdf' })) }),
    ai: () => ({ related: async () => { calls.related++; return true; }, reply: async () => { calls.reply++; return { reply: true, message: 'Hi', reason: '' }; },
      books: async (input) => { calls.books++; calls.input = input; if (state.found instanceof Error) throw state.found; if (state.refuse && input.files.length) throw Object.assign(new Error('bad pdf'), { status: 400 }); return state.found; } }),
  });
  const a = r.saveAgent({ name: 'Accounting', persona: '' });
  r.saveGroup(J, { agentId: a.id, on, books: true, booksAsk: ask });
  let n = 0;
  const post = (o = {}) => { const id = `false_${J}_M${++n}`; r.onMessage(J, { id, when: Date.now(), fromMe: false, type: 'document', body: 'AED 100 SAMPLE SUPPLIER.pdf', mediaFile: 'media/a.pdf', ...o }); return id; };
  return { r, sent, calls, state, post, read: () => r.tick(Date.now() + 50000), later: (min) => r.tick(Date.now() + min * MIN) };
}

test('a payment is saved to the list, with no reply and no question straight away', async () => {
  const { r, sent, calls, post, read } = setup(); post(); await read();
  assert.equal(calls.books, 1); assert.equal(calls.related + calls.reply, 0); assert.equal(sent.length, 0);
  const [t] = r.transactions(J); assert.deepEqual(t.missing, ['tax invoice']); assert.equal(t.sources[0].file, 'media/a.pdf');
  assert.equal(r.journeys().list[0].outcome, 'recorded');
});
test('missing details are asked for once, after 10 quiet minutes, naming the payment', async () => {
  const { sent, post, read, later } = setup(); post(); await read();
  await later(5); assert.equal(sent.length, 0);
  await later(12); assert.deepEqual(sent, ['Accounts check: AED 100.00 to Sample Supplier for Cleaning\nPlease send the tax invoice.']);
  await later(60); await later(600); assert.equal(sent.length, 1);
});
test('an answer that arrives first completes the transaction, and nothing is asked', async () => {
  const { r, sent, state, post, read, later } = setup(); post(); await read();
  const id = r.transactions(J)[0].id; state.found = [tx({ id, invoice: 'received' })]; post(); await read();
  assert.equal(r.transactions(J).length, 1); assert.deepEqual(r.transactions(J)[0].missing, []); assert.equal(r.transactions(J)[0].sources.length, 2);
  await later(30); assert.equal(sent.length, 0);
});
test('the project or building is never asked for', () => {
  for (const purpose of ['Fuel account top-up', 'Diesel for generator', 'Full and final settlement: salary and leave']) assert.deepEqual(missing(tx({ purpose, project: '' })), ['tax invoice']);
  assert.deepEqual(missing(tx({ kind: 'income', purpose: 'Rent', project: '', invoice: 'not_needed' })), []);
});
test('"no tax invoice available" from the group completes it; a promise to send it later does not', () => {
  assert.deepEqual(missing(tx({ purpose: 'ENOC fuel account top-up', invoice: 'none_available' })), []);
  assert.deepEqual(missing(tx({ invoice: 'missing', note: 'Will share once received' })), ['tax invoice']);
});
test('a long purpose is not cut off after "and"', () => {
  assert.equal(question([tx({ party: 'Syed Ali', purpose: 'Full and final settlement: salary and leave' })]), 'Accounts check: AED 100.00 to Syed Ali for Full and final settlement: salary\nPlease send the tax invoice.');
});
test('several payments are asked about in one message', async () => {
  const { sent, post, read, later } = setup({ found: [tx(), tx({ party: 'Other Supplier', amount: 2500, purpose: 'Water', project: '' })] }); post(); await read();
  await later(12); assert.equal(sent.length, 1);
  assert.match(sent[0], /1\. AED 100\.00 to Sample Supplier .*: tax invoice\n2\. AED 2,500\.00 to Other Supplier for Water: tax invoice/);
});
test('asking off: only the list; switching it on does not ask about old ones', async () => {
  const { r, sent, post, read, later } = setup({ ask: false }); post(); await read(); await later(12);
  r.saveGroup(J, { booksAsk: true }); await later(40); assert.equal(sent.length, 0); assert.equal(r.transactions(J).length, 1);
});
test('AI off: nothing is read or asked', async () => {
  const { r, sent, calls, post, read, later } = setup({ on: false }); post(); await read(); assert.equal(calls.books, 0);
  r.saveGroup(J, { on: true }); post(); await read(); r.saveGroup(J, { on: false }); await later(12); assert.equal(sent.length, 0);
});
test('a removed transaction stays away, and "complete as it is" stops the question', async () => {
  const { r, sent, state, post, read, later } = setup(); post(); await read();
  const id = r.transactions(J)[0].id; assert.ok(r.markTransaction(J, id, 'remove')); assert.equal(r.transactions(J).length, 0);
  state.found = [tx({ id })]; post(); await read(); assert.equal(r.transactions(J).length, 0);
  state.found = [tx()]; post(); await read(); r.markTransaction(J, r.transactions(J)[0].id, 'ok');
  assert.deepEqual(r.transactions(J)[0].missing, []); await later(12); assert.equal(sent.length, 0);
  assert.equal(r.markTransaction(J, 'nope', 'ok'), false);
});
test('messages with no transaction add nothing; small talk never reaches the AI', async () => {
  const { r, calls, post, read } = setup({ found: [] }); post(); await read(); assert.equal(r.transactions(J).length, 0); assert.equal(r.journeys().list[0].outcome, 'unrelated');
  post({ type: 'chat', body: 'Okay sir', mediaFile: '' }); await read(); assert.equal(calls.books, 1);
});
test('a failed read is shown as a problem; a failed question is not sent twice', async () => {
  const a = setup({ found: new Error('down') }); a.post(); await a.read(); assert.equal(a.r.journeys().list[0].outcome, 'error');
  const b = setup({ sendFails: true }); b.post(); await b.read(); await b.later(12); await b.later(60); assert.match(b.r.status(J).text, /Check the group/); assert.ok(b.r.transactions(J)[0].askedAt);
});
test('what counts as missing', () => {
  assert.deepEqual(missing(tx({ status: 'requested', account: '', proof: false })), []);
  assert.deepEqual(missing(tx({ kind: 'transfer', company: '', project: '', purpose: '' })), []);
  assert.deepEqual(missing(tx({ kind: 'income', project: '', invoice: 'not_needed' })), []);
  assert.ok(!question([tx({ party: '@971500000000 Ali\nX' })]).includes('@'));
});
test('a file Claude refuses does not lose the messages', async () => {
  const { r, state, post, read } = setup(); state.refuse = true; post(); await read(); assert.equal(r.transactions(J).length, 1);
});
