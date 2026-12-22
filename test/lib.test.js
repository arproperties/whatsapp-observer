import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CSV_HEADER, csvLine, parseCsv, groupFolder, writeMedia, findMessage, setMediaFile, tidyGroups, loginLimiter } from '../lib.js';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wa-'));
const row = (time, body, media, id) => [time, 'Ali', '1', 'false', media ? 'image' : 'chat', body, String(!!media), media, '', id];
const put = (dir, day, rows) => {
  fs.mkdirSync(path.join(dir, 'media'), { recursive: true });
  fs.writeFileSync(path.join(dir, `${day}.csv`), '\uFEFF' + [CSV_HEADER, ...rows].map(csvLine).join(''));
};
const read = (...p) => parseCsv(fs.readFileSync(path.join(...p), 'utf8')).slice(1);
const A = '120363000000000001@g.us', B = '120363000000000002@g.us', DAY = '2026-12-22';

test('CSV survives quotes, commas, new lines and Arabic', () => {
  const r = ['a "b", c\nd', 'مرحبا', ''];
  assert.deepEqual(parseCsv('\uFEFF' + csvLine(r)), [r]);
});

test('a missing or unusable group name falls back to the number', () => {
  assert.equal(groupFolder(A, undefined), '120363000000000001');
  assert.equal(groupFolder(A, ' .. '), '120363000000000001');
  assert.equal(groupFolder(A, 'HR'), 'HR');
});

test('a retried attachment is added to its own row only', () => {
  const g = temp(), dir = path.join(g, 'HR');
  put(dir, DAY, [row('1', 'line\n"two"', '', 'x1'), row('2', 'other', '', 'x2')]);
  assert.equal(findMessage(g, DAY, 'x1'), dir);
  assert.equal(findMessage(g, DAY, 'nope'), null);
  setMediaFile(dir, DAY, 'x1', writeMedia(dir, 'p.jpg', Buffer.from('a')));
  assert.equal(writeMedia(dir, 'p.jpg', Buffer.from('b')), 'media/p_2.jpg');
  const rows = read(dir, `${DAY}.csv`);
  assert.deepEqual(rows.map((r) => r[7]), ['media/p.jpg', '']);
  assert.equal(rows[0][5], 'line\n"two"');
});

test('unnamed folders are split by group, merged once, and backed up', () => {
  const g = temp(), bak = temp();
  put(path.join(g, 'HR'), DAY, [row('09', 'late', '', `false_${A}_2`), row('08', 'dup', '', `false_${A}_3`)]);
  put(path.join(g, '_'), DAY, [row('08', 'pic', 'media/p.jpg', `false_${A}_1`), row('08', 'dup', '', `false_${A}_3`), row('07', 'b', '', `true_${B}_1`)]);
  fs.writeFileSync(path.join(g, '_', 'media', 'p.jpg'), 'IMG');
  assert.equal(tidyGroups(g, bak, new Map([[A, 'HR']])).length, 1);
  assert.deepEqual(fs.readdirSync(g).sort(), ['120363000000000002', 'HR']);
  assert.deepEqual(read(g, 'HR', `${DAY}.csv`).map((r) => r[5]).sort(), ['dup', 'late', 'pic']);
  assert.equal(fs.readFileSync(path.join(g, 'HR', 'media', 'p.jpg'), 'utf8'), 'IMG');
  assert.equal(fs.readdirSync(bak).length, 1);
  assert.equal(tidyGroups(g, bak, new Map([[A, 'HR']])).length, 0); // B still has no name
  tidyGroups(g, bak, new Map([[B, 'Site']]));
  assert.deepEqual(fs.readdirSync(g).sort(), ['HR', 'Site']);
});

test('sign-in limits hold for one address, for faked addresses and across restarts', () => {
  const f = path.join(temp(), 'fails.json'), l = loginLimiter(f);
  for (let i = 0; i < 5; i++) { assert.equal(l.blocked('a', 1000), false); l.fail('a', 1000); }
  assert.equal(l.blocked('a', 1000), true);
  assert.equal(loginLimiter(f).blocked('a', 1000), true);
  assert.equal(l.blocked('b', 1000), false);
  for (let i = 0; i < 25; i++) l.fail('ip' + i, 1000);
  assert.equal(l.blocked('new', 1000), true);
  assert.equal(l.blocked('a', 1000 + 11 * 60000), false);
});
