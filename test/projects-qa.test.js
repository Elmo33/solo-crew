// QA gap tests for "Open folder…" (test plan: files/qa/test-plan-project-switcher.md).
// Copy to test/projects-qa.test.js. Own file = fresh server, so the first-run placeholder exists.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-qa-')));
process.env.CREW_HOME = path.join(tmp, 'home');
process.env.CREW_CONFIG_DIR = path.join(tmp, 'cfg');
process.env.CREW_PROVIDER = 'mock';
const srv = require('../app/server');

let base;
test.before(() => new Promise(r => srv.server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${srv.server.address().port}`; r(); })));
test.after(() => srv.server.close());
const call = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: { 'x-crew-token': srv.API_TOKEN, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
};
const mk = (...p) => { const d = path.join(tmp, 'dev', ...p); fs.mkdirSync(d, { recursive: true }); return d; };
const open = p => call('POST', '/api/projects/open-folder', { path: p });

// Must stay FIRST: depends on the first-run placeholder.
test('E15 undo right after the placeholder was replaced never leaves zero projects', async () => {
  let r = await call('GET', '/api/projects');
  assert.strictEqual(r.data.projects.length, 1);
  assert.ok(r.data.projects[0].placeholder, 'fresh install starts with a placeholder');
  r = await open(mk('first'));
  assert.strictEqual(r.data.action, 'created');
  assert.strictEqual(r.data.previous, null, 'placeholder was removed');
  assert.strictEqual(r.data.projects.length, 1);
  r = await call('DELETE', `/api/projects/${r.data.id}`, {});
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.projects.length, 1, 'never zero projects');
  const active = r.data.projects.find(p => p.id === r.data.active);
  assert.ok(active && active.placeholder, 'welcome screen comes back');
});

test('E10 a sibling with a shared prefix is a new project, not "part of"', async () => {
  await open(mk('audio'));
  const r = await open(mk('audio-twin'));
  assert.strictEqual(r.data.action, 'created');
  assert.strictEqual(r.data.name, 'audio-twin');
});

test('E11 different case and a trailing separator open the same project', { skip: process.platform !== 'win32' && 'case-insensitive paths are Windows only' }, async () => {
  const dir = mk('casey');
  const first = await open(dir);
  const n = first.data.projects.length;
  const r = await open(dir.toUpperCase() + path.sep);
  assert.strictEqual(r.data.id, first.data.id);
  assert.strictEqual(r.data.action, 'opened');
  assert.strictEqual(r.data.projects.length, n);
});

test('E14 non-ASCII folder names keep the exact name', async () => {
  for (const name of ['ქართული', 'Café', '🎧 beats']) {
    const r = await open(mk(name));
    assert.strictEqual(r.status, 200, name);
    assert.strictEqual(r.data.action, 'created', name);
    assert.strictEqual(r.data.name, name);
    assert.match(r.data.id, /^[a-z0-9-]+$/);
  }
});

test('E25 a long folder name is cut to 60 characters', async () => {
  const long = 'x'.repeat(70);
  const r = await open(mk(long));
  assert.strictEqual(r.data.name.length, 60);
});

test('E18 Recent holds 8 projects, newest first; the rest stay in All projects', async () => {
  const ids = [];
  for (let i = 0; i < 9; i++) ids.push((await open(mk(`recent-${i}`))).data.id);
  const r = await call('GET', '/api/projects');
  assert.strictEqual(r.data.recent.length, 8);
  assert.strictEqual(r.data.recent[0], ids[8]);
  assert.ok(!r.data.recent.includes(ids[0]));
  assert.ok(r.data.projects.some(p => p.id === ids[0]));
});

test('E12b creating a project on a folder another project owns is refused', async () => {
  const dir = mk('owned');
  await open(dir);
  const r = await call('POST', '/api/projects', { name: 'dupe', folders: [dir] });
  assert.strictEqual(r.status, 400, 'POST /api/projects must apply the same one-folder-one-project rule as PATCH');
});

test('E20 opening a drive root never creates a project with an empty name', async () => {
  const r = await open(path.parse(tmp).root);
  if (r.status === 200) {
    assert.strictEqual(r.data.ask, 'contains');
    assert.ok(!r.data.action);
  } else {
    assert.strictEqual(r.status, 400);
  }
});
