// HTTP-level tests for chat attachments (upload, serving, chat) on the mock engine.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-att-')));
process.env.CREW_HOME = path.join(tmp, 'brain');
process.env.CREW_CONFIG_DIR = path.join(tmp, 'cfg');
process.env.CREW_PROVIDER = 'mock';
const { server, API_TOKEN, brain } = require('../app/server');

let base;
test.before(() => new Promise(r => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
test.after(() => server.close());

const H = (extra = {}) => ({ 'x-crew-token': API_TOKEN, ...extra });
async function upload(role, name, body, token = API_TOKEN) {
  const res = await fetch(`${base}/api/uploads/${role}`, { method: 'POST', body, headers: { 'x-crew-token': token, 'x-file-name': encodeURIComponent(name) } });
  return { status: res.status, data: await res.json() };
}

test('upload needs the session token', async () => {
  const r = await upload('legal', 'a.txt', 'hi', 'wrong');
  assert.strictEqual(r.status, 401);
});

test('upload stores the file in the role scratch folder with a safe name', async () => {
  const r = await upload('legal', '../../evil name<>.txt', 'hello');
  assert.strictEqual(r.status, 200);
  assert.match(r.data.path, /^files\/legal\/uploads\/[^/]+$/);
  assert.ok(!r.data.path.includes('..'));
  assert.strictEqual(r.data.type, 'text/plain');
  assert.strictEqual(fs.readFileSync(brain.resolve(r.data.path), 'utf8'), 'hello');
  assert.strictEqual((await upload('legal', 'empty.txt', '')).status, 400);
});

test('files are served safely: HTML as plain text, unknown types as downloads, sandboxed', async () => {
  const html = await upload('legal', 'page.html', '<script>alert(1)</script>');
  let res = await fetch(`${base}/api/files?path=${encodeURIComponent(html.data.path)}`, { headers: H() });
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/plain/);
  assert.match(res.headers.get('content-security-policy'), /sandbox/);
  assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff');
  const svg = await upload('legal', 'x.svg', '<svg onload="alert(1)"/>');
  res = await fetch(`${base}/api/files?path=${encodeURIComponent(svg.data.path)}`, { headers: H() });
  assert.strictEqual(res.headers.get('content-type'), 'application/octet-stream');
  assert.match(res.headers.get('content-disposition'), /^attachment/);
  const png = await upload('legal', 'shot.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  res = await fetch(`${base}/api/files?path=${encodeURIComponent(png.data.path)}`, { headers: H() });
  assert.strictEqual(res.headers.get('content-type'), 'image/png');
  assert.match(res.headers.get('content-disposition'), /^inline/);
});

test('file serving refuses anything outside brain/files and needs the token', async () => {
  for (const p of ['company.md', '../cfg/config.json', 'files/../company.md', 'files/legal/../../../etc/passwd', '/etc/passwd']) {
    const res = await fetch(`${base}/api/files?path=${encodeURIComponent(p)}`, { headers: H() });
    assert.ok([400, 404].includes(res.status), `${p} → ${res.status}`);
  }
  const ok = await upload('legal', 'b.txt', 'x');
  const res = await fetch(`${base}/api/files?path=${encodeURIComponent(ok.data.path)}`);
  assert.strictEqual(res.status, 401);
});

async function chat(role, body) {
  const res = await fetch(`${base}/api/chat/${role}`, { method: 'POST', headers: H({ 'content-type': 'application/json' }), body: JSON.stringify(body) });
  return { status: res.status, text: await res.text() };
}

test('chat accepts files-only messages and stores attachment metadata', async () => {
  const f = await upload('finance', 'costs.csv', 'item,cost\nhosting,300\n');
  const r = await chat('finance', { text: '', attachments: [f.data.path] });
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /"type":"done"/);
  assert.match(r.text, /hosting,300/); // the mock engine echoes the inlined file
  const convo = brain.loadConversation('finance');
  assert.deepStrictEqual(convo.messages[0].attachments.map(a => a.name), ['costs.csv']);
});

test("a chat can't attach another role's file or a made-up path", async () => {
  const f = await upload('legal', 'contract.txt', 'secret terms');
  let r = await chat('finance', { text: 'look', attachments: [f.data.path] });
  assert.strictEqual(r.status, 400);
  r = await chat('finance', { text: 'look', attachments: ['files/finance/uploads/../../legal/x'] });
  assert.strictEqual(r.status, 400);
  r = await chat('finance', { text: 'look', attachments: ['files/finance/uploads/nope.txt'] });
  assert.strictEqual(r.status, 400);
  r = await chat('finance', { text: '', attachments: [] });
  assert.strictEqual(r.status, 400);
});

test('files are indexed per specialist with the message they came with', async () => {
  const f = await upload('marketing', 'launch-plan.pdf', '%PDF-1.4 fake');
  await chat('marketing', { text: 'Use this plan for the Instagram launch', attachments: [f.data.path] });
  // a file the specialist saved itself (scratch folder) shows up too
  brain.write('files/marketing/draft-post.md', '# Draft');
  const res = await fetch(`${base}/api/files/marketing`, { headers: H() });
  const list = await res.json();
  const up = list.find(x => x.name === 'launch-plan.pdf');
  assert.strictEqual(up.source, 'upload');
  assert.strictEqual(up.context, 'Use this plan for the Instagram launch');
  assert.ok(list.some(x => x.name === 'draft-post.md' && x.source === 'saved'));
  assert.ok(!list.some(x => x.name === 'index.json'));
  const { filesSection } = require('../app/attachments');
  const section = filesSection(brain, 'marketing');
  assert.match(section, /launch-plan\.pdf \(from the founder.*came with: "Use this plan for the Instagram launch"\)/);
  assert.ok(!brain.list().some(p => p.startsWith('files/')), 'brain editor stays markdown-only');
  assert.strictEqual((await fetch(`${base}/api/files/astronaut`, { headers: H() })).status, 404);
});

test('several chats per specialist: create, chat, rename, list, archive', async () => {
  const create = async title => (await fetch(`${base}/api/threads/content`, { method: 'POST', headers: H({ 'content-type': 'application/json' }), body: JSON.stringify({ title }) })).json();
  const a = await create('');
  const b = await create('Launch posts');
  let r = await chat('content', { text: 'Write a tweet about the Deel change', thread: a.id });
  assert.strictEqual(r.status, 200);
  r = await chat('content', { text: 'Instagram caption for launch day', thread: b.id });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(brain.loadConversation('content', a.id).messages.length, 2);
  assert.strictEqual(brain.loadConversation('content', b.id).messages.length, 2);
  assert.strictEqual(brain.loadConversation('content').messages.length, 0); // main untouched
  let list = await (await fetch(`${base}/api/threads/content`, { headers: H() })).json();
  assert.strictEqual(list[0].id, b.id); // newest first
  assert.strictEqual(list.find(t => t.id === a.id).title, 'Write a tweet about the Deel change'); // auto title
  assert.strictEqual(list.find(t => t.id === b.id).title, 'Launch posts');
  await fetch(`${base}/api/threads/content/${a.id}`, { method: 'PATCH', headers: H({ 'content-type': 'application/json' }), body: JSON.stringify({ title: 'Deel tweet' }) });
  list = await (await fetch(`${base}/api/threads/content`, { headers: H() })).json();
  assert.strictEqual(list.find(t => t.id === a.id).title, 'Deel tweet');
  await fetch(`${base}/api/threads/content/${a.id}`, { method: 'DELETE', headers: H() });
  list = await (await fetch(`${base}/api/threads/content`, { headers: H() })).json();
  assert.ok(!list.some(t => t.id === a.id));
  assert.ok(fs.readdirSync(brain.resolve('conversations/archive')).some(f => f.startsWith(`content-${a.id}-`)), 'archived, not deleted');
  r = await chat('content', { text: 'hello', thread: a.id });
  assert.strictEqual(r.status, 404);
  r = await chat('content', { text: 'hello', thread: '../legal' });
  assert.strictEqual(r.status, 400);
});
