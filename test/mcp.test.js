import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createConnectors, toolName, resultText } from '../mcp.js';

const JID = '123@g.us', KEY = 's3cret';

// A real MCP server, like the procurement app's: checks its own key header, one look-up tool and one that changes data.
async function app() {
  const hits = { get_po: 0, approve_po: 0 };
  const make = () => {
    const s = new McpServer({ name: 'procurement', version: '1.0.0' });
    s.registerTool('get_po', { description: 'Read a PO', inputSchema: { po: z.string() }, annotations: { readOnlyHint: true } },
      async ({ po }) => { hits.get_po++; return { content: [{ type: 'text', text: `${po}: waiting for approval, AED 3,400` }] }; });
    s.registerTool('approve_po', { description: 'Approve a PO', inputSchema: { po: z.string(), by: z.string() } },
      async ({ po, by }) => { hits.approve_po++; return { content: [{ type: 'text', text: `${po} approved by ${by}` }] }; });
    return s;
  };
  const server = http.createServer(async (req, res) => {
    if (req.headers['x-procurement-key'] !== KEY) { res.writeHead(401).end('no'); return; }
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => t.close());
    await make().connect(t);
    let body = ''; for await (const c of req) body += c;
    await t.handleRequest(req, res, body ? JSON.parse(body) : undefined);
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, hits, close: () => { server.closeAllConnections(); server.close(); } };
}
const opened = [];
test.afterEach(() => { for (const m of opened.splice(0)) m.close(); });
function setup(url, extra = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-'));
  const m = createConnectors({ data });
  opened.push(m);
  const c = m.save({ name: 'Procurement', on: true, url, header: 'X-Procurement-Key', secret: KEY, groups: [JID], ...extra });
  return { m, c, data };
}

test('tool names carry the app name and fit what Claude accepts', () => {
  assert.equal(toolName('Procurement App', 'approve_po'), 'procurement_app__approve_po');
  assert.match(toolName('x'.repeat(80), 'a.b/c'), /^[a-z0-9_-]{1,64}$/);
  assert.equal(resultText({ content: [{ type: 'text', text: 'ok' }, { type: 'image' }] }), 'ok\n(image)');
});

test('the key is never shown on the page, and stays when the box is left empty', () => {
  const { m, c } = setup('https://app.test/mcp');
  assert.equal(c.secret, undefined); assert.equal(c.hasSecret, true);
  const again = m.save({ ...c, secret: '' });
  assert.equal(again.hasSecret, true);
  assert.throws(() => m.save({ name: 'x', url: 'ftp://a' }), /https/);
  assert.throws(() => m.save({ name: 'x', url: 'https://a', header: 'bad header' }), /header/);
});

test('check reads the tools with the key header; a wrong key is reported plainly', async (t) => {
  const a = await app(); t.after(a.close);
  const { m, c } = setup(a.url);
  const tools = await m.check(c.id);
  assert.deepEqual(tools.map((x) => [x.name, x.readOnly]), [['get_po', true], ['approve_po', false]]);
  assert.deepEqual(m.toolsFor(JID).map((x) => x.name), ['procurement__get_po', 'procurement__approve_po']);
  assert.match(m.toolsFor(JID)[1].description, /changes data/);
  assert.equal(m.forGroup('other@g.us'), null);

  const bad = setup(a.url, { secret: 'wrong' });
  await assert.rejects(bad.m.check(bad.c.id), /did not accept the key|error/);
});

test('a change with the same details is made once; look-ups always go to the app', async (t) => {
  const a = await app(); t.after(a.close);
  const { m, c } = setup(a.url);
  await m.check(c.id);
  const tools = m.forGroup(JID, 'Procurement group');
  const r1 = await tools.call('procurement__approve_po', { po: 'PO-245', by: 'Francis' });
  assert.equal(r1.text, 'PO-245 approved by Francis');
  const r2 = await tools.call('procurement__approve_po', { by: 'Francis', po: 'PO-245' }); // same, other key order
  assert.match(r2.text, /Not done again/);
  assert.equal(a.hits.approve_po, 1);
  await tools.call('procurement__get_po', { po: 'PO-245' });
  await tools.call('procurement__get_po', { po: 'PO-245' });
  assert.equal(a.hits.get_po, 2);
  assert.deepEqual(tools.used.map((u) => u.ok), [true, true, true, true]);
  const log = m.log();
  assert.equal(log.length, 4);
  assert.equal(log[2].repeat, true);
  assert.equal(log[0].group, 'Procurement group');
  assert.equal(log[0].key, undefined);
});

test('a tool switched off, or a connector turned off, is not offered or called', async (t) => {
  const a = await app(); t.after(a.close);
  const { m, c } = setup(a.url);
  await m.check(c.id);
  m.save({ ...m.list()[0], secret: '', off: ['approve_po'] });
  assert.deepEqual(m.toolsFor(JID).map((x) => x.name), ['procurement__get_po']);
  const r = await m.call(JID, 'procurement__approve_po', { po: 'PO-1', by: 'x' });
  assert.equal(r.isError, true); assert.equal(a.hits.approve_po, 0);
  m.save({ ...m.list()[0], secret: '', on: false });
  assert.deepEqual(m.toolsFor(JID), []);
});

test('an app that cannot be reached: a change is not known to be done, so it is never tried again by itself', async () => {
  const { m, c, data } = setup('http://127.0.0.1:9/mcp');
  // the tools as if read before the app went down
  const list = JSON.parse(fs.readFileSync(path.join(data, 'mcp.json'), 'utf8'));
  list[0].tools = [{ name: 'approve_po', description: '', inputSchema: { type: 'object', properties: {} }, readOnly: false }];
  fs.writeFileSync(path.join(data, 'mcp.json'), JSON.stringify(list));
  const r1 = await m.call(JID, 'procurement__approve_po', { po: 'PO-9' });
  assert.equal(r1.isError, true); assert.match(r1.text, /Could not reach the app.*not known/s);
  const r2 = await m.call(JID, 'procurement__approve_po', { po: 'PO-9' });
  assert.match(r2.text, /not known whether it went through/);
  assert.equal(m.log()[0].repeat, true);
  assert.ok(c.id);
});
