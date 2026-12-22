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
import makeWASocket, { useMultiFileAuthState, DisconnectReason, downloadMediaMessage, fetchLatestBaileysVersion, Browsers } from 'baileys';
import pino from 'pino';
import QRCode from 'qrcode';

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
const PORT = Number(process.env.PORT || 3000);
const MAX_MEDIA = 25 * 1024 * 1024;
const CSV_HEADER = ['time', 'sender_name', 'sender_number', 'from_me', 'type', 'body', 'has_media', 'media_file', 'quoted_message_id', 'message_id'];

fs.mkdirSync(GROUPS, { recursive: true });
fs.mkdirSync(AUTH, { recursive: true });
const LOG_FILE = path.join(DATA, 'observer.log');
const log = (...a) => {
  const line = `${new Date().toISOString()} ${a.join(' ')}`;
  console.log(line);
  try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch {}
};

// ---------------- storage ----------------
const IDS_FILE = path.join(DATA, '.ids');
const seen = new Set(fs.existsSync(IDS_FILE) ? fs.readFileSync(IDS_FILE, 'utf8').split('\n').filter(Boolean) : []);
let seq = 0;            // bumps on every saved message, the viewer polls it
let lastSavedAt = null;

const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const timeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const localDay = (d) => dayFmt.format(d);
const localStamp = (d) => `${localDay(d)} ${timeFmt.format(d)}`;

const safeName = (s) => (String(s || '').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').replace(/^[ .]+|[ .]+$/g, '') || '_').slice(0, 120);
const csvLine = (row) => row.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',') + '\n';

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
  if (groupNames.has(jid)) return groupNames.get(jid);
  try { const md = await sock.groupMetadata(jid); groupNames.set(jid, md.subject); return md.subject; } catch { return jid.split('@')[0]; }
}

const numberOf = (jid) => {
  if (!jid) return '';
  const user = jid.split('@')[0].split(':')[0];
  return jid.endsWith('@lid') ? `lid:${user}` : user;
};

async function handle(m) {
  const jid = m.key?.remoteJid || '';
  if (!jid.endsWith('@g.us')) return;               // groups only
  const c = unwrap(m);
  const d = describe(c);
  if (!d) return;
  const fromMe = !!m.key.fromMe;
  const participant = m.key.participantAlt || m.key.participantPn || m.key.participant || m.participant || '';
  const id = `${fromMe}_${jid}_${m.key.id}`;
  if (seen.has(id)) return;

  const ts = Number(m.messageTimestamp?.low ?? m.messageTimestamp ?? 0);
  const when = ts ? new Date(ts * 1000) : new Date();
  const group = safeName(await groupName(jid));
  const senderNumber = fromMe ? (state.me || '') : numberOf(participant);

  let mediaFile = '';
  if (d.media) {
    try {
      const size = Number(d.media.fileLength?.low ?? d.media.fileLength ?? 0);
      if (size && size > MAX_MEDIA) log('media too big, skipped', id);
      else {
        const buf = await downloadMediaMessage(m, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage, logger: pino({ level: 'silent' }) });
        const mdir = path.join(GROUPS, group, 'media');
        fs.mkdirSync(mdir, { recursive: true });
        let name = `${Math.floor(when.getTime() / 1000)}_${safeName(d.name || `${m.key.id}.${d.ext || 'bin'}`)}`;
        let n = 1; const base = name;
        while (fs.existsSync(path.join(mdir, name))) name = base.replace(/(\.[^.]*)?$/, `_${++n}$1`);
        fs.writeFileSync(path.join(mdir, name), buf);
        mediaFile = `media/${name}`;
      }
    } catch (e) { log('media download failed', id, e.message); }
  }

  saveRow(group, when, [
    localStamp(when), m.pushName || (fromMe ? 'You' : ''), senderNumber, fromMe ? 'true' : 'false',
    d.type, d.body, d.media ? 'true' : 'false', mediaFile, d.quoted || '', id,
  ], id);

  queuePush({ id, chat: group, from_name: m.pushName || '', from_number: senderNumber.startsWith('lid:') ? '' : senderNumber,
    sent_at: when.toISOString(), text: d.body, attachments: [] });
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
      try { const all = await sock.groupFetchAllParticipating(); for (const [jid, g] of Object.entries(all)) groupNames.set(jid, g.subject); } catch {}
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
  sock.ev.on('groups.update', (ups) => ups.forEach((g) => g.subject && groupNames.set(g.id, g.subject)));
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
let isOwner = false, ticking = false;
const readJSON = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const claim = () => { const t = OWNER_FILE + '.' + ME_ID; fs.writeFileSync(t, JSON.stringify({ id: ME_ID, pid: process.pid, beat: Date.now() })); fs.renameSync(t, OWNER_FILE); };
function shareState() {
  try { fs.writeFileSync(STATE_FILE + '.' + ME_ID, JSON.stringify({ ...state, seq, lastSavedAt, beat: Date.now() })); fs.renameSync(STATE_FILE + '.' + ME_ID, STATE_FILE); } catch {}
}
function currentState() {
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
const fails = new Map(); // ip -> [count, until]

const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(body)); };
const page = (res, file) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'" });
  res.end(fs.readFileSync(path.join(HERE, 'public', file)));
};
const readBody = (req) => new Promise((ok) => { let b = ''; req.on('data', (d) => { b += d; if (b.length > 1e4) req.destroy(); }); req.on('end', () => ok(b)); });
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.pdf': 'application/pdf' };

// ---------------- web: routes ----------------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts.some((p) => p === '..' || p === '.' || /[\\/\0]/.test(p))) return json(res, 400, { error: 'Bad path' });
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

    if (url.pathname === '/health') { const st = currentState(); return json(res, 200, { ok: true, whatsapp: st.status, last_message_saved: st.lastSavedAt }); }

    if (url.pathname === '/login' && req.method === 'POST') {
      const f = fails.get(ip);
      if (f && f[0] >= 5 && f[1] > Date.now()) { res.writeHead(302, { Location: '/?wait=1' }); return res.end(); }
      const pw = new URLSearchParams(await readBody(req)).get('password') || '';
      const ok = PASSWORD && pw.length === PASSWORD.length && crypto.timingSafeEqual(Buffer.from(pw), Buffer.from(PASSWORD));
      if (ok) {
        fails.delete(ip);
        res.writeHead(302, { Location: '/', 'Set-Cookie': `wa_s=${encodeURIComponent(makeSession())}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800` });
      } else {
        const c = (f && f[1] > Date.now() ? f[0] : 0) + 1;
        fails.set(ip, [c, Date.now() + 10 * 60000]);
        res.writeHead(302, { Location: '/?wrong=1' });
      }
      return res.end();
    }
    if (url.pathname === '/logout') { res.writeHead(302, { Location: '/', 'Set-Cookie': 'wa_s=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax' }); return res.end(); }

    const loggedIn = sessionOk(req);
    if (url.pathname === '/') return page(res, loggedIn ? 'home.html' : 'login.html');

    // device actions: signed-in users only (not the app token), POST with a same-site header
    const act = /^\/api\/device\/(reconnect|unlink|forget)$/.exec(url.pathname);
    if (act) {
      if (req.method !== 'POST') return json(res, 405, { error: 'Use POST' });
      if (!loggedIn || req.headers['x-wa-action'] !== '1') return json(res, 401, { error: 'Sign in first' });
      if (isOwner) await deviceAction(act[1]);
      else fs.writeFileSync(CMD_FILE, JSON.stringify({ action: act[1], at: Date.now() }));
      return json(res, 200, { ok: true, action: act[1] });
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

server.listen(PORT, () => log(`web on port ${PORT}, data in ${DATA}`));
if (!process.env.NO_WHATSAPP) { ownerTick(); setInterval(ownerTick, 5000); }
