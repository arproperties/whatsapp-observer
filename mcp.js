// MCP connectors: other apps (e.g. the procurement app) that give the agent tools through the standard Model Context
// Protocol. Each connector is set up on the page: name, the app's MCP address, the header and key it checks, and the
// groups it serves. WA Observer is the MCP client (Streamable HTTP). It lists the app's tools and hands them to the
// agent, then makes each call itself, so every call is in the log. A call that changes something (not marked read-only
// by the app) is never made twice with the same input within a day: the earlier answer is given back instead.
// This is separate from Send to apps (destinations.js) and changes nothing there.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { writeAtomic } from './lib.js';

export const MCP_LIMITS = { name: 40, url: 500, header: 60, secret: 500, tools: 100 };
const KEEP = 500;                 // calls kept in the log
const SAME_MS = 24 * 3600000;     // a changing call with the same input is not made again within this time
const CALL_MS = 60000;            // one tool call
const RESULT = 20000;             // characters of a tool's answer the agent sees

export class McpError extends Error {}

const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex').slice(0, 32);
const short = (s, n = 2000) => (String(s).length > n ? String(s).slice(0, n) + '…' : String(s));
// the same input in any key order is the same call
const stable = (v) => (Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])])) : v);
// Claude's tool names: letters, numbers, _ and -, at most 64. The app's name comes first, so two apps can share a tool name.
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'app';
export const toolName = (app, tool) => `${slug(app).slice(0, 20)}__${String(tool).replace(/[^A-Za-z0-9_-]/g, '_')}`.slice(0, 64);

// What the app answered, as text for the agent: text parts as they are, structured content as JSON, other parts named.
export function resultText(r) {
  const parts = (r?.content || []).map((c) => (c.type === 'text' ? c.text : c.type === 'resource' && c.resource?.text ? c.resource.text : `(${c.type})`));
  if (!parts.length && r?.structuredContent) parts.push(JSON.stringify(r.structuredContent));
  return short(parts.join('\n') || (r?.isError ? 'The app gave an error without a message' : 'Done, no message from the app'), RESULT);
}

async function defaultConnect({ url, headers }) {
  const client = new Client({ name: 'wa-observer', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  return client;
}

export function createConnectors({ data, log = () => {}, connect = defaultConnect }) {
  const F = { list: path.join(data, 'mcp.json'), calls: path.join(data, 'mcp-calls.json') };
  // a damaged file is never written over
  const read = (f, empty) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return empty; throw e; } };
  const save = (f, v) => writeAtomic(f, JSON.stringify(v, null, 1));
  const all = () => read(F.list, []);
  const calls = () => read(F.calls, []);

  // the page never gets a key back, only whether one is set
  const view = ({ secret, ...c }) => ({ ...c, hasSecret: !!secret });
  const list = () => all().map(view);

  function clean(b, old) {
    const text = (v, max, what) => { const s = typeof v === 'string' ? v.trim() : ''; if (s.length > max) throw new McpError(`${what} is too long (at most ${max} characters)`); return s; };
    const name = text(b.name, MCP_LIMITS.name, 'Name');
    if (!name) throw new McpError('Give the connector a name');
    const url = text(b.url, MCP_LIMITS.url, 'MCP address');
    let u; try { u = new URL(url); } catch { throw new McpError('The MCP address is not a web address'); }
    if (!/^https?:$/.test(u.protocol)) throw new McpError('The MCP address must start with https://');
    const header = text(b.header, MCP_LIMITS.header, 'Header name') || 'X-Api-Key';
    if (!/^[A-Za-z0-9-]+$/.test(header)) throw new McpError('The header name can only have letters, numbers and dashes');
    const same = old && old.url === url && old.header === header;
    return {
      id: old?.id || crypto.randomBytes(6).toString('hex'), name, on: b.on === true, url, header,
      secret: text(b.secret, MCP_LIMITS.secret, 'Key') || old?.secret || '',
      groups: (Array.isArray(b.groups) ? b.groups : []).filter((g) => typeof g === 'string' && g.endsWith('@g.us')).slice(0, 50),
      // tools switched off on the page, by the app's own tool name
      off: (Array.isArray(b.off) ? b.off : old?.off || []).filter((t) => typeof t === 'string').slice(0, MCP_LIMITS.tools),
      tools: same ? old.tools || [] : [], checkedAt: same ? old.checkedAt || 0 : 0, updatedAt: Date.now(),
    };
  }
  function saveConnector(b) {
    const l = all(), old = b.id && l.find((c) => c.id === b.id);
    if (b.id && !old) throw new McpError('This connector no longer exists');
    const c = clean(b, old);
    if (l.some((x) => x.id !== c.id && slug(x.name).slice(0, 20) === slug(c.name).slice(0, 20))) throw new McpError('Another connector has nearly the same name. Choose a different one.');
    save(F.list, old ? l.map((x) => (x.id === c.id ? c : x)) : [...l, c]);
    drop(c.id);
    return view(c);
  }
  function remove(id) { save(F.list, all().filter((c) => c.id !== id)); drop(id); }

  // one open connection per connector, made again after a change or a failure
  const open = new Map();
  const sig = (c) => hash(`${c.url}|${c.header}|${c.secret}`);
  function drop(id) { const o = open.get(id); open.delete(id); o?.client.then((x) => x.close()).catch(() => {}); }
  function clientOf(c) {
    const o = open.get(c.id);
    if (o && o.sig === sig(c)) return o.client;
    if (o) drop(c.id);
    const client = connect({ url: c.url, headers: { ...(c.secret ? { [c.header]: c.secret } : {}), 'User-Agent': 'WA-Observer' } });
    open.set(c.id, { sig: sig(c), client });
    client.catch(() => { if (open.get(c.id)?.client === client) open.delete(c.id); });
    return client;
  }
  // a dropped connection is made once more before giving up
  async function withClient(c, fn) {
    try { return await fn(await clientOf(c)); }
    catch (e) { if (e instanceof McpError) throw e; drop(c.id); return fn(await clientOf(c)); }
  }
  const explain = (e) => {
    const m = String(e?.message || e);
    if (/401|403|unauthori[sz]ed|forbidden/i.test(m)) return 'The app did not accept the key';
    if (/ECONNREFUSED|ENOTFOUND|fetch failed|EAI_AGAIN|timed? ?out|abort/i.test(m)) return 'Could not reach the app';
    return short(`The app answered with an error: ${m}`, 300);
  };

  // Connect and read the app's tools. Saved with the connector, so the agent does not list them on every message.
  async function check(id) {
    const c = all().find((x) => x.id === id);
    if (!c) throw new McpError('This connector no longer exists');
    let got;
    try { got = await withClient(c, (client) => client.listTools(undefined, { timeout: CALL_MS })); }
    catch (e) { log('mcp check failed', c.name, e.message); throw new McpError(explain(e)); }
    const tools = (got.tools || []).slice(0, MCP_LIMITS.tools).map((t) => ({
      name: String(t.name), title: String(t.title || t.annotations?.title || ''), description: short(t.description || '', 1000),
      inputSchema: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} },
      readOnly: t.annotations?.readOnlyHint === true,
    }));
    save(F.list, all().map((x) => (x.id === id ? { ...x, tools, checkedAt: Date.now() } : x)));
    return tools;
  }

  // The tools the agent gets in this group: connectors that are on, with the tools not switched off.
  const linked = (jid) => all().filter((c) => c.on && c.groups.includes(jid) && c.tools?.length);
  function toolsFor(jid) {
    return linked(jid).flatMap((c) => c.tools.filter((t) => !(c.off || []).includes(t.name)).map((t) => ({
      name: toolName(c.name, t.name),
      description: `[${c.name}${t.readOnly ? '' : ', changes data'}] ${t.title ? t.title + ': ' : ''}${t.description}`.slice(0, 1200),
      input_schema: { type: 'object', ...t.inputSchema },
    })));
  }
  const addCall = (entry) => { const l = calls(); l.push(entry); save(F.calls, l.slice(-KEEP)); };

  // One call the agent asked for. Always answers (never throws), so the agent can tell the group what happened.
  async function call(jid, name, input, { group = '' } = {}) {
    const c = linked(jid).find((x) => x.tools.some((t) => toolName(x.name, t.name) === name && !(x.off || []).includes(t.name)));
    const tool = c?.tools.find((t) => toolName(c.name, t.name) === name);
    if (!tool) return { text: 'This tool is not available in this group.', isError: true };
    const args = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const key = hash(`${c.id}|${tool.name}|${JSON.stringify(stable(args))}`), at = Date.now();
    const entry = { id: crypto.randomBytes(6).toString('hex'), at, jid, group, connector: c.name, connectorId: c.id, tool: tool.name, readOnly: tool.readOnly, input: short(JSON.stringify(args), 4000), key };
    if (!tool.readOnly) {
      const before = calls().findLast((x) => x.key === key && (x.ok || x.unsure) && at - x.at < SAME_MS);
      if (before?.unsure) {
        addCall({ ...entry, ok: false, repeat: true, result: before.result, ms: 0 });
        return { text: 'Not done again: the same call was made before and it is not known whether it went through. Tell the group to check in the app.', isError: true };
      }
      if (before) {
        addCall({ ...entry, ok: true, repeat: true, result: before.result, ms: 0 });
        return { text: `Not done again: this exact call was already made at ${new Date(before.at).toISOString()}. The app answered then:\n${before.result}` };
      }
    }
    try {
      const r = await withClient(c, (client) => client.callTool({ name: tool.name, arguments: args }, undefined, { timeout: CALL_MS }));
      const text = resultText(r);
      addCall({ ...entry, ok: !r.isError, result: short(text), ms: Date.now() - at });
      return { text, isError: !!r.isError };
    } catch (e) {
      log('mcp call failed', c.name, tool.name, e.message);
      const why = explain(e);
      // not known whether a changing call arrived: it counts as made, so it is not repeated by itself
      addCall({ ...entry, ok: false, unsure: !tool.readOnly, result: why, ms: Date.now() - at });
      return { text: `${why}.${tool.readOnly ? '' : ' It is not known whether it was done: tell the group to check in the app, and do not try again.'}`, isError: true };
    }
  }

  // the tools for one group, ready for the AI call; null when the group has none
  function forGroup(jid, group) {
    const list = toolsFor(jid);
    if (!list.length) return null;
    const used = [];
    return { list, used, call: async (name, input) => { const r = await call(jid, name, input, { group }); used.push({ name, ok: !r.isError }); return r; } };
  }

  const log_ = ({ limit = 50, connector = '' } = {}) => calls().filter((x) => !connector || x.connectorId === connector).slice(-limit).reverse().map(({ key, ...x }) => x);
  const close = () => { for (const id of [...open.keys()]) drop(id); };
  return { list, save: saveConnector, remove, check, linked, toolsFor, call, forGroup, log: log_, close };
}
