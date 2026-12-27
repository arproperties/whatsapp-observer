// The common way: one generic list of records per group. What a record is about comes from the group's own rules,
// so there are no fixed fields here. When to ask for something missing is decided in plain code.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeAtomic } from './lib.js';

const KNOWN_DAYS = 14;               // the AI sees this many days of earlier records, so it updates instead of repeating
const KEEP = 1000;                   // per group
const ASK_AFTER_MS = 10 * 60000;     // quiet time after the last news about a record
const ASK_WITHIN_MS = 24 * 3600000;  // never ask about something older than this
const ASK_AT_ONCE = 5;

const clean = (v) => String(v ?? '').trim().slice(0, 300);

const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim().replace(/[\s.]+$/, '');
export function question(due) {
  if (due.length === 1) return `Check: ${oneLine(due[0].summary)}\nPlease send: ${oneLine(due[0].missing)}.`;
  return `Check. Please send the missing details:\n${due.map((t, i) => `${i + 1}. ${oneLine(t.summary)}: ${oneLine(t.missing)}`).join('\n')}`;
}

export function createRecords({ data }) {
  const F = path.join(data, 'records.json'), ASKED = path.join(data, 'records-asked.json');
  const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } }; // a damaged file is never written over
  const save = (f, v) => writeAtomic(f, JSON.stringify(v, null, 1));
  const all = (jid) => read(F)[jid] || [];
  const change = (jid, fn) => { const f = read(F), l = f[jid] || []; const r = fn(l); f[jid] = l.slice(-KEEP); save(F, f); return r; };
  const known = (jid, now = Date.now()) => all(jid).filter((t) => now - t.updatedAt < KNOWN_DAYS * 864e5).slice(-120)
    .map((t) => (t.state === 'removed' ? { id: t.id, removed: true, summary: t.summary }
      : { id: t.id, summary: t.summary, details: t.details, missing: t.missing, asked: !!t.askedAt }));

  // Save what the AI read. fresh: the messages it was shown, in order (m1, m2 ...).
  function record(jid, found, fresh, now = Date.now()) {
    return change(jid, (l) => {
      const done = { added: 0, updated: 0, missing: 0, changed: [] };
      for (const r of Array.isArray(found) ? found : []) {
        const src = (r.messages || []).map((m) => fresh[Number(/^m(\d+)$/.exec(m)?.[1]) - 1]).filter(Boolean)
          .map((m) => ({ id: m.id, time: m.time, name: m.name || '', text: String(m.body || '').slice(0, 300), file: m.media || '' }));
        const old = r.id && l.find((t) => t.id === r.id);
        if (old?.state === 'removed') continue;
        if (!old && src.length && src.every((s) => l.some((t) => t.state === 'removed' && t.sources.some((x) => x.id === s.id)))) continue; // removed by the manager: stays away
        const t = old || { id: crypto.randomBytes(4).toString('hex'), createdAt: now, state: '', askedAt: 0, sources: [] };
        t.summary = clean(r.summary);
        t.details = Object.fromEntries((r.details || []).map((d) => [String(d.name ?? '').trim(), clean(d.value)]).filter(([name]) => name));
        t.missing = clean(r.missing);
        t.duplicateOf = r.duplicate_of !== t.id && l.some((x) => x.id === r.duplicate_of && x.state !== 'removed') ? r.duplicate_of : old?.duplicateOf || '';
        t.sources = [...t.sources, ...src.filter((s) => !t.sources.some((x) => x.id === s.id))].slice(-20);
        t.updatedAt = now;
        if (!old) l.push(t);
        done[old ? 'updated' : 'added']++;
        done.changed.push(t.id);
        if (t.missing) done.missing++;
      }
      return done;
    });
  }
  const view = (jid) => all(jid).filter((t) => t.state !== 'removed').reverse();
  // The manager's own decision on the page: ok (complete as it is), remove (not a record), or back to normal.
  const mark = (jid, id, action) => change(jid, (l) => {
    const t = l.find((x) => x.id === id);
    if (!t || !['ok', 'remove', 'undo'].includes(action)) return false;
    t.state = { ok: 'ok', remove: 'removed', undo: '' }[action];
    return true;
  });
  // Asking was just switched on: it starts with what comes next, not with everything already on the list.
  const startAsking = (jid, now = Date.now()) => { if (all(jid).length) change(jid, (l) => l.forEach((t) => { t.askedAt = t.askedAt || now; })); };

  // What could be asked about now. The gap between two questions to a group is the caller's check (lastAsked).
  const due = (jid, now = Date.now()) => all(jid)
    .filter((t) => !t.state && !t.askedAt && t.missing && now - t.updatedAt >= ASK_AFTER_MS && now - t.updatedAt < ASK_WITHIN_MS).slice(0, ASK_AT_ONCE);
  // Called before the question is sent, so a restart can never ask twice.
  function markAsked(jid, ids, now = Date.now()) {
    save(ASKED, { ...read(ASKED), [jid]: now });
    change(jid, (l) => { for (const t of l) if (ids.includes(t.id)) t.askedAt = now; });
  }
  const lastAsked = (jid) => read(ASKED)[jid] || 0;
  // the full records of these ids, as they stand now (for the destinations)
  const byIds = (jid, ids) => all(jid).filter((t) => ids.includes(t.id) && t.state !== 'removed');
  return { known, record, view, mark, startAsking, due, markAsked, lastAsked, byIds };
}
