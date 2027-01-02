// WhatsApp group observer for wa.saifholdinggroup.com (runs on Hostinger Node.js hosting).
//
// - Links to WhatsApp as a linked device (QR on the home page), using Baileys: no browser needed.
// - Saves every GROUP message to  DATA_DIR/groups/<group>/<YYYY-MM-DD>.csv  (Dubai time),
//   attachments to  DATA_DIR/groups/<group>/media/.  Private chats are ignored.
// - Home page (password): connection + QR, groups, live messages.
// - Read API for apps (header X-Api-Token): /groups, /groups/<g>/, /groups/<g>/<date>.csv, /groups/<g>/media/<file>
//
// Settings (environment variables): DATA_DIR, VIEWER_PASSWORD, API_TOKEN, SESSION_SECRET,
// optional TIMEZONE (default Asia/Dubai), optional PUSH_URL + PUSH_KEY (off unless both are set).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import makeWASocket, { useMultiFileAuthState, DisconnectReason, downloadMediaMessage, fetchLatestBaileysVersion, Browsers, proto } from 'baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import { CSV_HEADER, safeName, csvLine, groupFolder, writeAtomic, writeMedia, findMessage, setMediaFile, tidyGroups, loginLimiter, parseCsv } from './lib.js';
import { createReplies, claude, UserError } from './replies.js';
import { DestError } from './destinations.js';
import { McpError } from './mcp.js';
import { buildContext, askJarvis, dailyCounter, parseOpen, JARVIS_MAX_QUESTION } from './jarvis.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.DATA_DIR || path.join(HERE, 'data');
// Secrets can also come from DATA_DIR/settings.json (kept outside the web folder).
let SETTINGS = {};
try { SETTINGS = JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8')); } catch {}
const setting = (k) => process.env[k] || SETTINGS[k] || '';
const GROUPS = path.join(DATA, 'groups');
const AUTH = path.join(DATA, 'auth');
const TZ = setting('TIMEZONE') || 'Asia/Dubai';
const PASSWORD = setting('VIEWER_PASSWORD');
const API_TOKEN = setting('API_TOKEN');
const SECRET = setting('SESSION_SECRET') || crypto.randomBytes(32).toString('hex');
const WA_OFF = !!process.env.NO_WHATSAPP; // pages only, for local testing
const PORT = Number(process.env.PORT || 3000);
const MAX_MEDIA = 25 * 1024 * 1024;

fs.mkdirSync(GROUPS, { recursive: true });
fs.mkdirSync(AUTH, { recursive: true });
const readJSON = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const LOG_FILE = path.join(DATA, 'observer.log');
const log = (...a) => {
  const line = `${new Date().toISOString()} ${a.join(' ')}`;
  console.log(line);
  try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch {}
};

// ---------------- storage ----------------
const IDS_FILE = path.join(DATA, '.ids');
const seen = new Set();
const loadSeen = () => { try { for (const id of fs.readFileSync(IDS_FILE, 'utf8').split('\n')) if (id) seen.add(id); } catch {} };
const saving = new Set(); // messages being saved right now (attachments take a moment)
let seq = 0;            // bumps on every saved message, the viewer polls it
let lastSavedAt = null;

const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const timeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const localDay = (d) => dayFmt.format(d);
const localStamp = (d) => `${localDay(d)} ${timeFmt.format(d)}`;


function listGroups() {
  return fs.readdirSync(GROUPS, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}
const datesFor = (g) => fs.readdirSync(path.join(GROUPS, g)).filter((n) => /^\d{4}-\d{2}-\d{2}\.csv$/.test(n)).map((n) => n.slice(0, 10)).sort();

function saveRow(group, when, row, id) {
  const dir = path.join(GROUPS, group);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${localDay(when)}.csv`);
  const isNew = !fs.existsSync(file);
  fs.appendFileSync(file, (isNew ? '﻿' + csvLine(CSV_HEADER) : '') + csvLine(row));
  seen.add(id);
  fs.appendFileSync(IDS_FILE, id + '\n');
  seq++; lastSavedAt = new Date();
}

// ---------------- optional push (off unless PUSH_URL and PUSH_KEY are set) ----------------
const PUSH_URL = setting('PUSH_URL');
const PUSH_KEY = setting('PUSH_KEY');
const QUEUE_FILE = path.join(DATA, 'push-queue.jsonl');
function queuePush(msg) {
  if (!PUSH_URL || !PUSH_KEY) return;
  fs.appendFileSync(QUEUE_FILE, JSON.stringify(msg) + '\n');
}
async function flushPush() {
  if (!PUSH_URL || !PUSH_KEY || !fs.existsSync(QUEUE_FILE)) return;
  const lines = fs.readFileSync(QUEUE_FILE, 'utf8').split('\n').filter(Boolean);
  if (!lines.length) return;
  const batch = lines.slice(0, 20).map((l) => JSON.parse(l));
  try {
    const r = await fetch(PUSH_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Observer-Key': PUSH_KEY }, body: JSON.stringify({ messages: batch }), signal: AbortSignal.timeout(60000) });
    if (r.status === 200 || r.status === 400) fs.writeFileSync(QUEUE_FILE, lines.slice(batch.length).map((l) => l + '\n').join(''));
    else log('push: reply', r.status);
  } catch (e) { log('push: not reachable', e.message); }
}
setInterval(flushPush, 15000);

// ---------------- WhatsApp ----------------
const state = { status: 'starting', qr: null, me: null, since: null, error: null };
const groupNames = new Map();
let sock = null;
let gen = 0; // each connection gets a number; events from older ones are ignored

const unwrap = (m) => {
  let c = m.message || {};
  for (let i = 0; i < 4; i++) {
    const inner = c.ephemeralMessage?.message || c.viewOnceMessage?.message || c.viewOnceMessageV2?.message || c.documentWithCaptionMessage?.message || c.editedMessage?.message;
    if (!inner) break;
    c = inner;
  }
  return c;
};

function describe(c) {
  if (c.conversation) return { type: 'chat', body: c.conversation };
  if (c.extendedTextMessage) return { type: 'chat', body: c.extendedTextMessage.text || '', quoted: c.extendedTextMessage.contextInfo?.stanzaId };
  if (c.imageMessage) return { type: 'image', body: c.imageMessage.caption || '', media: c.imageMessage, ext: 'jpg', quoted: c.imageMessage.contextInfo?.stanzaId };
  if (c.videoMessage) return { type: 'video', body: c.videoMessage.caption || '', media: c.videoMessage, ext: 'mp4', quoted: c.videoMessage.contextInfo?.stanzaId };
  if (c.audioMessage) return { type: c.audioMessage.ptt ? 'ptt' : 'audio', body: '', media: c.audioMessage, ext: 'ogg' };
  if (c.documentMessage) return { type: 'document', body: c.documentMessage.caption || c.documentMessage.fileName || '', media: c.documentMessage, name: c.documentMessage.fileName };
  if (c.stickerMessage) return { type: 'sticker', body: '', media: c.stickerMessage, ext: 'webp' };
  if (c.locationMessage) return { type: 'location', body: `Location: ${c.locationMessage.degreesLatitude},${c.locationMessage.degreesLongitude} ${c.locationMessage.name || ''}`.trim() };
  if (c.contactMessage) return { type: 'vcard', body: `Contact: ${c.contactMessage.displayName || ''}` };
  if (c.pollCreationMessage || c.pollCreationMessageV3) { const p = c.pollCreationMessage || c.pollCreationMessageV3; return { type: 'poll', body: `Poll: ${p.name}` }; }
  return null; // reactions, protocol/system messages, key distribution, etc.
}

async function groupName(jid) {
  if (!groupNames.get(jid)) {
    try { const md = await sock.groupMetadata(jid); if (md?.subject) { groupNames.set(jid, md.subject); shareNames(); syncAgents(); } } catch {}
  }
  return groupFolder(jid, groupNames.get(jid)); // the group's number until the name is known; tidy() fixes it later
}
// Group names are shared in a file, because the copy serving the page may not be the one on WhatsApp.
const NAMES_FILE = path.join(DATA, '.groups.json');
for (const [jid, n] of Object.entries(readJSON(NAMES_FILE) || {})) groupNames.set(jid, n);
const shareNames = () => { try { writeAtomic(NAMES_FILE, JSON.stringify(Object.fromEntries(groupNames))); } catch (e) { log('names:', e.message); } };
// The WhatsApp group behind a folder. Two groups can share a name: then refuse, so nothing goes to the wrong one.
function jidFor(folder) {
  const jids = Object.entries(readJSON(NAMES_FILE) || {}).filter(([jid, n]) => groupFolder(jid, n) === folder).map(([jid]) => jid);
  if (jids.length > 1) throw new UserError('Two WhatsApp groups have this name. Rename one of them first.');
  if (!jids.length && /^\d{10,}(-\d+)?$/.test(folder)) return `${folder}@g.us`; // saved without a name
  if (!jids.length) throw new UserError('This group is not on the linked WhatsApp number.');
  return jids[0];
}
// Each group has its own AI agent, named after it (see replies.js). Made here when a group's name becomes known.
function syncAgents() {
  try { if (replies.syncAgents(Object.fromEntries(groupNames))) log('agents: one per group, updated'); } catch (e) { log('agents:', e.message); }
}
function tidy() {
  if (!isOwner) return;
  shareNames(); syncAgents();
  try {
    const done = tidyGroups(GROUPS, path.join(DATA, 'tidied'), groupNames);
    if (done.length) { seq++; log('group folders named:', done.join('; ')); }
  } catch (e) { log('tidy failed', e.message); }
}

// ---------------- attachments that failed to download: try again later ----------------
const PENDING = path.join(DATA, 'pending-media');
fs.mkdirSync(PENDING, { recursive: true });
const RETRY_MINUTES = [1, 5, 30, 120, 720, 1440]; // wait before each new try, then give up
const pendingFile = (id) => path.join(PENDING, crypto.createHash('sha256').update(id).digest('hex').slice(0, 32) + '.json');
const download = (m) => downloadMediaMessage(m, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage, logger: pino({ level: 'silent' }) });
function queueMedia(id, day, name, m) {
  const msg = Buffer.from(proto.WebMessageInfo.encode(proto.WebMessageInfo.fromObject(m)).finish()).toString('base64');
  writeAtomic(pendingFile(id), JSON.stringify({ id, day, name, msg, tries: 0, next: Date.now() + RETRY_MINUTES[0] * 60000 }));
}
let retrying = false;
async function retryMedia() {
  if (retrying || !isOwner || state.status !== 'connected') return;
  retrying = true;
  try {
    for (const f of fs.readdirSync(PENDING).filter((n) => n.endsWith('.json'))) {
      if (!isOwner || state.status !== 'connected') return;
      const file = path.join(PENDING, f), p = readJSON(file);
      if (!p || p.next > Date.now()) continue;
      try {
        const buf = await download(proto.WebMessageInfo.decode(Buffer.from(p.msg, 'base64')));
        if (!isOwner) return; // another copy took over meanwhile; it will do this one
        const dir = findMessage(GROUPS, p.day, p.id);
        if (dir) { setMediaFile(dir, p.day, p.id, writeMedia(dir, p.name, buf)); seq++; log('attachment saved on retry', p.id); }
        else log('attachment retry: message not found', p.id);
        fs.rmSync(file, { force: true });
      } catch (e) {
        p.tries++;
        if (p.tries >= RETRY_MINUTES.length) { fs.rmSync(file, { force: true }); log('attachment given up', p.id, e.message); }
        else { p.next = Date.now() + RETRY_MINUTES[p.tries] * 60000; writeAtomic(file, JSON.stringify(p)); }
      }
    }
  } catch (e) { log('attachment retry:', e.message); } finally { retrying = false; }
}
setInterval(retryMedia, 30000);

const numberOf = (jid) => {
  if (!jid) return '';
  const user = jid.split('@')[0].split(':')[0];
  return jid.endsWith('@lid') ? `lid:${user}` : user;
};

async function handle(m) {
  const id = `${!!m.key?.fromMe}_${m.key?.remoteJid}_${m.key?.id}`;
  if (seen.has(id) || saving.has(id)) return;
  saving.add(id);
  try { await save(m, id); } finally { saving.delete(id); }
}
async function save(m, id) {
  const jid = m.key?.remoteJid || '';
  if (!jid.endsWith('@g.us')) return;               // groups only
  const c = unwrap(m);
  const d = describe(c);
  if (!d) return;
  const fromMe = !!m.key.fromMe;
  const participant = m.key.participantAlt || m.key.participantPn || m.key.participant || m.participant || '';

  const ts = Number(m.messageTimestamp?.low ?? m.messageTimestamp ?? 0);
  const when = ts ? new Date(ts * 1000) : new Date();
  const group = await groupName(jid);
  const senderNumber = fromMe ? (state.me || '') : numberOf(participant);

  let mediaFile = '';
  if (d.media) {
    const size = Number(d.media.fileLength?.low ?? d.media.fileLength ?? 0);
    const name = `${Math.floor(when.getTime() / 1000)}_${safeName(d.name || `${m.key.id}.${d.ext || 'bin'}`)}`;
    if (size && size > MAX_MEDIA) log('media too big, skipped', id);
    else {
      try { mediaFile = writeMedia(path.join(GROUPS, group), name, await download(m)); }
      catch (e) {
        log('media download failed, will retry', id, e.message);
        try { queueMedia(id, localDay(when), name, m); } catch (e2) { log('could not queue retry', id, e2.message); }
      }
    }
  }

  saveRow(group, when, [
    localStamp(when), m.pushName || (fromMe ? 'You' : ''), senderNumber, fromMe ? 'true' : 'false',
    d.type, d.body, d.media ? 'true' : 'false', mediaFile, d.quoted || '', id,
  ], id);

  replies.onMessage(jid, { id, when: when.getTime(), fromMe, type: d.type, body: d.body, mediaFile, name: m.pushName || (fromMe ? 'You' : ''), group });

  queuePush({ id, chat: group, from_name: m.pushName || '', from_number: senderNumber.startsWith('lid:') ? '' : senderNumber,
    sent_at: when.toISOString(), text: d.body, attachments: [] });
}

// ---------------- AI agents and replies (see replies.js) ----------------
// Read each time, so a key added to settings.json or ai-settings.json works without a restart.
const liveSetting = (k) => process.env[k] || (readJSON(path.join(DATA, 'settings.json')) || {})[k] || (readJSON(path.join(DATA, 'ai-settings.json')) || {})[k] || '';
const IMAGE = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
function chatContext(jid, ids) {
  const group = groupFolder(jid, groupNames.get(jid)), dir = path.join(GROUPS, group), want = new Set(ids);
  const rows = [];
  for (const day of [localDay(new Date(Date.now() - 864e5)), localDay(new Date())]) {
    const file = path.join(dir, `${day}.csv`);
    if (fs.existsSync(file)) rows.push(...parseCsv(fs.readFileSync(file, 'utf8')).slice(1).filter((r) => (r[9] || '').includes(`_${jid}_`)));
  }
  const all = rows.map((r) => ({ time: r[0], name: r[1], fromMe: r[3] === 'true', type: r[4], body: r[5], media: r[7], quoted: r[8], id: r[9] })).sort((a, b) => a.time.localeCompare(b.time));
  const fresh = all.filter((m) => want.has(m.id));
  const images = [];
  for (const m of fresh) {
    const file = m.type === 'image' && m.media && path.join(dir, m.media), type = file && IMAGE[path.extname(file).toLowerCase()];
    if (type && images.length < 3 && fs.existsSync(file) && fs.statSync(file).size < 3.5 * 1024 * 1024) {
      images.push({ type: 'image', source: { type: 'base64', media_type: type, data: fs.readFileSync(file).toString('base64') } });
    }
  }
  return { group, context: all.filter((m) => !want.has(m.id)).slice(-30), fresh, images };
}
// The files of these messages for the transaction checker: pictures and PDFs, within what one request can carry.
function chatFiles(jid, messages) {
  const dir = path.join(GROUPS, groupFolder(jid, groupNames.get(jid))), out = [];
  let room = 16 * 1024 * 1024;
  for (const m of messages) {
    if (!m.media) continue;
    const file = path.join(dir, m.media), ext = path.extname(file).toLowerCase(), type = ext === '.pdf' ? 'application/pdf' : IMAGE[ext];
    if (!type || !fs.existsSync(file)) continue;
    const size = fs.statSync(file).size;
    if (!size || size > (ext === '.pdf' ? 6 : 3.5) * 1024 * 1024 || size > room) continue;
    const bytes = fs.readFileSync(file);
    if (ext === '.pdf' && (bytes.subarray(0, 1024).indexOf('%PDF') < 0 || bytes.includes('/Encrypt'))) continue; // damaged or locked: the AI would refuse the whole request
    room -= size;
    out.push({ id: m.id, block: { type: ext === '.pdf' ? 'document' : 'image', source: { type: 'base64', media_type: type, data: bytes.toString('base64') } } });
  }
  return out;
}
// The last days of a group's chat: a week of text for learning its rules, 3 days with media for the daily reminder.
function chatHistory(jid, days = 7, media = false) {
  const group = groupFolder(jid, groupNames.get(jid)), dir = path.join(GROUPS, group), rows = [];
  for (let i = days - 1; i >= 0; i--) {
    const file = path.join(dir, `${localDay(new Date(Date.now() - i * 864e5))}.csv`);
    if (fs.existsSync(file)) rows.push(...parseCsv(fs.readFileSync(file, 'utf8')).slice(1).filter((r) => (r[9] || '').includes(`_${jid}_`)));
  }
  const messages = rows.map((r) => ({ time: r[0], name: r[1], fromMe: r[3] === 'true', type: r[4], body: (r[5] || '').slice(0, 1500) }))
    .filter((m) => media || m.body.trim()).sort((a, b) => a.time.localeCompare(b.time)).slice(-3000); // small talk is dropped in replies.js, then the newest 400 are read
  return { group, messages };
}
const replies = createReplies({
  data: DATA, log, context: chatContext, history: (jid) => chatHistory(jid), recentChat: (jid) => chatHistory(jid, 3, true), files: chatFiles, tz: TZ,
  mediaFile: (jid, rel) => { const dir = path.join(GROUPS, groupFolder(jid, groupNames.get(jid))), f = path.resolve(dir, rel); return f.startsWith(dir + path.sep) ? f : ''; },
  // test mode (NO_WHATSAPP): the pipeline runs on test messages typed on the page; nothing reaches WhatsApp
  active: () => WA_OFF || (isOwner && state.status === 'connected'),
  dailyLimit: () => Number(liveSetting('AI_DAILY_LIMIT')) || 300,
  ai: () => { const key = liveSetting('CLAUDE_API_KEY'); return key ? claude({ key, model: liveSetting('AI_MODEL') || 'claude-opus-5-6' }) : null; },
  send: async (jid, text, { typingMs, stillOk } = {}) => {
    if (WA_OFF) return testSent(jid, text); // test mode: shown in the chat on the page only
    if (typingMs) { // sent by the app itself: show "typing…" first, like a person
      await sock.sendPresenceUpdate('composing', jid);
      await new Promise((ok) => setTimeout(ok, typingMs));
      await sock.sendPresenceUpdate('paused', jid);
      if (stillOk && !stillOk()) throw new Error('held back'); // a person answered (or AI off) while it was "typing…"
    }
    if (!(await sock.sendMessage(jid, { text }))?.key?.id) throw new Error('not sent');
  },
});

// ---------------- Jarvis: questions spoken on the dashboard (see jarvis.js) ----------------
// Reads today's and yesterday's messages of every group, the agents and what is still open. Answers only.
const jarvisOk = dailyCounter(Number(liveSetting('JARVIS_DAILY_LIMIT')) || 200, () => localDay(new Date()));
function jarvisContext() {
  const names = readJSON(NAMES_FILE) || {};
  const jidOf = new Map(Object.entries(names).map(([jid, n]) => [groupFolder(jid, n), jid]));
  const agents = new Map(replies.agentsView((jid) => groupFolder(jid, names[jid])).filter((a) => a.group).map((a) => [a.group, a]));
  const days = [localDay(new Date(Date.now() - 864e5)), localDay(new Date())];
  const groups = listGroups().map((g) => {
    const rows = [];
    for (const d of days) { const f = path.join(GROUPS, g, `${d}.csv`); if (fs.existsSync(f)) rows.push(...parseCsv(fs.readFileSync(f, 'utf8')).slice(1)); }
    const messages = rows.map((r) => ({ time: r[0] || '', name: r[1], fromMe: r[3] === 'true', type: r[4], body: (r[5] || '').slice(0, 600) }))
      .sort((a, b) => a.time.localeCompare(b.time));
    const jid = jidOf.get(g), a = agents.get(g), open = [];
    if (jid) {
      for (const t of replies.transactions(jid)) if (t.missing?.length) open.push(`${t.kind} ${t.currency || ''} ${t.amount || ''} ${t.party || ''}: missing ${t.missing.join(', ')}`);
      for (const r of replies.records(jid)) if (r.missing) open.push(`${r.summary}: missing ${r.missing}`);
    }
    return { name: g, agent: a ? { name: a.name, on: a.on } : null, messages, open: open.slice(0, 15) };
  }).filter((g) => g.messages.length || g.agent || g.open.length);
  return buildContext({ now: localStamp(new Date()), groups });
}

// ---------------- test mode: messages typed on the page instead of WhatsApp ----------------
// Only with NO_WHATSAPP. A test message goes through exactly what a real one does: saved, then the pipeline.
function testMessage(b) {
  const group = String(b.group || ''), jid = jidFor(group);
  const text = String(b.text || '').trim().slice(0, 4000), name = String(b.name || '').trim().slice(0, 60) || 'Test sender';
  const f = b.file && typeof b.file.data === 'string' ? b.file : null;
  if (!text && !f) throw new UserError('Type a message or attach a file');
  const when = new Date(), id = `false_${jid}_TEST${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
  let type = 'chat', mediaFile = '', body = text;
  if (f) {
    const buf = Buffer.from(f.data, 'base64'), fname = safeName(String(f.name || 'file')).slice(-80) || 'file';
    if (!buf.length || buf.length > MAX_MEDIA) throw new UserError('The file is empty or too big');
    const ext = path.extname(fname).toLowerCase();
    type = ['.jpg', '.jpeg', '.png', '.webp'].includes(ext) ? 'image' : 'document';
    if (type === 'document' && !body) body = fname;
    mediaFile = writeMedia(path.join(GROUPS, group), `${Math.floor(when.getTime() / 1000)}_${fname}`, buf);
  }
  saveRow(group, when, [localStamp(when), name, '', 'false', type, body, f ? 'true' : 'false', mediaFile, '', id], id);
  replies.onMessage(jid, { id, when: when.getTime(), fromMe: false, type, body, mediaFile, name, group });
  log('test message', group, type);
  return { id };
}
function testSent(jid, text) {
  const group = groupFolder(jid, groupNames.get(jid)), when = new Date(), id = `true_${jid}_TEST${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
  saveRow(group, when, [localStamp(when), 'AI (test, not sent)', '', 'true', 'chat', text, 'false', '', '', id], id);
}

async function connect() {
  const my = ++gen;
  const { state: auth, saveCreds } = await useMultiFileAuthState(AUTH);
  let version;
  try { ({ version } = await fetchLatestBaileysVersion()); } catch {}
  sock = makeWASocket({
    auth, version, browser: Browsers.windows('WA Observer'), logger: pino({ level: 'warn' }),
    markOnlineOnConnect: false, syncFullHistory: false, printQRInTerminal: false,
  });
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async (u) => {
    if (my !== gen) return;
    if (u.qr) { state.qr = u.qr; state.status = 'qr'; }
    if (u.connection === 'open') {
      state.status = 'connected'; state.qr = null; state.error = null; state.since = new Date();
      state.me = numberOf(sock.user?.id || '');
      log('connected as', state.me);
      try { const all = await sock.groupFetchAllParticipating(); groupNames.clear(); for (const [jid, g] of Object.entries(all)) g.subject && groupNames.set(jid, g.subject); } catch {}
      tidy();
    }
    if (u.connection === 'close') {
      const code = u.lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        log('logged out from the phone: clearing login, new QR follows');
        fs.rmSync(AUTH, { recursive: true, force: true }); fs.mkdirSync(AUTH, { recursive: true });
        state.status = 'logged_out';
      } else {
        state.status = 'reconnecting'; state.error = String(u.lastDisconnect?.error?.message || code || '');
      }
      log('connection closed, code', code, u.lastDisconnect?.error?.message || '');
      if (!isOwner) return;
      const wait = code === DisconnectReason.connectionReplaced ? 30000 : 3000;
      setTimeout(() => { if (isOwner && my === gen) connect().catch((e) => log('connect failed', e.message)); }, wait);
    }
  });
  sock.ev.on('groups.update', (ups) => { ups.forEach((g) => g.subject && groupNames.set(g.id, g.subject)); if (my === gen) tidy(); });
  sock.ev.on('messages.upsert', async ({ messages }) => {
    if (my !== gen) return;
    for (const m of messages) { try { await handle(m); } catch (e) { log('message error', e.message); } }
  });
  sock.ev.on('messaging-history.set', async ({ messages }) => {
    for (const m of messages || []) { try { await handle(m); } catch {} }
  });
}

// Time of the newest message in a day file: the largest value in its "time" column
// (Dubai local time, "YYYY-MM-DD HH:MM:SS"). Cached until the file changes.
const lastCache = new Map();
function lastMessageAt(file) {
  try {
    const mt = fs.statSync(file).mtimeMs;
    const c = lastCache.get(file);
    if (c && c.mt === mt) return c.last;
    let max = '';
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const m = /^"?(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/.exec(line);
      if (m && m[1] > max) max = m[1];
    }
    const last = max ? new Date(max.replace(' ', 'T') + (TZ === 'Asia/Dubai' ? '+04:00' : 'Z')).toISOString() : null;
    lastCache.set(file, { mt, last });
    return last;
  } catch { return null; }
}

// ---------------- one WhatsApp connection at a time ----------------
// Hostinger can run more than one copy of this app. Two copies on the same login keep
// throwing each other off WhatsApp, so only the copy that holds DATA/.owner connects.
// The other copies only serve the web pages and read the status the owner shares.
const ME_ID = crypto.randomBytes(6).toString('hex');
const OWNER_FILE = path.join(DATA, '.owner');
const STATE_FILE = path.join(DATA, '.state.json');
const CMD_FILE = path.join(DATA, '.device-cmd');
const STALE_MS = 30000;
// The owner touches this file while WhatsApp is connected. Short breaks (restarts, handovers) are normal.
const CONNECTED_FILE = path.join(DATA, '.connected');
const DOWN_AFTER_MS = 5 * 60000, STARTED = Date.now();
function lastConnected() { try { return fs.statSync(CONNECTED_FILE).mtimeMs; } catch { return 0; } }
let isOwner = false, ticking = false;
const claim = () => { const t = OWNER_FILE + '.' + ME_ID; fs.writeFileSync(t, JSON.stringify({ id: ME_ID, pid: process.pid, beat: Date.now() })); fs.renameSync(t, OWNER_FILE); };
function shareState() {
  try { fs.writeFileSync(STATE_FILE + '.' + ME_ID, JSON.stringify({ ...state, seq, lastSavedAt, beat: Date.now() })); fs.renameSync(STATE_FILE + '.' + ME_ID, STATE_FILE); } catch {}
}
function currentState() {
  if (WA_OFF) return { status: 'off', qr: null, me: null, since: null, error: null, seq, lastSavedAt };
  if (isOwner) return { ...state, seq, lastSavedAt };
  const s = readJSON(STATE_FILE);
  if (!s || Date.now() - s.beat > STALE_MS) return { status: 'starting', qr: null, me: null, since: null, error: null, seq: 0, lastSavedAt: null };
  return s;
}
async function ownerTick() {
  if (ticking) return; ticking = true;
  try {
    const o = readJSON(OWNER_FILE);
    if (isOwner) {
      if (o && o.id !== ME_ID && Date.now() - o.beat < STALE_MS) {
        log('another copy took over the WhatsApp connection; this copy stops connecting');
        isOwner = false; gen++; try { sock?.end(undefined); } catch {} sock = null; return;
      }
      claim(); shareState();
      if (state.status === 'connected') fs.writeFileSync(CONNECTED_FILE, '');
      const cmd = readJSON(CMD_FILE);
      if (cmd) { fs.rmSync(CMD_FILE, { force: true }); if (Date.now() - cmd.at < 60000) await deviceAction(cmd.action); }
      return;
    }
    if (o && o.id !== ME_ID && Date.now() - o.beat < STALE_MS) return; // another copy is connected
    if (!o && fs.existsSync(OWNER_FILE)) return; // could not read it this time; look again next tick
    claim();
    await new Promise((r) => setTimeout(r, 1500 + Math.random() * 1500));
    const again = readJSON(OWNER_FILE);
    if (!again || again.id !== ME_ID) return;
    isOwner = true;
    loadSeen(); // the previous copy may have saved messages since this one started
    log('this copy now holds the WhatsApp connection (pid ' + process.pid + ')');
    connect().catch((e) => { state.status = 'error'; state.error = e.message; log('connect failed', e.message); });
  } catch (e) { log('owner check:', e.message); } finally { ticking = false; }
}
function releaseOwner() {
  try { const o = readJSON(OWNER_FILE); if (o && o.id === ME_ID) fs.rmSync(OWNER_FILE, { force: true }); } catch {}
}
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { releaseOwner(); process.exit(0); });

// Device actions from the home page.
//  reconnect: drop the connection and connect again (keeps the login; shows a new QR if not linked)
//  unlink:    log this device out of WhatsApp (it disappears from the phone's Linked devices) and forget the login
//  forget:    forget the saved login here without contacting WhatsApp (use when the phone already removed it)
async function deviceAction(action) {
  const old = sock;
  gen++; // ignore anything the old connection still reports
  if (action === 'unlink' && old) { try { await old.logout(); } catch (e) { log('logout:', e.message); } }
  try { old?.end(undefined); } catch {}
  if (action === 'unlink' || action === 'forget') {
    fs.rmSync(AUTH, { recursive: true, force: true }); fs.mkdirSync(AUTH, { recursive: true });
  }
  Object.assign(state, { status: 'starting', qr: null, me: null, since: null, error: null });
  log('device action:', action);
  setTimeout(() => connect().catch((e) => { state.status = 'error'; state.error = e.message; log('connect failed', e.message); }), 1500);
}

// ---------------- web: auth ----------------
const sign = (v) => crypto.createHmac('sha256', SECRET).update(v).digest('hex');
const makeSession = () => { const exp = String(Date.now() + 7 * 864e5); return `${exp}.${sign(exp)}`; };
const sessionOk = (req) => {
  const m = /(?:^|;\s*)wa_s=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return false;
  const [exp, sig] = decodeURIComponent(m[1]).split('.');
  return !!exp && !!sig && sig.length === 64 && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(sign(exp))) && Number(exp) > Date.now();
};
const tokenOk = (req) => {
  let t = req.headers['x-api-token'] || '';
  if (!t && /^Bearer /i.test(req.headers.authorization || '')) t = req.headers.authorization.slice(7).trim();
  return !!API_TOKEN && t.length === API_TOKEN.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(API_TOKEN));
};
const limiter = loginLimiter(path.join(DATA, '.login-fails.json'));

const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(body)); };
const page = (res, file) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'" });
  res.end(fs.readFileSync(path.join(HERE, 'public', file)));
};
const readJson = async (req, max = 1e5) => {
  const parts = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw new UserError('That is too long'); parts.push(c); }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')) || {}; } catch { throw new UserError('Bad request'); }
};
const readBody = (req) => new Promise((ok) => { let b = ''; req.on('data', (d) => { b += d; if (b.length > 1e4) req.destroy(); }); req.on('end', () => ok(b)); });
// Instrument Serif (SIL Open Font License), served from here because the page's security rules allow no outside fonts.
const FONTS = {
  '/fonts/instrument-serif.woff2': path.join(HERE, 'public', 'fonts', 'instrument-serif.woff2'),
  '/fonts/instrument-serif-italic.woff2': path.join(HERE, 'public', 'fonts', 'instrument-serif-italic.woff2'),
};
const SCRIPTS = {
  '/fx.js': path.join(HERE, 'public', 'fx.js'),
};
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.pdf': 'application/pdf' };

// ---------------- web: routes ----------------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts.some((p) => p === '..' || p === '.' || /[\\/\0]/.test(p))) return json(res, 400, { error: 'Bad path' });
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

    if (url.pathname === '/health') { const st = currentState(); return json(res, 200, { ok: true, whatsapp: st.status, last_message_saved: st.lastSavedAt }); }

    // For an uptime monitor: 503 once WhatsApp has been disconnected for 5 minutes.
    if (url.pathname === '/health/whatsapp') {
      const last = lastConnected();
      const ok = Date.now() - (last || STARTED) < DOWN_AFTER_MS;
      return json(res, ok ? 200 : 503, { ok, whatsapp: currentState().status, last_connected: last ? new Date(last).toISOString() : null });
    }

    if (url.pathname === '/login' && req.method === 'POST') {
      const pw = new URLSearchParams(await readBody(req)).get('password') || '';
      // checked after the body has arrived, so many tries at once can't slip past the count
      if (limiter.blocked(ip)) { res.writeHead(302, { Location: '/?wait=1' }); return res.end(); }
      const ok = PASSWORD && pw.length === PASSWORD.length && crypto.timingSafeEqual(Buffer.from(pw), Buffer.from(PASSWORD));
      if (ok) {
        limiter.ok(ip);
        res.writeHead(302, { Location: '/', 'Set-Cookie': `wa_s=${encodeURIComponent(makeSession())}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800` });
      } else {
        limiter.fail(ip);
        res.writeHead(302, { Location: '/?wrong=1' });
      }
      return res.end();
    }
    if (url.pathname === '/logout') { res.writeHead(302, { Location: '/', 'Set-Cookie': 'wa_s=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax' }); return res.end(); }

    const loggedIn = sessionOk(req);
    if (url.pathname === '/') return page(res, loggedIn ? 'home.html' : 'login.html');
    // the page's shared effects script (no secrets in it)
    const asset = SCRIPTS[url.pathname];
    if (asset) {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
      return fs.createReadStream(asset).pipe(res);
    }
    const font = FONTS[url.pathname];
    if (font) {
      res.writeHead(200, { 'Content-Type': 'font/woff2', 'Cache-Control': 'public, max-age=604800', 'X-Content-Type-Options': 'nosniff' });
      return fs.createReadStream(font).pipe(res);
    }

    // device actions: signed-in users only (not the app token), POST with a same-site header
    const act = /^\/api\/device\/(reconnect|unlink|forget)$/.exec(url.pathname);
    if (act) {
      if (req.method !== 'POST') return json(res, 405, { error: 'Use POST' });
      if (!loggedIn || req.headers['x-wa-action'] !== '1') return json(res, 401, { error: 'Sign in first' });
      if (WA_OFF) return json(res, 409, { error: 'WhatsApp is turned off on this server' });
      if (isOwner) await deviceAction(act[1]);
      else fs.writeFileSync(CMD_FILE, JSON.stringify({ action: act[1], at: Date.now() }));
      return json(res, 200, { ok: true, action: act[1] });
    }

    // destinations (other apps that receive transactions) and test messages: signed-in users only
    const dest = /^\/api\/(destinations|destinations\/delete|destinations\/check|destinations\/preview|destinations\/again|test-message)$/.exec(url.pathname)?.[1];
    if (dest) {
      if (!loggedIn) return json(res, 401, { error: 'Sign in first' });
      const D = replies.destinations;
      try {
        if (req.method === 'GET' && dest === 'destinations') {
          const page = D.log({ before: url.searchParams.get('before') || '', limit: Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 30)), dest: url.searchParams.get('dest') || '',
            status: url.searchParams.get('status') || '', q: (url.searchParams.get('q') || '').slice(0, 100) });
          if (url.searchParams.has('before')) return json(res, 200, { log: page.items, next: page.next });   // "Show older": just the next page
          const names = readJSON(NAMES_FILE) || {};
          return json(res, 200, { list: D.list(), log: page.items, next: page.next, counts: page.counts, states: page.states, found: page.found, test: WA_OFF,
            groups: Object.entries(names).map(([jid, n]) => ({ jid, group: groupFolder(jid, n) })).sort((a, b) => a.group.localeCompare(b.group)) });
        }
        if (req.method !== 'POST' || req.headers['x-wa-action'] !== '1') return json(res, 405, { error: 'Use POST' });
        if (dest === 'test-message') {
          if (!WA_OFF) throw new UserError('Test messages work only when WhatsApp is off (test mode)');
          return json(res, 200, testMessage(await readJson(req, 16e6)));
        }
        const b = await readJson(req);
        if (dest === 'destinations') return json(res, 200, D.save(b));
        if (dest === 'destinations/delete') { D.remove(String(b.id || '')); return json(res, 200, { ok: true }); }
        if (dest === 'destinations/check') return json(res, 200, { results: await D.check(String(b.id || '')) });
        if (dest === 'destinations/again') { D.again(String(b.key || '')); return json(res, 200, { ok: true }); }
        if (dest === 'destinations/preview') {
          const d = D.list().find((x) => x.id === b.id);
          if (!d) throw new UserError('This destination no longer exists');
          const jid = d.groups[0], tx = jid && replies.transactions(jid)[0];
          if (!tx) throw new UserError('No transaction yet in the linked group to try it on');
          return json(res, 200, { tx, ...(await D.preview(d.id, { ...tx, jid })) });
        }
      } catch (e) {
        if (e instanceof UserError || e instanceof DestError) return json(res, 400, { error: e.message });
        throw e;
      }
    }

    // MCP connectors (apps that give the agent tools): signed-in users only
    const mcp = /^\/api\/(mcp|mcp\/delete|mcp\/check)$/.exec(url.pathname)?.[1];
    if (mcp) {
      if (!loggedIn) return json(res, 401, { error: 'Sign in first' });
      const M = replies.connectors;
      try {
        if (req.method === 'GET' && mcp === 'mcp') {
          const names = readJSON(NAMES_FILE) || {};
          return json(res, 200, { list: M.list(), log: M.log({ limit: 50, connector: url.searchParams.get('connector') || '' }),
            groups: Object.entries(names).map(([jid, n]) => ({ jid, group: groupFolder(jid, n) })).sort((a, b) => a.group.localeCompare(b.group)) });
        }
        if (req.method !== 'POST' || req.headers['x-wa-action'] !== '1') return json(res, 405, { error: 'Use POST' });
        const b = await readJson(req);
        if (mcp === 'mcp') return json(res, 200, M.save(b));
        if (mcp === 'mcp/delete') { M.remove(String(b.id || '')); return json(res, 200, { ok: true }); }
        if (mcp === 'mcp/check') return json(res, 200, { tools: await M.check(String(b.id || '')) });
      } catch (e) {
        if (e instanceof UserError || e instanceof McpError) return json(res, 400, { error: e.message });
        throw e;
      }
    }

    // Jarvis: a spoken question from the dashboard, answered from the data here. Signed-in users only; it never sends anything.
    if (url.pathname === '/api/jarvis') {
      if (!loggedIn) return json(res, 401, { error: 'Sign in first' });
      if (req.method !== 'POST' || req.headers['x-wa-action'] !== '1') return json(res, 405, { error: 'Use POST' });
      const b = await readJson(req);
      const question = String(b.question || '').replace(/\s+/g, ' ').trim().slice(0, JARVIS_MAX_QUESTION);
      if (!question) return json(res, 400, { error: 'Ask a question first' });
      const key = liveSetting('CLAUDE_API_KEY');
      if (!key) return json(res, 400, { error: 'No Claude key on this server yet' });
      if (!jarvisOk()) return json(res, 429, { error: 'Jarvis has answered enough questions for today' });
      try {
        const text = await askJarvis({ key, model: liveSetting('AI_MODEL') || 'claude-opus-5-6', question, context: jarvisContext(), history: b.history });
        const { say, open } = parseOpen(text, listGroups()); // "open that group" comes back as a group (and message) to show
        return json(res, 200, { answer: say || 'Done.', open });
      }
      catch (e) { log('jarvis:', e.message); return json(res, 502, { error: 'Jarvis could not answer right now' }); }
    }

    // agents, group AI settings and typed replies: signed-in users only (not the app token)
    const ai = /^\/api\/(agents|agents\/delete|group|learn|reply|journeys|transactions|records)$/.exec(url.pathname)?.[1];
    if (ai) {
      if (!loggedIn) return json(res, 401, { error: 'Sign in first' });
      try {
        if (req.method === 'GET') {
          if (ai === 'agents') {
            const names = readJSON(NAMES_FILE) || {};
            return json(res, 200, { agents: replies.agentsView((jid) => groupFolder(jid, names[jid])), hasKey: !!liveSetting('CLAUDE_API_KEY') });
          }
          if (ai === 'transactions') return json(res, 200, { list: replies.transactions(jidFor(url.searchParams.get('group'))) });
          if (ai === 'records') return json(res, 200, { list: replies.records(jidFor(url.searchParams.get('group'))) });
          if (ai === 'journeys') return json(res, 200, replies.journeys());
          if (ai === 'group') { const jid = jidFor(url.searchParams.get('group')); return json(res, 200, { ...replies.settings(jid), status: replies.status(jid) }); }
          const st = ai === 'reply' && replies.replyStatus(url.searchParams.get('id') || '');
          return st ? json(res, 200, st) : json(res, 404, { error: 'Not found' });
        }
        if (req.method !== 'POST' || req.headers['x-wa-action'] !== '1') return json(res, 405, { error: 'Use POST' });
        const b = await readJson(req, ai === 'agents' ? 2e6 : 1e5); // an agent can bring its reference lists (CSV)
        if (ai === 'agents') return json(res, 200, replies.saveAgent(b));
        if (ai === 'agents/delete') { replies.deleteAgent(String(b.id || '')); return json(res, 200, { ok: true }); }
        if (ai === 'group') return json(res, 200, replies.saveGroup(jidFor(b.group), b));
        if (ai === 'transactions') {
          if (!replies.markTransaction(jidFor(b.group), String(b.id || ''), b.action)) throw new UserError('This transaction is no longer on the list');
          return json(res, 200, { ok: true });
        }
        if (ai === 'records') {
          if (!replies.markRecord(jidFor(b.group), String(b.id || ''), b.action)) throw new UserError('This record is no longer on the list');
          return json(res, 200, { ok: true });
        }
        if (ai === 'learn') return json(res, 200, await replies.learn(jidFor(b.group)));
        if (currentState().status !== 'connected') throw new UserError('WhatsApp is not connected');
        return json(res, 200, { id: replies.queueReply(jidFor(b.group), b.text) });
      } catch (e) {
        if (e instanceof UserError) return json(res, 400, { error: e.message });
        throw e;
      }
    }

    if (!loggedIn && !tokenOk(req)) return json(res, 401, { error: 'Missing or wrong token' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Only GET is allowed' });

    // live status for the home page
    if (url.pathname === '/api/state') {
      const st = currentState();
      const qr = st.status === 'qr' && st.qr ? await QRCode.toDataURL(st.qr, { margin: 1, width: 280 }) : null;
      return json(res, 200, { status: st.status, qr, me: st.me, since: st.since, seq: st.seq, lastSavedAt: st.lastSavedAt, error: st.error });
    }

    if (parts[0] !== 'groups') return json(res, 404, { error: 'Not found' });
    if (parts.length === 1) {
      // newest activity first: the last time anything was written to the group's newest day file
      const list = listGroups().map((g) => {
        const d = datesFor(g); const latest = d[d.length - 1] || null;
        const last = latest ? lastMessageAt(path.join(GROUPS, g, latest + '.csv')) : null;
        return { group: g, dates: d, latest, last_message_at: last };
      });
      list.sort((x, y) => (y.last_message_at || '').localeCompare(x.last_message_at || '') || x.group.localeCompare(y.group));
      return json(res, 200, list);
    }
    const g = parts[1];
    if (!listGroups().includes(g)) return json(res, 404, { error: 'Group not found' });
    const gdir = path.join(GROUPS, g);
    if (parts.length === 2) {
      const md = path.join(gdir, 'media');
      return json(res, 200, { group: g, dates: datesFor(g), media: fs.existsSync(md) ? fs.readdirSync(md) : [] });
    }
    if (parts.length === 3) {
      const name = parts[2] === 'today.csv' ? `${localDay(new Date())}.csv` : parts[2];
      const file = path.join(gdir, name);
      if (!/^\d{4}-\d{2}-\d{2}\.csv$/.test(name) || !fs.existsSync(file)) return json(res, 404, { error: 'No messages for that day' });
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': `inline; filename="${encodeURIComponent(g)}_${name}"` });
      return fs.createReadStream(file).pipe(res);
    }
    if (parts.length === 4 && parts[2] === 'media') {
      const file = path.join(gdir, 'media', parts[3]);
      if (!fs.existsSync(file)) return json(res, 404, { error: 'Not found' });
      const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      const inline = /^(image|audio|video)\/|^application\/pdf$/.test(type);
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': fs.statSync(file).size, 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox", 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${encodeURIComponent(parts[3])}"` });
      return fs.createReadStream(file).pipe(res);
    }
    return json(res, 404, { error: 'Not found' });
  } catch (e) {
    log('http error', e.message);
    if (!res.headersSent) json(res, 500, { error: 'Server error' });
  }
});

loadSeen();
server.listen(PORT, () => log(`web on port ${PORT}, data in ${DATA}`));
if (!WA_OFF) {
  ownerTick(); setInterval(ownerTick, 5000);
  // while not connected only flush() runs: a paced message that falls due then is dropped, not sent late after reconnecting
  setInterval(() => { (isOwner && state.status === 'connected' ? replies.tick() : replies.flush()).catch((e) => log('replies:', e.message)); }, 1500);
} else {
  // test mode: the pipeline runs on test messages from the page; replies are only shown there
  let busy = false;
  setInterval(() => { if (busy) return; busy = true; replies.tick().catch((e) => log('replies:', e.message)).finally(() => { busy = false; }); }, 1500);
}
