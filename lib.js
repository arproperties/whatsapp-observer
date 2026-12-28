// File helpers with no WhatsApp or web code in them, so they can be tested on their own (npm test).
import fs from 'node:fs';
import path from 'node:path';

export const CSV_HEADER = ['time', 'sender_name', 'sender_number', 'from_me', 'type', 'body', 'has_media', 'media_file', 'quoted_message_id', 'message_id'];
const COL_MEDIA = CSV_HEADER.indexOf('media_file');
const COL_ID = CSV_HEADER.indexOf('message_id');
const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.csv$/;

export const safeName = (s) => (String(s || '').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').replace(/^[ .]+|[ .]+$/g, '') || '_').slice(0, 120);
export const csvLine = (row) => row.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',') + '\n';

// Folder for a group: its name, or the group's number when the name is missing or unusable.
export const groupFolder = (jid, subject) => {
  const n = safeName(typeof subject === 'string' ? subject : '');
  return n === '_' ? safeName(jid.split('@')[0]) : n;
};

// Replies sent by earlier versions ended with "AI Reply". New replies carry no label: the app remembers what it sent instead.
export const signed = (text) => /(^|\n)\W*AI Reply\W*$/i.test(text || '');

export function parseCsv(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  const t = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (t[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const readRows = (file) => (fs.existsSync(file) ? parseCsv(fs.readFileSync(file, 'utf8')).slice(1) : []);
export function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text); fs.renameSync(tmp, file);
}
const writeRows = (file, rows) => writeAtomic(file, '\uFEFF' + csvLine(CSV_HEADER) + rows.map(csvLine).join(''));

// Saves an attachment without overwriting another one. Returns the value for the media_file column.
export function writeMedia(groupDir, name, buf) {
  const dir = path.join(groupDir, 'media');
  fs.mkdirSync(dir, { recursive: true });
  let free = name, n = 1;
  while (fs.existsSync(path.join(dir, free))) free = name.replace(/(\.[^.]*)?$/, `_${++n}$1`);
  fs.writeFileSync(path.join(dir, free), buf);
  return `media/${free}`;
}

// Finds the group folder holding a message. It is looked up each time because folders can be renamed.
export function findMessage(groupsDir, day, id) {
  for (const d of fs.readdirSync(groupsDir, { withFileTypes: true })) {
    const file = path.join(groupsDir, d.name, `${day}.csv`);
    if (d.isDirectory() && fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(id)
      && readRows(file).some((r) => r[COL_ID] === id)) return path.join(groupsDir, d.name);
  }
  return null;
}
export function setMediaFile(groupDir, day, id, mediaFile) {
  const file = path.join(groupDir, `${day}.csv`);
  const rows = readRows(file);
  for (const r of rows) if (r[COL_ID] === id) r[COL_MEDIA] = mediaFile;
  writeRows(file, rows);
}

// Moves messages out of folders that were saved without a group name ("_" or only the group's number).
// Each message ID contains its group's number, so mixed folders are split correctly.
// The old folder is kept in backupDir. Safe to run again: messages already moved are not added twice.
export function tidyGroups(groupsDir, backupDir, names) {
  const done = [];
  for (const d of fs.readdirSync(groupsDir, { withFileTypes: true })) {
    if (!d.isDirectory() || !/^(_|\d{10,}(-\d+)?)$/.test(d.name)) continue;
    const src = path.join(groupsDir, d.name);
    const moves = new Map(); // "folder/day" -> rows
    let clear = true;
    for (const f of fs.readdirSync(src).filter((n) => DAY_FILE.test(n))) {
      for (const r of readRows(path.join(src, f))) {
        const jid = /^(?:true|false)_([^_]+@g\.us)_/.exec(r[COL_ID] || '')?.[1];
        const to = jid && groupFolder(jid, names.get(jid));
        if (!to || to === d.name) { clear = false; break; }
        const key = path.join(to, f);
        if (!moves.has(key)) moves.set(key, []);
        moves.get(key).push(r);
      }
    }
    if (!clear || !moves.size) continue; // name still unknown: leave the folder as it is
    for (const [key, rows] of moves) {
      const file = path.join(groupsDir, key), dir = path.dirname(file);
      fs.mkdirSync(dir, { recursive: true });
      const have = readRows(file), ids = new Set(have.map((r) => r[COL_ID]));
      for (const r of rows) {
        if (ids.has(r[COL_ID])) continue;
        ids.add(r[COL_ID]);
        const from = r[COL_MEDIA] && path.join(src, r[COL_MEDIA]);
        if (from && fs.existsSync(from)) r[COL_MEDIA] = writeMedia(dir, path.basename(from), fs.readFileSync(from));
        have.push(r);
      }
      have.sort((a, b) => a[0].localeCompare(b[0]));
      writeRows(file, have);
    }
    fs.mkdirSync(backupDir, { recursive: true });
    fs.renameSync(src, path.join(backupDir, `${d.name}-${Date.now()}`));
    done.push(`${d.name} -> ${[...new Set([...moves.keys()].map((k) => path.dirname(k)))].join(', ')}`);
  }
  return done;
}

// Wrong-password limits, kept in a file so restarts and other copies of the app share them.
// The visitor's address can be faked, so there is also a limit on wrong tries from everyone together.
export function loginLimiter(file, { perIp = 5, total = 30, windowMs = 10 * 60000 } = {}) {
  let mem = { ips: {}, all: [0, 0] };
  const load = (now) => {
    try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); if (s?.ips && Array.isArray(s.all)) mem = s; } catch {}
    for (const [ip, v] of Object.entries(mem.ips)) if (v[1] <= now) delete mem.ips[ip];
    if (mem.all[1] <= now) mem.all = [0, now + windowMs];
  };
  const save = () => { try { writeAtomic(file, JSON.stringify(mem)); } catch {} };
  return {
    blocked(ip, now = Date.now()) { load(now); return (mem.ips[ip]?.[0] || 0) >= perIp || mem.all[0] >= total; },
    fail(ip, now = Date.now()) { load(now); mem.ips[ip] = [(mem.ips[ip]?.[0] || 0) + 1, now + windowMs]; mem.all[0]++; save(); },
    ok(ip, now = Date.now()) { load(now); if (mem.ips[ip]) { delete mem.ips[ip]; save(); } },
  };
}

// Reference lists: CSV files the manager uploads on an agent (e.g. the employees, with code and full name).
// The AI reads them with the group's rules. Checked and trimmed here: text, rows (without the header) and the header's columns.
export const LIST_LIMITS = { lists: 5, size: 300000, rows: 2000, name: 60 };
export function csvList(raw, name = 'List', Err = Error) {
  const t = String(raw).replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()).join('\n');
  if (!t) throw new Err(`The list "${name}" is empty`);
  if (/[\u0000-\u0008\u000E-\u001F]/.test(t)) throw new Err(`The list "${name}" is not a CSV text file`);
  if (t.length > LIST_LIMITS.size) throw new Err(`The list "${name}" is too big (at most ${LIST_LIMITS.size / 1000} KB). Keep only the columns the AI needs.`);
  const lines = t.split('\n');
  if (lines.length - 1 > LIST_LIMITS.rows) throw new Err(`The list "${name}" has ${lines.length - 1} rows (at most ${LIST_LIMITS.rows})`);
  return { text: t, rows: lines.length - 1, columns: lines[0].split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, '')).filter(Boolean).slice(0, 20) };
}
