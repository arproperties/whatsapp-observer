import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createReplies, claude, worthChecking, signed } from '../replies.js';

const J = '120363000000000001@g.us';
function setup({ related = true, reply = { reply: true, message: 'Hello', reason: 'asked' }, during, active = () => true, sendFails, typing, limit = 300, learned = 'Answer questions about the site.', remind = { open: true, message: 'Still open: 1. MEP update', reason: 'x' }, chat = [{ time: 't', name: 'A', type: 'chat', body: 'site question' }], pace = () => 0 } = {}) {
  const sent = [], opts = [], calls = { related: 0, reply: 0, learn: 0 }, data = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-'));
  const r = createReplies({
    data, active, pace, dailyLimit: () => limit,
    send: async (jid, text, o) => { if (sendFails) throw new Error('x'); await typing; if (o?.stillOk && !o.stillOk()) throw new Error('dropped'); sent.push([jid, text]); opts.push(o); }, // like server.js: asked again after "typing…"
    context: (jid, ids) => ({ group: 'Dev', context: [], fresh: ids.map((id) => ({ id, time: '', name: 'A', type: 'chat', body: 'q' })), images: [] }),
    history: () => ({ group: 'Dev', messages: chat }),
    ai: () => ({ related: async () => { calls.related++; return related; }, reply: async (input) => { calls.reply++; calls.replyInput = input; during?.(r); return typeof reply === 'function' ? reply(input, calls.reply) : reply; },
      learn: async (input) => { calls.learn++; calls.learnInput = input; return { rules: learned }; },
      remind: async (input) => { calls.remind = (calls.remind || 0) + 1; calls.remindInput = input; if (remind instanceof Error) throw remind; return remind; } }),
  });
  const agent = r.saveAgent({ name: 'Dev', persona: 'Helps developers' });
  r.saveGroup(J, { agentId: agent.id, rules: '', on: true, own: false });
  return { r, sent, opts, calls, agent, data };
}
const msg = (o = {}) => ({ id: 'm' + Math.random(), when: Date.now(), fromMe: false, type: 'chat', body: 'The site is down, can you help?', mediaFile: '', ...o });
const later = () => Date.now() + 9000;

test('a related message gets one reply, after a pause, with no "AI Reply" label', async () => {
  const { r, sent, calls } = setup({ reply: { reply: true, message: 'Hello\n\nAI Reply', reason: 'asked' } });
  r.onMessage(J, msg()); r.onMessage(J, msg());
  await r.tick(); assert.equal(calls.related, 0);
  await r.tick(later()); await r.tick(later());
  assert.deepEqual(sent, [[J, 'Hello']]);
  assert.equal(calls.related, 1);
});
test('another copy of the app (same data folder) never answers our own reply', async () => {
  const { r, sent, calls, data } = setup(); r.saveGroup(J, { agentId: r.agents()[0].id, on: true, own: true });
  r.onMessage(J, msg()); await r.tick(later());
  assert.equal(sent.length, 1);
  const other = createReplies({ data, send: async () => {}, context: () => ({ group: 'Dev', context: [], fresh: [], images: [] }),
    ai: () => ({ related: async () => { calls.related++; return true; }, reply: async () => ({ reply: true, message: 'x', reason: '' }) }) });
  const before = other.journeys().list.length;
  other.onMessage(J, msg({ fromMe: true, body: sent[0][1] }));
  await other.tick(later());
  assert.equal(calls.related, 1);
  assert.equal(other.journeys().list.length, before);
});
test('unrelated messages never reach the main model', async () => {
  const { r, sent, calls } = setup({ related: false });
  r.onMessage(J, msg()); await r.tick(later());
  assert.deepEqual([sent.length, calls.reply], [0, 0]);
});
test('no reply when the agent decides none is needed', async () => {
  const { r, sent } = setup({ reply: { reply: false, message: '', reason: 'chat between people' } });
  r.onMessage(J, msg()); await r.tick(later());
  assert.equal(sent.length, 0);
  assert.match(r.status(J).text, /No reply needed/);
});
test('small talk, own, old and AI-signed messages cost nothing', async () => {
  const { r, calls } = setup();
  for (const o of [{ body: 'ok' }, { body: 'Thanks!' }, { body: '\u{1F44D}' }, { type: 'sticker', body: '' }, { type: 'ptt', body: '' }, { fromMe: true }, { when: Date.now() - 3600000 }, { body: 'Hi\n\nAI Reply' }]) r.onMessage(J, msg(o));
  await r.tick(later());
  assert.equal(calls.related, 0);
  assert.equal(worthChecking({ type: 'chat', body: 'yes' }), true);
  assert.equal(signed('why no AI Reply here?'), false);
});
test('off means off, also while a reply is being written', async () => {
  const a = setup(); a.r.saveGroup(J, { agentId: a.agent.id, on: false });
  a.r.onMessage(J, msg()); await a.r.tick(later()); assert.equal(a.calls.related, 0);
  const b = setup({ during: (r) => r.saveGroup(J, { agentId: b.agent.id, on: false }) });
  b.r.onMessage(J, msg()); await b.r.tick(later()); assert.equal(b.sent.length, 0);
});
test('a person answering cancels the AI reply', async () => {
  const { r, sent } = setup();
  r.onMessage(J, msg()); r.onMessage(J, msg({ fromMe: true })); await r.tick(later());
  assert.equal(sent.length, 0);
});
test('messages from the linked phone are answered only when allowed, and never our own replies', async () => {
  const { r, sent, agent } = setup(); r.saveGroup(J, { agentId: agent.id, on: true, own: true });
  r.onMessage(J, msg({ fromMe: true })); await r.tick(later());
  assert.equal(sent.length, 1);
  r.onMessage(J, msg({ fromMe: true, body: sent[0][1] }));       // the AI reply coming back
  r.queueReply(J, 'Typed on the page'); await r.tick();
  r.onMessage(J, msg({ fromMe: true, body: 'Typed on the page' })); // the typed reply coming back
  await r.tick(later());
  assert.equal(sent.length, 2);
});
test('limits: per hour and per day', async () => {
  const a = setup(); for (let i = 0; i < 8; i++) { a.r.onMessage(J, msg()); await a.r.tick(later()); }
  assert.equal(a.sent.length, 5);
  const b = setup({ limit: 2 }); for (let i = 0; i < 5; i++) { b.r.onMessage(J, msg()); await b.r.tick(later()); }
  assert.equal(b.sent.length, 2);
});
test('typed replies go out once, unsigned, or fail clearly', async () => {
  const { r, sent } = setup(); const id = r.queueReply(J, ' Hi all ');
  await r.tick(); await r.tick();
  assert.deepEqual(sent, [[J, 'Hi all']]); assert.equal(r.replyStatus(id).status, 'sent');
  const f = setup({ sendFails: true }); const id2 = f.r.queueReply(J, 'x'); await f.r.tick();
  assert.equal(f.r.replyStatus(id2).status, 'failed');
  assert.equal(r.replyStatus('../agents'), null);
});
test('deleting an agent turns its groups off; AI needs an agent', () => {
  const { r, agent } = setup(); r.deleteAgent(agent.id);
  assert.equal(r.settings(J).on, false);
  assert.throws(() => r.saveGroup(J, { on: true }), /Choose an agent/);
  assert.throws(() => r.saveAgent({ persona: 'x' }), /name/);
  assert.equal(r.saveAgent({ name: 'Just a name' }).persona, ''); // the persona is optional
});
test('Claude requests carry the persona, rules and chat, and bad answers are refused', async () => {
  const seen = []; let stop = 'end_turn';
  const srv = http.createServer(async (q, s) => { let b = ''; for await (const c of q) b += c; const j = JSON.parse(b); seen.push(j);
    s.setHeader('content-type', 'application/json');
    s.end(JSON.stringify({ id: 'x', type: 'message', role: 'assistant', model: j.model, stop_reason: stop, usage: {}, content: [{ type: 'text', text: j.model.includes('haiku') ? '{"related":true}' : '{"reply":true,"message":"Hi","reason":"r"}' }] })); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${srv.address().port}`;
  const c = claude({ key: 'test', model: 'claude-opus-5-6' });
  const input = { agent: { name: 'Dev', persona: 'PERSONA' }, rules: 'RULES', group: 'G', context: [], fresh: [{ time: 't', name: 'A', type: 'chat', body: 'BODY' }], images: [] };
  assert.equal(await c.related(input), true);
  assert.equal((await c.reply(input)).message, 'Hi');
  for (const j of seen) { assert.match(j.system, /PERSONA[\s\S]*RULES/); assert.match(JSON.stringify(j.messages), /BODY/); }
  stop = 'refusal'; await assert.rejects(c.reply(input), /no usable answer/);
  srv.close(); delete process.env.ANTHROPIC_BASE_URL;
});

// ---- journeys: what happened to each message, for the live page ----
const journey = (r, id) => r.journeys().list.find((j) => j.id === id);
test('journeys: a reply is recorded step by step, with the reason', async () => {
  const { r } = setup({ reply: { reply: true, message: 'On it', reason: 'asked for help' } });
  const m = msg({ name: 'Ahmed' }); r.onMessage(J, m);
  let j = journey(r, m.id);
  assert.equal(j.outcome, 'pending'); assert.equal(j.steps.wait.s, 'now'); assert.equal(j.name, 'Ahmed'); assert.equal(j.agent, 'Dev');
  await r.tick(later());
  j = journey(r, m.id);
  assert.equal(j.outcome, 'replied'); assert.equal(j.reply, 'On it'); assert.equal(j.reason, 'asked for help');
  assert.deepEqual(['filter', 'wait', 'relevant', 'reply'].map((k) => j.steps[k].s), ['done', 'done', 'done', 'done']);
  assert.equal(j.hour, 1);
  assert.equal(r.journeys().checks, 1);
});
test('journeys: small talk, AI off, unrelated and errors each say why', async () => {
  const a = setup(); const ok = msg({ body: 'ok' }); a.r.onMessage(J, ok);
  assert.equal(journey(a.r, ok.id).outcome, 'skipped');
  a.r.saveGroup(J, { agentId: a.agent.id, on: false }); const off = msg(); a.r.onMessage(J, off);
  assert.equal(journey(a.r, off.id).outcome, 'logged');
  const b = setup({ related: false }); const u = msg(); b.r.onMessage(J, u); await b.r.tick(later());
  assert.equal(journey(b.r, u.id).outcome, 'unrelated');
  const c = setup({ during: () => { throw new Error('boom'); } }); const e = msg(); c.r.onMessage(J, e); await c.r.tick(later());
  assert.equal(journey(c.r, e.id).outcome, 'error'); assert.equal(journey(c.r, e.id).steps.reply.s, 'fail');
});
test('journeys: a person answering stands the AI down', async () => {
  const { r } = setup(); const m = msg(); r.onMessage(J, m);
  const p = msg({ fromMe: true, body: 'I will check' }); r.onMessage(J, p);
  assert.equal(journey(r, m.id).outcome, 'stood-down');
  assert.equal(journey(r, p.id).outcome, 'person');
});
test('journeys: old messages delivered on linking (history) get no journey', () => {
  const { r } = setup(); const old = msg({ when: Date.now() - 3600000 });
  r.onMessage(J, old); r.onMessage(J, msg({ when: Date.now() - 3600000, fromMe: true }));
  assert.equal(r.journeys().list.length, 0);
});

// ---- rules learned from the chat ----
test('learn: drafts rules from the chat without saving them', async () => {
  const { r, calls } = setup();
  const d = await r.learn(J);
  assert.equal(d.rules, 'Answer questions about the site.');
  assert.equal(calls.learnInput.messages.length, 1);
  assert.equal(r.settings(J).rules, ''); // only a draft: the manager saves it
  await assert.rejects(setup({ chat: [] }).r.learn(J), /no messages/i);
  await assert.rejects(setup({ limit: 0 }).r.learn(J), /limit/i);
});
test('keep learning: rules refresh by themselves once a day, and only when switched on', async () => {
  const { r, calls, agent } = setup();
  await r.tick(); assert.equal(calls.learn, 0); // switched off
  r.saveGroup(J, { agentId: agent.id, on: true, own: false, learn: true });
  await r.tick();
  assert.equal(r.settings(J).rules, 'Answer questions about the site.');
  assert.ok(r.settings(J).learnedAt > 0);
  await r.tick(); assert.equal(calls.learn, 1); // not again the same day
  await r.tick(Date.now() + 25 * 3600000); assert.equal(calls.learn, 2);
  r.saveGroup(J, { agentId: agent.id, on: true, own: false, learn: true, rules: 'edited' });
  assert.ok(r.settings(J).learnedAt > 0); // saving keeps the last learning time
});
test('the learn request fences the chat as data and asks for rules', async () => {
  let seen;
  const srv = http.createServer(async (q, s) => { let b = ''; for await (const c of q) b += c; seen = JSON.parse(b);
    s.setHeader('content-type', 'application/json');
    s.end(JSON.stringify({ id: 'x', type: 'message', role: 'assistant', model: seen.model, stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: '{"rules":"R"}' }] })); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${srv.address().port}`;
  const out = await claude({ key: 'test', model: 'claude-opus-5-6' }).learn({ group: 'G', agent: { name: 'Dev', persona: '' }, rules: 'OLD', messages: [{ time: 't', name: 'A', type: 'chat', body: 'BODY' }] });
  assert.equal(out.rules, 'R');
  assert.match(JSON.stringify(seen.messages), /<chat>[\s\S]*BODY[\s\S]*<\/chat>/);
  assert.match(JSON.stringify(seen.messages), /OLD/);
  srv.close(); delete process.env.ANTHROPIC_BASE_URL;
});

test('small talk with "boss", "sir" and greetings is skipped; instructions are not', () => {
  const chat = (body) => worthChecking({ type: 'chat', body });
  for (const b of ['Okay boss', 'ok boss 👍', 'Noted sir', 'Yes boss!', 'Thank you so much boss 🙏', 'Good morning all', 'Done bro', 'Received, will do', 'Inshallah', 'تمام', 'Assalamu alaikum', 'okk boss noted'])
    assert.equal(chat(b), false, b);
  for (const b of ['yes', 'Ok boss, send the invoice to Ali today', 'Boss the AC in 1203 is not working', 'Good morning, is the office open Friday?', 'Done, the key is with security'])
    assert.equal(chat(b), true, b);
});
test('learning keeps "ok boss" attached to the message it answers, and drops greetings', async () => {
  const say = (name, body) => ({ time: 't', name, type: 'chat', body });
  const { r, calls } = setup({ chat: [
    say('Ravi', 'Good morning all'),                               // answers nothing: dropped
    say('Ravi', 'Boss, can I give the subcontractor 10% advance?'),
    say('Boss', 'ok boss'),                                          // approval: kept with Ravi's question
    say('Boss', 'Send me the daily site photos by 5pm'),
    say('Ravi', 'Noted sir 👍'), say('Ali', 'Okay boss'),            // both confirm the instruction
    say('Boss', 'Thanks'),                                           // after his own message: dropped
  ] });
  await r.learn(J);
  const got = calls.learnInput.messages;
  assert.deepEqual(got.map((m) => m.body), ['Boss, can I give the subcontractor 10% advance?', 'Send me the daily site photos by 5pm']);
  assert.deepEqual(got.map((m) => m.answers), [[{ name: 'Boss', body: 'ok boss' }], [{ name: 'Ravi', body: 'Noted sir 👍' }, { name: 'Ali', body: 'Okay boss' }]]);
  await assert.rejects(setup({ chat: [say('A', 'ok boss')] }).r.learn(J), /nothing to learn/i);
});
test('the learning request shows who answered "ok" to what', async () => {
  let body;
  const srv = http.createServer((req, res) => { let s = ''; req.on('data', (d) => (s += d)).on('end', () => {
    body = JSON.parse(s); res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: '{"rules":"r"}' }] }));
  }); });
  await new Promise((ok) => srv.listen(0, ok));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${srv.address().port}`;
  try {
    await claude({ key: 'k', model: 'm' }).learn({ group: 'G', rules: '', messages: [{ time: 't', name: 'Ravi', type: 'chat', body: 'Can I pay the advance?', answers: [{ name: 'Boss', body: 'ok boss' }] }] });
    assert.match(JSON.stringify(body.messages), /Can I pay the advance\?\\n {2}↳ Boss replied: \\"ok boss\\"/);
  } finally { srv.close(); delete process.env.ANTHROPIC_BASE_URL; }
});

// ---- one agent per group, made automatically ----
const K = '120363000000000002@g.us', L = '120363000000000003@g.us';
test('every group gets its own agent, named after the group, with AI off', () => {
  const { r } = setup();
  r.syncAgents({ [K]: 'Tenants Tower B', [L]: 'Accounting' });
  const a = r.agents().find((x) => x.jid === K);
  assert.equal(a.name, 'Tenants Tower B');
  assert.equal(r.settings(K).agentId, a.id);
  assert.equal(r.settings(K).on, false);
  const n = r.agents().length; r.syncAgents({ [K]: 'Tenants Tower B', [L]: 'Accounting' });
  assert.equal(r.agents().length, n); // nothing twice
});
test("the agent always has the group's name, also after a rename", () => {
  const { r } = setup();
  r.syncAgents({ [K]: 'Old name', [L]: 'Accounting' });
  r.syncAgents({ [K]: 'New name', [L]: 'Accounting' });
  const k = r.agents().find((x) => x.jid === K); assert.equal(k.name, 'New name');
  const l = r.agents().find((x) => x.jid === L);
  r.saveAgent({ id: l.id, name: 'Accounts helper', persona: 'Counts' });
  assert.deepEqual([r.agents().find((x) => x.jid === L).name, r.agents().find((x) => x.jid === L).persona], ['Accounting', 'Counts']);
  r.syncAgents({ [K]: 'New name', [L]: 'Accounting 2026' });
  assert.equal(r.agents().find((x) => x.jid === L).name, 'Accounting 2026');
});
test('an agent shared by several groups is split into one copy per group', () => {
  const { r, agent } = setup(); // agent "Dev" is used by group J
  r.saveGroup(K, { agentId: agent.id, rules: 'K rules', on: true });
  r.syncAgents({ [J]: 'Dev group', [K]: 'Support' });
  const j = r.agents().find((x) => x.jid === J), k = r.agents().find((x) => x.jid === K);
  assert.equal(j.id, agent.id);
  assert.notEqual(k.id, agent.id);
  assert.deepEqual([j.name, k.name, k.persona], ['Dev group', 'Support', 'Helps developers']);
  assert.deepEqual([r.settings(K).agentId, r.settings(K).rules, r.settings(K).on], [k.id, 'K rules', true]);
});
test("a group's agent stays with it: not given to another group, not deleted", () => {
  const { r } = setup();
  r.syncAgents({ [K]: 'Tenants', [L]: 'Accounting' });
  const k = r.agents().find((x) => x.jid === K);
  assert.throws(() => r.saveGroup(L, { agentId: k.id }), /another group/);
  assert.throws(() => r.deleteAgent(k.id), /turn AI replies off/i);
  const v = r.agentsView((jid) => (jid === K ? 'Tenants' : 'x')).find((x) => x.id === k.id);
  assert.deepEqual([v.group, v.on, v.learn], ['Tenants', false, false]);
});

// ---- the Pause step: wait for quiet, and give a person a head start ----
test('a head start holds the AI back so a person can answer first', async () => {
  const { r, sent, calls, agent } = setup();
  r.saveGroup(J, { agentId: agent.id, on: true, own: false, headStart: 180 });
  const m = msg(); r.onMessage(J, m);
  await r.tick(Date.now() + 9000); assert.equal(calls.related, 0);           // quiet, but still within the 3 minutes
  assert.ok(r.journeys().list.find((j) => j.id === m.id).until > Date.now() + 170000);
  await r.tick(Date.now() + 181000); assert.equal(sent.length, 1);           // nobody answered: the AI does
});
test('a person answering on the linked phone during the head start stops the AI', async () => {
  const { r, sent, agent } = setup();
  r.saveGroup(J, { agentId: agent.id, on: true, own: false, headStart: 120 });
  r.onMessage(J, msg()); r.onMessage(J, msg({ fromMe: true, body: 'Yes, Ali received it' }));
  await r.tick(Date.now() + 130000);
  assert.equal(sent.length, 0);
});
test('a save changes only what was sent, so an old tab cannot switch AI back off', () => {
  const { r, agent } = setup();
  r.saveGroup(J, { agentId: agent.id, on: true, own: false, rules: 'keep me', headStart: 180 });
  r.saveGroup(J, { headStart: 60 });
  r.saveGroup(J, { own: true });
  const { on, own, rules, headStart, agentId } = r.settings(J);
  assert.deepEqual([on, own, rules, headStart, agentId], [true, true, 'keep me', 60, agent.id]);
  r.saveGroup(J, { on: false });
  assert.deepEqual([r.settings(J).on, r.settings(J).rules], [false, 'keep me']);
});
test('the quiet time can be changed, and saving other settings keeps both', async () => {
  const { r, calls, agent } = setup();
  r.saveGroup(J, { agentId: agent.id, on: true, own: false, quiet: 20 });
  r.onMessage(J, msg());
  await r.tick(Date.now() + 9000); assert.equal(calls.related, 0);
  await r.tick(Date.now() + 21000); assert.equal(calls.related, 1);
  r.saveGroup(J, { agentId: agent.id, on: true, own: false, rules: 'x' });
  assert.deepEqual([r.settings(J).quiet, r.settings(J).headStart], [20, 0]);
  r.saveGroup(J, { agentId: agent.id, on: true, quiet: 999, headStart: -5 });
  assert.deepEqual([r.settings(J).quiet, r.settings(J).headStart], [60, 0]);
  r.saveGroup(J, { agentId: agent.id, on: true, headStart: 9999 });
  assert.equal(r.settings(J).headStart, 300);
});

// ---- the daily reminder ----
const at = (hhmm, day = 1) => new Date(new Date(Date.now() + day * 864e5).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dubai' }) + `T${hhmm}:00+04:00`).getTime();
test('the daily reminder is off by default, then goes out once a day at its time', async () => {
  const { r, sent, calls } = setup();
  await r.tick(at('08:31')); assert.equal(sent.length, 0);
  r.saveGroup(J, { remind: true, remindAt: '08:30' });
  await r.tick(at('08:29')); assert.equal(sent.length, 0);
  await r.tick(at('08:30')); await r.tick(at('08:31')); await r.tick(at('08:45'));
  assert.deepEqual(sent, [[J, 'Still open: 1. MEP update']]);
  assert.equal(calls.remind, 1);
  await r.tick(at('08:30', 2)); assert.equal(sent.length, 2);
});
test('no reminder when nothing is open, when AI is off, or more than an hour late', async () => {
  const a = setup({ remind: { open: false, message: '', reason: 'all done' } }); a.r.saveGroup(J, { remind: true });
  await a.r.tick(at('08:30')); await a.r.tick(at('08:50')); assert.equal(a.sent.length, 0); assert.equal(a.calls.remind, 1);
  assert.match(a.r.status(J).text, /nothing open/);
  const b = setup(); b.r.saveGroup(J, { remind: true, on: false }); await b.r.tick(at('08:30')); assert.equal(b.calls.remind, undefined);
  const c = setup(); c.r.saveGroup(J, { remind: true }); await c.r.tick(at('09:31')); assert.equal(c.calls.remind, undefined);
});
test('a failed reminder is tried again after 10 minutes, not every second', async () => {
  const { r, sent, calls } = setup({ remind: new Error('down') }); r.saveGroup(J, { remind: true });
  await r.tick(at('08:30')); await r.tick(at('08:35')); assert.equal(calls.remind, 1);
  await r.tick(at('08:41')); assert.equal(calls.remind, 2); assert.equal(sent.length, 0);
  assert.match(r.status(J).text, /not sent/);
});
test('switching the reminder on after its time starts tomorrow; a wrong time is refused', async () => {
  const { r, sent } = setup();
  r.saveGroup(J, { remind: true, remindAt: '00:00' }); // already passed today
  await r.tick(Date.now()); assert.equal(sent.length, 0);
  await r.tick(at('00:05')); assert.equal(sent.length, 1);
  assert.throws(() => r.saveGroup(J, { remindAt: '25:00' }), /time/);
  assert.equal(r.settings(J).remindAt, '00:00');
});
test('the reminder coming back does not cancel a question that is waiting', async () => {
  const { r, sent } = setup(); r.saveGroup(J, { remind: true });
  await r.tick(at('08:30')); assert.equal(sent.length, 1);
  r.onMessage(J, msg()); r.onMessage(J, msg({ fromMe: true, body: sent[0][1] }));
  await r.tick(later()); assert.equal(sent.length, 2);
});

test('with AI off, neither messages nor "Keep learning" use the AI', async () => {
  const { r, calls } = setup(); r.saveGroup(J, { on: false, learn: true });
  r.onMessage(J, msg()); await r.tick(later());
  assert.deepEqual([calls.related, calls.reply, calls.learn], [0, 0, 0]); assert.equal(r.journeys().checks, 0);
  r.saveGroup(J, { on: true }); await r.tick(later()); assert.equal(calls.learn, 1);
});

// ---- paced sending: what the app writes by itself waits, then shows "typing…" ----
const slow = (o = {}) => setup({ pace: () => 90000, ...o });
const due = () => Date.now() + 100000;
test('a reply waits its paced time, then goes out with typing', async () => {
  const { r, sent, opts } = slow(); const m = msg(); r.onMessage(J, m);
  await r.tick(later());
  assert.equal(sent.length, 0);
  let j = journey(r, m.id);
  assert.deepEqual([j.outcome, j.steps.reply.s], ['pending', 'now']);
  assert.match(j.steps.reply.note, /Replying in about 2 min/);
  await r.tick(due()); await r.tick(due());
  assert.deepEqual(sent, [[J, 'Hello']]);
  assert.ok(opts[0].typingMs >= 3000 && opts[0].typingMs <= 15000);
  j = journey(r, m.id);
  assert.deepEqual([j.outcome, j.steps.reply.s, j.reply], ['replied', 'done', 'Hello']);
});
test('a person answering during the paced wait drops the reply', async () => {
  const { r, sent } = slow(); const m = msg(); r.onMessage(J, m);
  await r.tick(later());
  r.onMessage(J, msg({ fromMe: true, body: 'I will check' }));
  await r.tick(due());
  assert.equal(sent.length, 0);
  assert.equal(journey(r, m.id).outcome, 'stood-down');
});
test('turning AI off during the paced wait drops the reply', async () => {
  const { r, sent } = slow(); const m = msg(); r.onMessage(J, m);
  await r.tick(later());
  r.saveGroup(J, { on: false });
  await r.tick(due());
  assert.equal(sent.length, 0);
  assert.equal(journey(r, m.id).outcome, 'logged');
});
test('WhatsApp not connected at the paced time: dropped, never sent later', async () => {
  let up = true;
  const { r, sent } = slow({ active: () => up }); const m = msg(); r.onMessage(J, m);
  await r.tick(later());
  up = false; await r.flush(due()); // the server calls only this while disconnected
  up = true; await r.tick(due());
  assert.equal(sent.length, 0);
  assert.equal(journey(r, m.id).outcome, 'error');
});
test('a person answering does not drop a waiting daily reminder', async () => {
  const { r, sent } = setup({ pace: () => 3 * 864e5 }); r.saveGroup(J, { remind: true }); // longer than at() jumps ahead
  await r.tick(at('08:30')); assert.equal(sent.length, 0);
  r.onMessage(J, msg({ fromMe: true, body: 'I will check' }));
  await r.flush(Date.now() + 4 * 864e5);
  assert.equal(sent.length, 1);
  assert.equal(r.status(J).text, 'Daily reminder sent');
});
test('typed replies from the page are never paced', async () => {
  const { r, sent, opts } = slow(); r.queueReply(J, 'Hi all');
  await r.tick();
  assert.deepEqual(sent, [[J, 'Hi all']]);
  assert.equal(opts[0]?.typingMs, undefined);
});
// Boss: "Where is Dexter?" Francis (his own phone): "absent today". The reply written before Francis answered must not go out.
test('a new message while a reply waits: not sent, the question is read again with it', async () => {
  const { r, sent, calls } = slow({ reply: (input) => (input.fresh.length > 1 ? { reply: false, message: '', reason: 'Francis answered' } : { reply: true, message: 'Dexter, please reply', reason: 'asked' }) });
  const boss = msg({ body: 'Where is Dexter and Mafuse?' }); r.onMessage(J, boss); await r.tick(later());
  const francis = msg({ body: 'Good morning sir, they are absent today' }); r.onMessage(J, francis);
  await r.flush(due());
  assert.equal(sent.length, 0);
  const j = journey(r, boss.id);
  assert.deepEqual([j.outcome, j.steps.reply.s, j.steps.reply.note], ['pending', 'skip', 'Not sent: new messages came in, reading again']);
  await r.tick(later()); await r.tick(due());
  assert.deepEqual(calls.replyInput.fresh.map((m) => m.id), [boss.id, francis.id]);
  assert.equal(sent.length, 0);
  assert.deepEqual([journey(r, boss.id).outcome, journey(r, francis.id).outcome], ['noreply', 'noreply']);
});
test('a new message while the AI is still writing: that reply is not sent either', async () => {
  const { r, sent, calls } = slow({ during: (e) => { if (calls.reply === 1) e.onMessage(J, msg()); } });
  const m = msg(); r.onMessage(J, m); await r.tick(later());
  assert.deepEqual([calls.reply, sent.length, journey(r, m.id).note], [1, 0, 'Not sent: new messages came in, reading again']);
  await r.tick(later()); await r.tick(due());
  assert.deepEqual([calls.reply, sent.length], [2, 1]);
  assert.equal(calls.replyInput.fresh.length, 2);
});
test('read again at most twice, then the reply goes out while the chat goes on', async () => {
  const { r, sent, calls } = slow();
  r.onMessage(J, msg()); await r.tick(later());
  for (let n = 1; n <= 2; n++) { r.onMessage(J, msg()); await r.flush(due()); assert.equal(sent.length, 0); await r.tick(later()); assert.equal(calls.reply, n + 1); }
  r.onMessage(J, msg()); await r.tick(due());
  assert.equal(sent.length, 1); // a third interruption no longer stops it
  assert.equal(calls.replyInput.fresh.length, 3);
  await r.tick(later()); await r.tick(due()); // the message that came in after it is answered next, as before
  assert.deepEqual([calls.reply, sent.length], [4, 2]);
});
test('replies read again do not use up the hour', async () => {
  const { r, sent } = slow();
  for (let n = 0; n < 5; n++) {
    r.onMessage(J, msg()); await r.tick(later());
    r.onMessage(J, msg()); await r.tick(due()); // dropped and read again
    await r.tick(later()); await r.tick(due());
  }
  assert.equal(sent.length, 5);
});
test('small talk while a reply waits does not stop it', async () => {
  const { r, sent } = slow();
  r.onMessage(J, msg()); await r.tick(later());
  r.onMessage(J, msg({ body: 'ok boss' }));
  await r.tick(due());
  assert.equal(sent.length, 1);
});
test('a new message while "typing…" shows: not sent, read again', async () => {
  let done; const { r, sent, calls } = slow({ typing: new Promise((ok) => (done = ok)) });
  const m = msg(); r.onMessage(J, m); await r.tick(later());
  const sending = r.flush(due()); // "typing…" shows now
  r.onMessage(J, msg()); await r.tick(later());
  assert.deepEqual([calls.reply, sent.length], [1, 0]); // still held while "typing…" shows
  done(); await sending;
  assert.equal(journey(r, m.id).note, 'Not sent: new messages came in, reading again');
  await r.tick(later()); await r.tick(due());
  assert.deepEqual([calls.reply, sent.length], [2, 1]);
});
test('a waiting reminder does not hold back answers', async () => {
  const { r, calls } = setup({ pace: () => 3 * 864e5 }); r.saveGroup(J, { remind: true });
  await r.tick(at('08:30')); assert.equal(calls.remind, 1);
  r.onMessage(J, msg()); await r.tick(later());
  assert.equal(calls.reply, 1);
});

// ---- after a restart, and right before sending ----
const STALE = 'Not sent: the app restarted while it waited';
const restarted = (data) => createReplies({ data, send: async () => {}, context: () => ({ group: 'Dev', context: [], fresh: [], images: [] }), ai: () => null });
test('a "Replying in…" journey nobody holds any more is closed once it is too old', async () => {
  const { r, data } = slow(); const m = msg(); r.onMessage(J, m);
  await r.tick(later());
  const other = restarted(data);
  await other.flush(Date.now() + 355000); // another copy may still be about to send it
  assert.equal(journey(other, m.id).outcome, 'pending');
  await other.flush(Date.now() + 361000);
  const j = journey(other, m.id);
  assert.deepEqual([j.outcome, j.note, j.steps.reply.s, j.steps.reply.note], ['error', STALE, 'fail', STALE]);
});
test('a journey whose reply is still in this queue is never closed as stale', async () => {
  const { r, sent } = setup({ pace: () => 3 * 864e5 }); const m = msg(); r.onMessage(J, m);
  await r.tick(later());
  await r.flush(Date.now() + 3600000);
  assert.deepEqual([sent.length, journey(r, m.id).outcome], [0, 'pending']);
});
test('a person answering while "typing…" shows: not sent, and the text is not remembered as ours', async () => {
  let done; const { r, sent } = slow({ typing: new Promise((ok) => (done = ok)) }); const m = msg(); r.onMessage(J, m);
  await r.tick(later());
  const sending = r.flush(due());
  r.onMessage(J, msg({ fromMe: true, body: 'I will check' }));
  done(); await sending;
  assert.equal(sent.length, 0);
  assert.deepEqual([journey(r, m.id).outcome, journey(r, m.id).note], ['stood-down', 'A person answered first']);
  const same = msg({ fromMe: true, body: 'Hello' }); r.onMessage(J, same);
  assert.equal(journey(r, same.id)?.outcome, 'person');
});
test('two flushes at once send a due message once', async () => {
  let done; const { r, sent } = slow({ typing: new Promise((ok) => (done = ok)) });
  r.onMessage(J, msg()); await r.tick(later());
  const both = [r.flush(due()), r.flush(due())];
  done(); await Promise.all(both);
  assert.deepEqual(sent, [[J, 'Hello']]);
});

test('a group linked to an MCP connector gives its agent the tools; other groups get none', async () => {
  const { r, calls, data } = setup({ reply: (input) => { input.tools?.used.push({ name: 'procurement__get_po', ok: true }); return { reply: true, message: 'PO-245 is waiting', reason: 'looked it up' }; } });
  const c = r.connectors.save({ name: 'Procurement', on: true, url: 'https://app.test/mcp', header: 'X-Key', secret: 'k', groups: [J] });
  const list = JSON.parse(fs.readFileSync(path.join(data, 'mcp.json'), 'utf8'));
  list[0].tools = [{ name: 'get_po', description: 'Read a PO', inputSchema: { type: 'object', properties: {} }, readOnly: true }];
  fs.writeFileSync(path.join(data, 'mcp.json'), JSON.stringify(list));
  r.onMessage(J, msg()); await r.tick(later());
  assert.deepEqual(calls.replyInput.tools.list.map((t) => t.name), ['procurement__get_po']);
  assert.match(r.journeys().list.at(-1).reason, /App tools: procurement__get_po/);
  r.connectors.save({ ...r.connectors.list()[0], secret: '', groups: [] });
  r.onMessage(J, msg()); await r.tick(later());
  assert.equal(calls.replyInput.tools, null);
  assert.ok(c.id);
});
