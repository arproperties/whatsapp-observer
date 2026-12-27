import test from 'node:test';
import assert from 'node:assert/strict';
import { buildContext, dailyCounter, historyText, cleanHistory, parseOpen, JARVIS_PER_GROUP, JARVIS_MAX_CHARS, JARVIS_MAX_TURNS } from '../jarvis.js';

const msg = (time, body, extra = {}) => ({ time, name: 'Ali', fromMe: false, type: 'text', body, ...extra });

test('context lists groups newest first, with agent, open items and messages', () => {
  const text = buildContext({ now: '2026-12-27 17:40', groups: [
    { name: 'Old group', agent: null, messages: [msg('2026-12-26 09:00', 'hello')], open: [] },
    { name: 'Accounting', agent: { name: 'Books', on: true }, messages: [msg('2026-12-27 10:00', 'Paid DEWA'), msg('2026-12-27 10:05', '', { fromMe: true, type: 'image' })], open: ['DEWA AED 500: invoice'] },
  ] });
  assert.ok(text.startsWith('Now: 2026-12-27 17:40'));
  assert.ok(text.indexOf('Accounting') < text.indexOf('Old group'));
  assert.match(text, /AI agent: Books, on/);
  assert.match(text, /AI agent: none/);
  assert.match(text, /- DEWA AED 500: invoice/);
  assert.match(text, /\[2026-12-27 10:00\] Ali: Paid DEWA/);
  assert.match(text, /\[2026-12-27 10:05\] Owner: \(image\)/);
});

test('context keeps only the newest messages per group', () => {
  const messages = Array.from({ length: JARVIS_PER_GROUP + 5 }, (_, i) => msg(`2026-12-27 10:${String(i).padStart(2, '0')}`, `m${i}`));
  const text = buildContext({ now: 'x', groups: [{ name: 'G', agent: null, messages, open: [] }] });
  assert.doesNotMatch(text, /: m4\n/);
  assert.match(text, new RegExp(`: m${JARVIS_PER_GROUP + 4}`));
});

test('context drops the least active groups when too long', () => {
  const big = 'x'.repeat(2000);
  const groups = Array.from({ length: 120 }, (_, i) => ({ name: `G${i}`, agent: null, open: [],
    messages: Array.from({ length: 10 }, () => msg(`2026-12-27 ${String(i % 24).padStart(2, '0')}:00`, big)) }));
  const text = buildContext({ now: 'x', groups });
  assert.ok(text.length <= JARVIS_MAX_CHARS + 100);
  assert.match(text, /G23"/);
});

test('daily counter stops at the limit and resets the next day', () => {
  let day = 'a';
  const ok = dailyCounter(2, () => day);
  assert.equal(ok(), true); assert.equal(ok(), true); assert.equal(ok(), false);
  day = 'b';
  assert.equal(ok(), true);
});

test('history: the last few turns, cleaned, as text before the question', () => {
  assert.equal(historyText(undefined), '');
  assert.equal(historyText('nope'), '');
  const many = Array.from({ length: 9 }, (_, i) => ({ q: `q${i}`, a: `a${i}` }));
  const turns = cleanHistory([...many, { q: 'no answer' }, { q: '  spaced\n  out ', a: 'ok' }]);
  assert.equal(turns.length, JARVIS_MAX_TURNS);
  assert.deepEqual(turns.at(-1), { q: 'spaced out', a: 'ok' });
  const text = historyText([{ q: 'Which agents are on?', a: 'Two: Accounting and Test.' }]);
  assert.equal(text, 'Earlier in this talk:\nBoss: Which agents are on?\nJarvis: Two: Accounting and Test.\n\n');
});

test('open: the [[open: …]] line is taken off the spoken answer and kept only for a real group', () => {
  const groups = ['Accounting', 'JVC School Project'];
  assert.deepEqual(parseOpen('Opening the leak message in Accounting.\n[[open: accounting | 2026-12-27 10:05:12]]', groups),
    { say: 'Opening the leak message in Accounting.', open: { group: 'Accounting', time: '2026-12-27 10:05:12' } });
  assert.deepEqual(parseOpen('Opening JVC School. [[open: JVC School Project]]', groups),
    { say: 'Opening JVC School.', open: { group: 'JVC School Project', time: '' } });
  assert.deepEqual(parseOpen('Here it is. [[open: Nowhere | 2026-12-27 10:05]]', groups), { say: 'Here it is.', open: null });
  assert.deepEqual(parseOpen('Opening. [[open: Accounting | yesterday]]', groups), { say: 'Opening.', open: { group: 'Accounting', time: '' } });
  assert.deepEqual(parseOpen('Two agents are on.', groups), { say: 'Two agents are on.', open: null });
});
