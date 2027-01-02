import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRecords, question, COMMON, commonPrompt, commonContent } from '../common.js';
import { claude, createReplies, sys } from '../replies.js';
import { csvList } from '../lib.js';

const J = '120@g.us', MIN = 60000, T0 = 1_800_000_000_000;
const store = () => { const data = fs.mkdtempSync(path.join(os.tmpdir(), 'common-')); return { data, r: createRecords({ data }) }; };
const msg = (id, more = {}) => ({ id, time: '2026-12-27 10:00', name: 'Driver', body: 'Fuel 50', media: '', ...more });
const item = (more = {}) => ({ id: '', summary: 'Fuel AED 50', details: [{ name: 'km', value: '1200' }], missing: 'receipt', duplicate_of: '', messages: ['m1'], ...more });

test('record saves a new item with details as an object and its sources', () => {
  const { data, r } = store();
  const done = r.record(J, [item()], [msg('a', { media: 'media/x.jpg' })], T0);
  const [t] = r.view(J);
  assert.deepEqual(done, { added: 1, updated: 0, missing: 1, changed: [t.id] });
  assert.equal(t.details.km, '1200');
  assert.deepEqual(t.sources, [{ id: 'a', time: '2026-12-27 10:00', name: 'Driver', text: 'Fuel 50', file: 'media/x.jpg' }]);
  assert.deepEqual([t.summary, t.missing, t.state, t.askedAt, t.duplicateOf, t.createdAt, t.updatedAt], ['Fuel AED 50', 'receipt', '', 0, '', T0, T0]);
  assert.equal(createRecords({ data }).view(J)[0].id, t.id); // kept in data/records.json
  assert.ok(JSON.parse(fs.readFileSync(path.join(data, 'records.json'), 'utf8'))[J]);
});
test('text is trimmed and capped, and details without a name are dropped', () => {
  const { r } = store(), long = 'x'.repeat(400);
  r.record(J, [item({ summary: ` ${long} `, missing: long, details: [{ name: ' km ', value: ` ${long} ` }, { name: '  ', value: 'lost' }] })], [msg('a')], T0);
  const [t] = r.view(J);
  assert.deepEqual([t.summary.length, t.missing.length], [300, 300]);
  assert.deepEqual(t.details, { km: 'x'.repeat(300) });
});
test('a known id updates the record, keeps what it had seen and at most 20 sources', () => {
  const { r } = store();
  r.record(J, [item()], [msg('a')], T0);
  const { id } = r.view(J)[0];
  const done = r.record(J, [item({ id, missing: '', messages: ['m1', 'm9', 'zz'] })], [msg('b')], T0 + MIN);
  assert.deepEqual(done, { added: 0, updated: 1, missing: 0, changed: [id] });
  assert.equal(r.view(J).length, 1);
  assert.deepEqual(r.view(J)[0].sources.map((s) => s.id), ['a', 'b']);
  assert.deepEqual([r.view(J)[0].createdAt, r.view(J)[0].updatedAt], [T0, T0 + MIN]);
  for (let i = 0; i < 25; i++) r.record(J, [item({ id })], [msg(`n${i}`)], T0 + MIN);
  assert.equal(r.view(J)[0].sources.length, 20);
  assert.equal(r.view(J)[0].sources.at(-1).id, 'n24');
});
test('an unknown id from the AI is saved as new, not a crash', () => {
  const { r } = store();
  const done = r.record(J, [item({ id: 'nope', duplicate_of: 'gone' })], [msg('a')], T0);
  assert.equal(done.added, 1);
  assert.notEqual(r.view(J)[0].id, 'nope');
  assert.equal(r.view(J)[0].duplicateOf, '');
  assert.deepEqual(r.record(J, null, [], T0), { added: 0, updated: 0, missing: 0, changed: [] });
});
test('a repeat of a known record is marked as one', () => {
  const { r } = store();
  r.record(J, [item()], [msg('a')], T0);
  const { id } = r.view(J)[0];
  r.record(J, [item({ duplicate_of: id })], [msg('b')], T0);
  assert.equal(r.view(J)[0].duplicateOf, id); // newest first
  assert.equal(r.view(J)[1].id, id);
});
test('a removed record stays away when the AI returns it again', () => {
  const { r } = store();
  r.record(J, [item()], [msg('a')], T0);
  const { id } = r.view(J)[0];
  assert.equal(r.mark(J, id, 'remove'), true);
  for (const again of [item({ id }), item()]) assert.deepEqual(r.record(J, [again], [msg('a')], T0), { added: 0, updated: 0, missing: 0, changed: [] });
  assert.deepEqual(r.view(J), []);
  assert.deepEqual(r.byIds(J, [id]), []);
  assert.deepEqual(r.known(J, T0), [{ id, removed: true, summary: 'Fuel AED 50' }]);
});
test('the manager can mark a record ok, remove it or put it back', () => {
  const { r } = store();
  r.record(J, [item()], [msg('a')], T0);
  const { id } = r.view(J)[0];
  for (const [action, state] of [['ok', 'ok'], ['undo', '']]) { assert.equal(r.mark(J, id, action), true); assert.equal(r.view(J)[0].state, state); }
  assert.equal(r.mark(J, id, 'nonsense'), false);
  assert.equal(r.mark(J, 'nope', 'ok'), false);
  assert.equal(r.byIds(J, [id])[0].summary, 'Fuel AED 50');
});
test('known shows the last 14 days, 120 at most', () => {
  const { r } = store(), DAY = 864e5;
  r.record(J, [item()], [msg('a')], T0);
  const { id } = r.view(J)[0];
  assert.deepEqual(r.known(J, T0), [{ id, summary: 'Fuel AED 50', details: { km: '1200' }, missing: 'receipt', asked: false }]);
  r.markAsked(J, [id], T0);
  assert.equal(r.known(J, T0)[0].asked, true);
  assert.deepEqual(r.known(J, T0 + 14 * DAY), []);
  r.record(J, Array.from({ length: 130 }, (_, i) => item({ summary: `n${i}` })), [msg('b')], T0);
  assert.equal(r.known(J, T0).length, 120);
  assert.equal(r.known(J, T0).at(-1).summary, 'n129');
});
test('only 1000 records are kept per group', () => {
  const { r } = store();
  r.record(J, Array.from({ length: 1005 }, (_, i) => item({ summary: `n${i}` })), [msg('a')], T0);
  assert.equal(r.view(J).length, 1000);
  assert.equal(r.view(J).at(-1).summary, 'n5');
});
test('due: only missing, not asked, 10 min to 24 h quiet, 5 at most', () => {
  const { r } = store(), add = (summary, at, more) => { r.record(J, [item({ summary, ...more })], [msg(summary)], at); return r.view(J)[0].id; };
  const now = T0 + 48 * 3600000;
  add('old', now - 24 * 3600000);
  add('fresh', now - 9 * MIN);
  add('complete', now - 20 * MIN, { missing: '' });
  r.mark(J, add('ok', now - 20 * MIN), 'ok');
  r.mark(J, add('removed', now - 20 * MIN), 'remove');
  const asked = add('asked', now - 20 * MIN);
  r.markAsked(J, [asked], now - 15 * MIN);
  for (let i = 1; i <= 6; i++) add(`due${i}`, now - 10 * MIN);
  assert.deepEqual(r.due(J, now).map((t) => t.summary), ['due1', 'due2', 'due3', 'due4', 'due5']);
});
test('markAsked remembers the record and when the group was asked', () => {
  const { data, r } = store();
  r.record(J, [item()], [msg('a')], T0);
  const { id } = r.view(J)[0];
  assert.equal(r.lastAsked(J), 0);
  r.markAsked(J, [id], T0 + 11 * MIN);
  assert.equal(r.lastAsked(J), T0 + 11 * MIN);
  assert.equal(r.view(J)[0].askedAt, T0 + 11 * MIN);
  assert.deepEqual(r.due(J, T0 + 30 * MIN), []);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, 'records-asked.json'), 'utf8')), { [J]: T0 + 11 * MIN });
});
test('switching asking on skips what is already on the list', () => {
  const { r } = store();
  r.startAsking(J, T0);
  r.record(J, [item()], [msg('a')], T0);
  r.startAsking(J, T0 + MIN);
  assert.equal(r.view(J)[0].askedAt, T0 + MIN);
  assert.deepEqual(r.due(J, T0 + 20 * MIN), []);
});
test('a damaged file is never written over', () => {
  const { data, r } = store(), file = path.join(data, 'records.json');
  fs.writeFileSync(file, '{broken');
  assert.throws(() => r.record(J, [item()], [msg('a')], T0));
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
});
test('question names the summary and what is missing', () => {
  assert.equal(question([{ summary: 'Fuel AED 50', missing: 'receipt' }]), 'Check: Fuel AED 50\nPlease send: receipt.');
});
test('several records are asked about in one numbered message, one line each', () => {
  assert.equal(question([{ summary: 'Fuel AED 50', missing: 'receipt.' }, { summary: 'Trip to\nAjman', missing: 'km photo' }]),
    'Check. Please send the missing details:\n1. Fuel AED 50: receipt\n2. Trip to Ajman: km photo');
});
test('phone mentions from the chat are never written into a question', () => {
  assert.equal(question([{ summary: 'Fuel by @971501234567 today', missing: 'receipt from @971509999999.' }]), 'Check: Fuel by today\nPlease send: receipt from.');
});
test('an empty summary keeps the old one, and a new item without one is not saved', () => {
  const { r } = store();
  assert.deepEqual(r.record(J, [item({ summary: '  ' })], [msg('a')], T0), { added: 0, updated: 0, missing: 0, changed: [] });
  assert.deepEqual(r.view(J), []);
  r.record(J, [item()], [msg('a')], T0);
  const { id } = r.view(J)[0];
  assert.equal(r.record(J, [item({ id, summary: '', missing: '' })], [msg('b')], T0 + MIN).updated, 1);
  assert.deepEqual([r.view(J)[0].summary, r.view(J)[0].missing], ['Fuel AED 50', '']);
});

// ---- the AI call ----
const about = { agent: { name: 'Dev', persona: 'PERSONA' }, rules: 'Keep every fuel fill-up.', group: 'Drivers', destinations: ['Fleet app', 'Ledger'] };
const chat = (id, body, more = {}) => ({ id, time: 't', name: 'Ravi', type: 'chat', body, ...more });

test('the prompt carries the persona, the fenced rules, the group and the destinations', () => {
  const p = commonPrompt(about);
  assert.match(p, /<agent_name>Dev<\/agent_name>/);
  assert.match(p, /<persona>\nPERSONA\n<\/persona>/);
  assert.match(p, /<group_rules>\nKeep every fuel fill-up\.\n<\/group_rules>/);
  assert.match(p, /<group_name>Drivers<\/group_name>/);
  assert.match(p, /<destinations>\nFleet app\nLedger\n<\/destinations>/);
  assert.match(p, /they win/);
  assert.match(p, /summary[^\n]*never empty/);
});
test('the prompt says None where there are no rules, persona or destinations', () => {
  const p = commonPrompt({ agent: { name: 'Dev', persona: '' }, rules: '', group: 'G', destinations: [] });
  assert.match(p, /<group_rules>\nNone\.\n<\/group_rules>/);
  assert.match(p, /<destinations>\nNone\.\n<\/destinations>/);
  assert.match(p, /<persona>\nNone given: learn your role from the group rules\.\n<\/persona>/);
});
test('the content labels new messages and lists the known records with asked', () => {
  const known = [{ id: 'k1', summary: 'Fuel AED 50', details: {}, missing: 'receipt', asked: true }, { id: 'k2', removed: true, summary: 'Old' }];
  const context = [chat('x_Q1', 'who filled up?', { fromMe: true, ai: true }), chat('x_Q2', 'checking', { fromMe: true, name: 'Boss' })];
  const fresh = [chat('x_A', 'me', { quoted: 'Q1' }), chat('x_B', '', { type: 'image', media: 'media/b.jpg' }), chat('x_C', '', { type: 'document', media: 'media/c.zip' })];
  const out = commonContent({ known, context, fresh, files: [{ id: 'x_B', block: { type: 'image', source: 'S' } }] });
  assert.equal(out[0].text.split('\n\n')[0], `<known_records>\n${known.map((k) => JSON.stringify(k)).join('\n')}\n</known_records>`);
  assert.match(out[0].text, /You \(AI\): who filled up\?/);
  assert.match(out[0].text, /Boss \(a person, on our own number\): checking/);
  assert.deepEqual(out.slice(1, 3), [{ type: 'text', text: 'File of m2:' }, { type: 'image', source: 'S' }]);
  assert.match(out.at(-1).text, /m1 \[t\] Ravi: me \(answers: "who filled up\?"\)\nm2 \[t\] Ravi: \(image\) \nm3 /);
  assert.match(out.at(-1).text, /The files of m3 could not be opened/);
  assert.match(commonContent({ known: [], context: [], fresh: [chat('a', 'hi')], files: [] })[0].text, /<known_records>\nNone\./);
});
test('the answer has a reply decision and a list of records', () => {
  const { schema } = COMMON, rec = schema.properties.records.items;
  assert.deepEqual(schema.required, ['reply', 'message', 'reason', 'records']);
  assert.deepEqual(rec.required, ['id', 'summary', 'details', 'missing', 'duplicate_of', 'messages']);
  assert.deepEqual(rec.properties.details.items.required, ['name', 'value']);
  for (const o of [schema, rec, rec.properties.details.items]) assert.equal(o.additionalProperties, false);
});
test('claude().common sends the rules, chat and schema and returns the parsed answer', async () => {
  let seen, beta, stop = 'end_turn';
  const answer = { reply: false, message: '', reason: 'r', records: [item()] };
  const srv = http.createServer(async (q, s) => { let b = ''; for await (const c of q) b += c; seen = JSON.parse(b); beta = q.headers['anthropic-beta'];
    s.setHeader('content-type', 'application/json');
    s.end(JSON.stringify({ id: 'x', type: 'message', role: 'assistant', model: seen.model, stop_reason: stop, usage: {}, content: [{ type: 'text', text: JSON.stringify(answer) }] })); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${srv.address().port}`;
  try {
    const c = claude({ key: 'test', model: 'claude-opus-5-6' }), input = { ...about, known: [], context: [], fresh: [chat('a', 'BODY')], files: [] };
    assert.deepEqual(await c.common(input), answer);
    assert.equal(seen.system, commonPrompt(about));
    assert.deepEqual(seen.messages, [{ role: 'user', content: commonContent(input) }]);
    assert.deepEqual([seen.max_tokens, seen.output_config.effort, seen.fallbacks], [16000, 'medium', 'default']);
    assert.deepEqual(seen.output_config.format, COMMON);
    assert.match(beta, /server-side-fallback/);
    stop = 'max_tokens'; await assert.rejects(c.common(input), /no usable answer/);
  } finally { srv.close(); delete process.env.ANTHROPIC_BASE_URL; }
});

test('the prompt explains what asked means in the known records', () => {
  assert.match(commonPrompt(about), /asked: true means the group was already asked for what is missing/);
});
test('messages with the old "AI Reply" label are ours', () => {
  const out = commonContent({ known: [], context: [chat('a', 'On it\n\nAI Reply', { fromMe: true, name: 'Our' })], fresh: [chat('b', 'hi')], files: [] });
  assert.match(out[0].text, /You \(AI\): On it/);
});
test('short @numbers are not phone mentions and stay in a question', () => {
  assert.equal(question([{ summary: 'Unit @1203', missing: 'photo from @123456789012' }]), 'Check: Unit @1203\nPlease send: photo from.');
});

// ---------------- the common way inside the replies engine ----------------
const say = (more = {}) => ({ id: 'm' + Math.random(), when: Date.now(), fromMe: false, type: 'chat', body: 'Filled diesel for 50 today', mediaFile: '', ...more });
const AFTER_QUIET = () => Date.now() + 9000, AFTER_LONG = () => Date.now() + 46000;
function engine({ group = {}, answer = {}, related = true, pace = () => 0, during, common, active, send } = {}) {
  const sent = [], calls = { related: 0, reply: 0, common: [] }, data = fs.mkdtempSync(path.join(os.tmpdir(), 'common-'));
  const out = { reply: true, message: 'Noted', reason: 'why', records: [item()], ...answer };
  const r = createReplies({
    data, pace, active,
    send: send || (async (jid, text) => { sent.push(text); }),
    context: (jid, ids) => ({ group: 'Drivers', context: [], fresh: ids.map((id) => ({ id, time: 't', name: 'A', type: 'chat', body: 'q', media: '' })), images: [] }),
    ai: () => ({ related: async () => { calls.related++; return related; }, reply: async () => { calls.reply++; return { reply: true, message: 'Old way', reason: '' }; },
      common: async (input) => { calls.common.push(input); during?.(r); return common ? common(input, calls.common.length) : out; } }),
  });
  const agent = r.saveAgent({ name: 'Dev', persona: 'P' });
  r.saveGroup(J, { agentId: agent.id, rules: 'Keep every fill-up', on: true, own: false, common: true, ...group });
  return { r, sent, calls, data };
}
const trip = (r, id) => r.journeys().list.find((j) => j.id === id);
const link = (r, more = {}) => r.destinations.save({ name: 'Fleet', on: true, url: 'http://app.test/x', sample: '{"a":1}', groups: [J], ...more });

test('common off: the group works exactly as before', async () => {
  const { r, sent, calls } = engine({ group: { common: false } });
  assert.equal(r.settings(J).common, false);
  r.onMessage(J, say()); await r.tick(AFTER_QUIET());
  assert.deepEqual([calls.common.length, calls.related, calls.reply], [0, 1, 1]);
  assert.deepEqual(sent, ['Old way']);
});
test('common on: one call, a record saved and a reply sent', async () => {
  const { r, sent, calls } = engine(); const m = say();
  r.onMessage(J, m); await r.tick(AFTER_QUIET()); await r.tick(AFTER_LONG());
  assert.deepEqual([calls.common.length, calls.related, calls.reply], [1, 1, 0]);
  const input = calls.common[0];
  assert.deepEqual([input.agent.name, input.rules, input.group, input.destinations, input.known, input.fresh.length, input.files], ['Dev', 'Keep every fill-up', 'Drivers', [], [], 1, []]);
  assert.deepEqual(sent, ['Noted']);
  assert.equal(r.records(J)[0].summary, 'Fuel AED 50');
  const j = trip(r, m.id);
  assert.deepEqual([j.outcome, j.reply, j.steps.relevant.note, j.steps.reply.s], ['replied', 'Noted', 'Records: 1 saved', 'done']);
});
test('common on, nothing linked or asked: unrelated messages stop at the cheap check', async () => {
  const { r, sent, calls } = engine({ related: false }); const m = say();
  r.onMessage(J, m); await r.tick(AFTER_QUIET());
  assert.deepEqual([calls.related, calls.common.length, sent.length], [1, 0, 0]);
  assert.equal(trip(r, m.id).outcome, 'unrelated');
});
test('common with a destination linked: the long wait, no head start, no pre-check, records queued for it', async () => {
  const { r, calls } = engine({ group: { headStart: 180 }, answer: { reply: false, message: '', records: [item({ missing: '' })] } });
  link(r); link(r, { name: 'Off', on: false }); link(r, { name: 'Other group', groups: ['9@g.us'] });
  assert.deepEqual(r.destinations.linked(J), ['Fleet']);
  const m = say(); r.onMessage(J, m);
  await r.tick(AFTER_QUIET()); assert.equal(calls.common.length, 0);
  await r.tick(AFTER_LONG());
  assert.deepEqual([calls.related, calls.common.length, calls.common[0].destinations], [0, 1, ['Fleet']]);
  assert.equal(r.destinations.log().items.length, 1);
  assert.deepEqual([r.destinations.log().items[0].status, r.destinations.log().items[0].summary], ['queued', 'Fuel AED 50']);
  assert.equal(trip(r, m.id).outcome, 'recorded');
});
test('common waits: 100 messages are kept when records are wanted, in batches of 12 with one reply at most; else 20', async () => {
  const a = engine({ group: { commonAsk: true } });
  for (let i = 0; i < 30; i++) a.r.onMessage(J, say({ id: 'n' + i }));
  await a.r.tick(AFTER_LONG());
  assert.deepEqual(a.calls.common.map((c) => c.fresh.length), [12, 12, 6]);
  assert.equal(a.calls.common[1].context.length, 12);
  assert.equal(a.sent.length, 1);
  assert.equal(trip(a.r, 'n0').outcome, 'recorded');
  assert.equal(trip(a.r, 'n29').outcome, 'replied');
  const b = engine();
  for (let i = 0; i < 30; i++) b.r.onMessage(J, say({ id: 'n' + i }));
  await b.r.tick(AFTER_QUIET());
  assert.equal(b.calls.common.flatMap((c) => c.fresh).length, 20);
});
test('phone mentions are stripped from the reply before it is sent', async () => {
  const { r, sent } = engine({ answer: { message: 'Thanks @971501234567 for unit @12' } });
  r.onMessage(J, say()); await r.tick(AFTER_QUIET());
  assert.deepEqual(sent, ['Thanks for unit @12']);
});
test('common ask: one question after 10 quiet minutes, never twice, counted in the hourly cap', async () => {
  const { r, sent } = engine({ group: { commonAsk: true }, common: (input, n) => ({ reply: n > 1, message: `R${n}`, reason: '', records: n === 1 ? [item()] : [] }) });
  r.onMessage(J, say()); await r.tick(AFTER_LONG());
  assert.equal(sent.length, 0);
  await r.tick(Date.now() + 11 * MIN);
  assert.deepEqual(sent, ['Check: Fuel AED 50\nPlease send: receipt.']);
  assert.ok(r.records(J)[0].askedAt);
  await r.tick(Date.now() + 45 * MIN); assert.equal(sent.length, 1);
  for (let i = 0; i < 6; i++) { r.onMessage(J, say()); await r.tick(AFTER_LONG()); }
  assert.equal(sent.length, 5); // the question and 4 replies
});
test('common ask: held back while the cap is reached, asked later', async () => {
  const { r, sent } = engine({ group: { commonAsk: true } });
  for (let i = 0; i < 5; i++) { r.onMessage(J, say()); await r.tick(AFTER_LONG()); }
  assert.equal(sent.length, 5);
  await r.tick(Date.now() + 11 * MIN);
  assert.equal(sent.length, 5);
  assert.ok(r.records(J).every((t) => !t.askedAt));
  const now = Date.now; Date.now = () => now() + 61 * MIN;
  try { await r.tick(Date.now()); } finally { Date.now = now; }
  assert.match(sent[5], /^Check\. Please send the missing details:/);
});
test('common ask: marked before sending, and not within 30 minutes of the last one', async () => {
  const { r, sent, data } = engine({ group: { commonAsk: true }, answer: { reply: false, message: '' }, pace: () => 3 * 864e5 });
  r.onMessage(J, say()); await r.tick(AFTER_LONG()); await r.tick(Date.now() + 11 * MIN);
  assert.ok(r.records(J)[0].askedAt, 'marked while the question is still waiting');
  assert.equal(sent.length, 0);
  r.onMessage(J, say()); await r.tick(AFTER_LONG()); await r.tick(Date.now() + 20 * MIN);
  assert.equal(createRecords({ data }).view(J).filter((t) => t.askedAt).length, 1);
});
test('switching common asking on starts with what comes next', async () => {
  const { r, sent } = engine({ answer: { reply: false, message: '' } });
  r.onMessage(J, say()); await r.tick(AFTER_QUIET());
  r.saveGroup(J, { commonAsk: true });
  assert.ok(r.records(J)[0].askedAt);
  await r.tick(Date.now() + 11 * MIN);
  assert.equal(sent.length, 0);
  r.saveGroup(J, { commonAsk: 'yes' }); assert.equal(r.settings(J).commonAsk, false);
});
test('cap reached: records still saved, no message', async () => {
  const { r, sent, calls } = engine();
  for (let i = 0; i < 5; i++) { r.onMessage(J, say()); await r.tick(AFTER_QUIET()); }
  const m = say(); r.onMessage(J, m); await r.tick(AFTER_QUIET());
  assert.deepEqual([calls.common.length, sent.length, r.records(J).length], [6, 5, 6]);
  const j = trip(r, m.id);
  assert.deepEqual([j.outcome, j.steps.reply.s, j.steps.reply.note], ['recorded', 'skip', 'Held back: 5 replies in the last hour']);
});
test('own off: a linked-phone message stops the AI; own on: it is read for records', async () => {
  const a = engine(); const m = say(), p = say({ fromMe: true, body: 'I will check' });
  a.r.onMessage(J, m); a.r.onMessage(J, p); await a.r.tick(AFTER_QUIET());
  assert.equal(a.calls.common.length, 0);
  assert.deepEqual([trip(a.r, m.id).outcome, trip(a.r, p.id).outcome], ['stood-down', 'person']);
  const b = engine({ group: { own: true, books: false } }); const q = say({ fromMe: true });
  b.r.onMessage(J, q); await b.r.tick(AFTER_QUIET());
  assert.deepEqual([b.calls.common.length, b.r.records(J).length, b.sent.length], [1, 1, 1]);
  b.r.onMessage(J, say({ fromMe: true, body: 'Noted' + ' by the app' })); await b.r.tick(AFTER_QUIET());
  b.r.onMessage(J, say({ fromMe: true, body: b.sent[0] })); await b.r.tick(AFTER_QUIET()); // our own reply coming back
  assert.equal(b.calls.common.length, 2);
  const c = engine({ group: { books: true } }); // books is ignored for a common group
  c.r.onMessage(J, say({ fromMe: true })); await c.r.tick(AFTER_QUIET());
  assert.equal(c.calls.common.length, 0);
});
test('a file Claude refuses: the messages are read without it', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'common-')), seen = [];
  const r = createReplies({ data, pace: () => 0, send: async () => {}, files: () => [{ id: 'x', block: {} }],
    context: (jid, ids) => ({ group: 'G', context: [], fresh: ids.map((id) => ({ id, time: 't', name: 'A', type: 'chat', body: 'q' })), images: [] }),
    ai: () => ({ related: async () => true, common: async (i) => { seen.push(i.files.length); if (i.files.length) throw Object.assign(new Error('bad file'), { status: 400 }); return { reply: false, message: '', reason: '', records: [] }; } }) });
  const agent = r.saveAgent({ name: 'Dev' }); r.saveGroup(J, { agentId: agent.id, on: true, common: true });
  const m = say(); r.onMessage(J, m); await r.tick(AFTER_QUIET());
  assert.deepEqual(seen, [1, 0]);
  assert.deepEqual([trip(r, m.id).outcome, trip(r, m.id).steps.relevant.note], ['noreply', 'Nothing to keep']);
});
test('common: nothing is sent when AI is turned off while it reads; the record page actions work', async () => {
  const { r, sent } = engine({ during: (x) => x.saveGroup(J, { on: false }) });
  r.onMessage(J, say()); await r.tick(AFTER_QUIET());
  assert.equal(sent.length, 0);
  assert.equal(r.markRecord(J, r.records(J)[0].id, 'remove'), true);
  assert.deepEqual(r.records(J), []);
});

test('a later batch fails while a reply waits: that reply keeps its journeys and still goes out', async () => {
  const { r, sent } = engine({ group: { commonAsk: true, headStart: 180 }, pace: () => 90000,
    common: (input, n) => { if (n > 1) throw new Error('boom'); return { reply: true, message: 'Noted', reason: '', records: [] }; } });
  for (let i = 0; i < 20; i++) r.onMessage(J, say({ id: 'n' + i }));
  await r.tick(AFTER_LONG());
  assert.equal(trip(r, 'n19').outcome, 'error');
  assert.equal(trip(r, 'n0').outcome, 'pending-send');
  assert.match(trip(r, 'n0').steps.reply.note, /^Replying in about/);
  assert.equal(trip(r, 'n0').steps.wait.note, 'The chat went quiet'); // long wait: no head start was given
  await r.tick(Date.now() + 100000);
  assert.deepEqual(sent, ['Noted']);
  assert.equal(trip(r, 'n0').outcome, 'replied');
});
test('common ask: no question right behind a reply that is still waiting', async () => {
  const { r, sent } = engine({ group: { commonAsk: true }, pace: () => 3 * 864e5 });
  r.onMessage(J, say()); await r.tick(AFTER_LONG()); await r.tick(Date.now() + 11 * MIN);
  assert.equal(sent.length, 0);
  assert.equal(r.records(J)[0].askedAt, 0);
});

// a question that waits its paced time: asked for now, due later
async function waitingQuestion(o = {}) {
  let delay = 0;
  const e = engine({ group: { commonAsk: true }, answer: { reply: false, message: '' }, pace: () => delay, ...o });
  e.r.onMessage(J, say()); await e.r.tick(AFTER_LONG());
  delay = 864e5; await e.r.tick(Date.now() + 11 * MIN);
  assert.equal(e.sent.length, 0);
  return e;
}
test('a waiting question is dropped when new messages came in, and is not asked again', async () => {
  const { r, sent } = await waitingQuestion();
  r.onMessage(J, say()); await r.flush(Date.now() + 2 * 864e5);
  assert.equal(sent.length, 0);
  assert.equal(r.status(J).text, 'Question not sent: new messages came in.');
  assert.ok(r.records(J)[0].askedAt);
});
test('a dropped question says it was not sent, and why', async () => {
  let up = true;
  const a = await waitingQuestion({ active: () => up }); up = false; await a.r.flush(Date.now() + 2 * 864e5);
  assert.equal(a.r.status(J).text, 'The question was not sent: WhatsApp was not connected.');
  const b = await waitingQuestion(); b.r.saveGroup(J, { on: false }); await b.r.flush(Date.now() + 2 * 864e5);
  assert.equal(b.r.status(J).text, 'The question was not sent: AI was turned off.');
  assert.deepEqual([a.sent.length, b.sent.length], [0, 0]);
});
test('a send that fails after the last check may have gone out: still known as ours', async () => {
  let up = true;
  const { r, data } = await waitingQuestion({ active: () => up, send: async (jid, text, o) => { assert.equal(o.stillOk(), true); up = false; throw new Error('socket closed'); } });
  await r.flush(Date.now() + 2 * 864e5);
  assert.equal(r.status(J).text, 'The question about missing details may not have been sent. Check the group.');
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(data, 'sent.json'), 'utf8'))).length, 1);
});
test('a later batch with a newer reply: the earlier one keeps its reason', async () => {
  const { r } = engine({ group: { commonAsk: true }, common: (input, n) => ({ reply: true, message: 'R' + n, reason: 'why' + n, records: [] }) });
  for (let i = 0; i < 20; i++) r.onMessage(J, say({ id: 'n' + i }));
  await r.tick(AFTER_LONG());
  assert.deepEqual([trip(r, 'n0').reason, trip(r, 'n19').reason], ['why1', 'why2']);
});

test('reference lists on the agent: saved, never shown back in full, kept on the next save, read with every call', async () => {
  const { r, calls } = engine();
  const a = r.agents()[0], csv = '﻿Employee Code,Full Name\r\nE001,Kevin Paul\r\nE002,Cyprian Azih\r\n\r\n';
  const saved = r.saveAgent({ id: a.id, name: 'Dev', persona: 'P', lists: [{ name: 'Employees', text: csv }] });
  assert.deepEqual([saved.lists[0].name, saved.lists[0].rows, saved.lists[0].columns, saved.lists[0].text], ['Employees', 2, ['Employee Code', 'Full Name'], undefined]);
  assert.equal(r.agentsView(() => 'Drivers')[0].lists[0].text, undefined);
  // the page sends a kept list back by id only (renamed here); a save without lists leaves them as they are
  r.saveAgent({ id: a.id, name: 'Dev', persona: 'P', lists: [{ id: saved.lists[0].id, name: 'Staff' }] });
  r.saveAgent({ id: a.id, name: 'Dev', persona: 'P2' });
  r.onMessage(J, say()); await r.tick(AFTER_QUIET());
  assert.deepEqual(calls.common[0].agent.lists.map((l) => [l.name, l.text]), [['Staff', 'Employee Code,Full Name\nE001,Kevin Paul\nE002,Cyprian Azih']]);
  // removed when the page sends none; a kept list that no longer exists is refused
  assert.deepEqual(r.saveAgent({ id: a.id, name: 'Dev', persona: 'P2', lists: [] }).lists, []);
  assert.throws(() => r.saveAgent({ id: a.id, name: 'Dev', lists: [{ id: 'gone', name: 'X' }] }), /was not uploaded/);
});

test('the lists go into the instructions, cached, only when the agent has some', () => {
  assert.equal(sys({ lists: [] }, 'Rules'), 'Rules');
  assert.equal(sys(undefined, 'Rules'), 'Rules');
  const [block] = sys({ lists: [{ name: 'Employees', text: 'code,name\nE1,Kevin Paul' }] }, 'Rules');
  assert.deepEqual(block.cache_control, { type: 'ephemeral' });
  assert.match(block.text, /^Rules\n\nThe manager's reference lists/);
  assert.match(block.text, /<list name="Employees">\ncode,name\nE1,Kevin Paul\n<\/list>$/);
});

test('a CSV list is checked: empty, not text, too many rows', () => {
  assert.throws(() => csvList('\n \n', 'X'), /is empty/);
  assert.throws(() => csvList('a,b\n\u0001\u0002', 'X'), /not a CSV/);
  assert.throws(() => csvList('name\n' + 'x\n'.repeat(2001), 'X'), /2001 rows/);
  assert.deepEqual(csvList('"Code";"Name"\nE1;Ali').columns, ['Code', 'Name']);
});

test('a record goes to other apps only once the agent has it complete, or a person marks it complete', async () => {
  const unclear = item({ summary: 'Shahid 8am-8pm', missing: 'full name (2 Shahids)' });
  const { r } = engine({ answer: { reply: false, message: '' }, common: (input, n) => ({ reply: false, message: '', reason: '',
    records: n === 1 ? [unclear] : [item({ id: input.known[0].id, summary: 'Shahid Khan 8am-8pm', missing: '' })] }) });
  link(r);
  r.onMessage(J, say({ body: 'Shahid 8am-8pm' })); await r.tick(AFTER_LONG());
  assert.equal(r.records(J)[0].missing, 'full name (2 Shahids)');
  assert.equal(r.destinations.log().items.length, 0); // held back: nothing for Send to apps yet
  r.onMessage(J, say({ body: 'Shahid Khan' })); await r.tick(AFTER_LONG() + 60000);
  assert.deepEqual(r.destinations.log().items.map((x) => [x.status, x.summary]), [['queued', 'Shahid Khan 8am-8pm']]);

  // "Complete as it is" on the Records tab sends one that is still missing something
  const b = engine({ answer: { reply: false, message: '', records: [unclear] } });
  link(b.r);
  b.r.onMessage(J, say()); await b.r.tick(AFTER_LONG());
  assert.equal(b.r.destinations.log().items.length, 0);
  assert.equal(b.r.markRecord(J, b.r.records(J)[0].id, 'ok'), true);
  assert.equal(b.r.destinations.log().items.length, 1);
});

test('common: a new message while the reply waits: not sent, records kept, the old messages are not read twice', async () => {
  const { r, sent, calls } = engine({ pace: () => 90000 }); const m = say();
  r.onMessage(J, m); await r.tick(AFTER_QUIET());
  assert.equal(calls.common.length, 1);
  const next = say({ body: 'and 30 more' }); r.onMessage(J, next);
  await r.flush(Date.now() + 100000);
  assert.equal(sent.length, 0);
  const j = trip(r, m.id);
  assert.deepEqual([j.outcome, j.steps.reply.note], ['recorded', 'Not sent: new messages came in, read with them next']);
  await r.tick(AFTER_QUIET()); await r.tick(AFTER_LONG());
  assert.deepEqual(calls.common[1].fresh.map((x) => x.id), [next.id]);
  await r.tick(Date.now() + 100000);
  assert.deepEqual(sent, ['Noted']);
});
