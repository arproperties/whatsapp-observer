import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createReplies, claude, worthChecking, signed } from '../replies.js';

const J = '120363000000000001@g.us';
function setup({ related = true, reply = { reply: true, message: 'Hello', reason: 'asked' }, during, active = () => true, sendFails, limit = 300 } = {}) {
  const sent = [], calls = { related: 0, reply: 0 }, data = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-'));
  const r = createReplies({
    data, active, dailyLimit: () => limit,
    send: async (jid, text) => { if (sendFails) throw new Error('x'); sent.push([jid, text]); },
    context: (jid, ids) => ({ group: 'Dev', context: [], fresh: ids.map((id) => ({ id, time: '', name: 'A', type: 'chat', body: 'q' })), images: [] }),
    ai: () => ({ related: async () => { calls.related++; return related; }, reply: async () => { calls.reply++; during?.(r); return reply; } }),
  });
  const agent = r.saveAgent({ name: 'Dev', persona: 'Helps developers' });
  r.saveGroup(J, { agentId: agent.id, rules: '', on: true, own: false });
  return { r, sent, calls, agent };
}
const msg = (o = {}) => ({ id: 'm' + Math.random(), when: Date.now(), fromMe: false, type: 'chat', body: 'The site is down, can you help?', mediaFile: '', ...o });
const later = () => Date.now() + 9000;

test('a related message gets one signed reply, after a pause', async () => {
  const { r, sent, calls } = setup();
  r.onMessage(J, msg()); r.onMessage(J, msg());
  await r.tick(); assert.equal(calls.related, 0);
  await r.tick(later()); await r.tick(later());
  assert.deepEqual(sent, [[J, 'Hello\n\nAI Reply']]);
  assert.equal(calls.related, 1);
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
  const { r, sent, agent } = setup(); r.saveGroup(J, { agentId: agent.id, on: true });
  r.onMessage(J, msg({ fromMe: true })); await r.tick(later());
  assert.equal(sent.length, 1);
  r.onMessage(J, msg({ fromMe: true, body: sent[0][1] }));       // the AI reply coming back
  r.queueReply(J, 'Typed on the page'); await r.tick();
  r.onMessage(J, msg({ fromMe: true, body: 'Typed on the page' })); // the typed reply coming back
  await r.tick(later());
  assert.equal(sent.length, 2);
});
test('limits: per hour and per day', async () => {
  const a = setup(); for (let i = 0; i < 25; i++) { a.r.onMessage(J, msg()); await a.r.tick(later()); }
  assert.equal(a.sent.length, 20);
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
  assert.throws(() => r.saveAgent({ name: 'x' }), /both/);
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
