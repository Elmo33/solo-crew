// HTTP-level tests for projects: create, switch, scope, refused folder links.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-projsrv-')));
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

test('fresh install gets one project; creating and switching gives a separate brain', async () => {
  let r = await call('GET', '/api/projects');
  assert.strictEqual(r.data.projects.length, 1);
  const first = r.data.active;
  srv.brain.write('facts.md', '- only in the first project\n');

  const code = path.join(tmp, 'code', 'solo-crew'); fs.mkdirSync(code, { recursive: true });
  r = await call('POST', '/api/projects', { name: 'solo-crew', folders: [code] });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.created, 'solo-crew');
  assert.strictEqual(r.data.active, first); // creating doesn't switch

  r = await call('POST', '/api/projects/solo-crew/activate');
  assert.strictEqual(r.data.active, 'solo-crew');
  assert.strictEqual(srv.project.id, 'solo-crew');
  assert.strictEqual(srv.brain.root, path.join(process.env.CREW_HOME, 'projects', 'solo-crew'));
  assert.doesNotMatch(srv.brain.read('facts.md'), /only in the first project/);
  assert.strictEqual(srv.brain.resolve('private.md'), path.join(process.env.CREW_HOME, 'me', 'private.md'));
  const cfg = JSON.parse(fs.readFileSync(path.join(process.env.CREW_CONFIG_DIR, 'config.json'), 'utf8'));
  assert.strictEqual(cfg.activeProject, 'solo-crew');
  assert.match(fs.readFileSync(path.join(process.env.CREW_HOME, 'WHERE.md'), 'utf8'), /solo-crew/);

  // archiving the open project switches to the most recent other one first
  r = await call('PATCH', '/api/projects/solo-crew', { archived: true });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.switched, first);
  assert.strictEqual(srv.project.id, first);
  assert.ok(!r.data.recent.includes('solo-crew'));
  r = await call('PATCH', '/api/projects/solo-crew', { archived: false });
  assert.ok(r.data.recent.includes('solo-crew'));
  r = await call('PATCH', `/api/projects/${first}`, { name: 'Audio Twin' });
  assert.strictEqual(r.data.projects.find(p => p.id === first).name, 'Audio Twin');
});

test('the data folder can never be linked, as a project folder or a role folder', async () => {
  let r = await call('POST', '/api/projects', { name: 'evil', folders: [path.join(process.env.CREW_HOME, 'projects')] });
  assert.strictEqual(r.status, 400);
  assert.match(r.data.error, /solo-crew's own data/);
  r = await call('PUT', '/api/access/engineer', { folders: [{ path: process.env.CREW_HOME, write: true }], commands: false });
  assert.strictEqual(r.status, 400);
});

test('integration roles, access and scope are per project', async () => {
  const repo = path.join(tmp, 'repo'); fs.mkdirSync(repo);
  let r = await call('POST', '/api/integrations', { type: 'github', secret: 'github_pat_SECRET', readonly: true, roles: ['engineer'] });
  const id = r.data.id;
  r = await call('PUT', `/api/integrations/${id}/scope`, { repos: ['Elmo33/solo-crew'] });
  assert.deepStrictEqual(r.data.scope, { repos: ['Elmo33/solo-crew'], confirmed: true });
  await call('PUT', '/api/access/engineer', { folders: [{ path: repo, write: true }], commands: true });
  r = await call('GET', '/api/integrations');
  assert.strictEqual(r.data.project.id, srv.project.id);
  assert.deepStrictEqual(r.data.integrations[0].roles, ['engineer']);
  assert.ok(!JSON.stringify(r.data).includes('SECRET'));

  const other = (await call('GET', '/api/projects')).data.projects.find(p => p.id !== srv.project.id);
  await call('POST', `/api/projects/${other.id}/activate`);
  r = await call('GET', '/api/integrations');
  assert.deepStrictEqual(r.data.integrations[0].roles, []);    // the key is global, who may use it is not
  assert.strictEqual(r.data.integrations[0].scope, null);
  assert.deepStrictEqual(r.data.access.engineer.folders, []);
});

// ---- "Open folder…" (spec: files/designer/spec-project-switcher-open-folder.md)
const mk = (...p) => { const d = path.join(tmp, 'dev', ...p); fs.mkdirSync(d, { recursive: true }); return d; };
const byId = (d, id) => d.projects.find(p => p.id === id);

test('open folder: an unlinked folder becomes a project named after it, with no questions', async () => {
  const before = srv.project.id;
  const dir = mk('audio-twin');
  const r = await call('POST', '/api/projects/open-folder', { path: dir });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.action, 'created');
  assert.strictEqual(r.data.name, 'audio-twin'); // not prettified
  assert.strictEqual(r.data.active, r.data.id);
  assert.strictEqual(r.data.previous, before);
  assert.deepStrictEqual(byId(r.data, r.data.id).folders, [srv.norm(dir)]);
  assert.strictEqual(r.data.recent[0], r.data.id); // top of Recent
  assert.ok(fs.existsSync(path.join(srv.brain.root, 'company.md')), 'brain created');
});

test('open folder: the same folder (or a subfolder) never creates a duplicate', async () => {
  const n = (await call('GET', '/api/projects')).data.projects.length;
  let r = await call('POST', '/api/projects/open-folder', { path: path.join(tmp, 'dev', 'audio-twin') });
  assert.strictEqual(r.data.action, 'opened');
  r = await call('POST', '/api/projects/open-folder', { path: mk('audio-twin', 'src', 'ui') });
  assert.strictEqual(r.data.action, 'parent');
  assert.strictEqual(r.data.name, 'audio-twin');
  assert.strictEqual(r.data.projects.length, n);
});

test('open folder: a folder that contains a project folder asks first', async () => {
  await call('POST', '/api/projects/open-folder', { path: mk('nest', 'inner') });
  const n = (await call('GET', '/api/projects')).data.projects.length;
  const outer = path.join(tmp, 'dev', 'nest');
  let r = await call('POST', '/api/projects/open-folder', { path: outer });
  assert.strictEqual(r.data.ask, 'contains');
  assert.strictEqual(r.data.candidates[0].name, 'inner');
  assert.strictEqual(r.data.projects.length, n); // nothing created yet
  r = await call('POST', '/api/projects/open-folder', { path: outer, choice: r.data.candidates[0].id });
  assert.strictEqual(r.data.action, 'opened');
  r = await call('POST', '/api/projects/open-folder', { path: outer, choice: 'new' });
  assert.strictEqual(r.data.action, 'created');
  assert.strictEqual(r.data.name, 'nest');
});

test('open folder: an archived project\'s folder restores it', async () => {
  const dir = mk('old-thing');
  let r = await call('POST', '/api/projects/open-folder', { path: dir });
  const id = r.data.id;
  srv.brain.write('conversations/engineer.json', '{"messages":[{"role":"user","text":"hi"}]}'); // used
  await call('POST', '/api/projects/solo-crew/activate');
  r = await call('PATCH', `/api/projects/${id}`, { archived: true });
  assert.ok(byId(r.data, id).archived);
  r = await call('POST', '/api/projects/open-folder', { path: dir });
  assert.strictEqual(r.data.action, 'restored');
  assert.strictEqual(r.data.active, id);
  assert.ok(!byId(r.data, id).archived);
});

test('undo: an unused new project can be deleted, a used one cannot', async () => {
  const back = srv.project.id;
  let r = await call('POST', '/api/projects/open-folder', { path: mk('typo-folder') });
  const id = r.data.id;
  r = await call('DELETE', `/api/projects/${id}`, { switchTo: back });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.active, back);
  assert.ok(!byId(r.data, id));
  assert.ok(!fs.existsSync(path.join(process.env.CREW_HOME, 'projects', id)));
  r = await call('DELETE', `/api/projects/${back}`); // has chats
  assert.strictEqual(r.status, 400);
});

test('a moved folder shows as missing and can be re-pointed without losing data', async () => {
  const dir = mk('moving');
  let r = await call('POST', '/api/projects/open-folder', { path: dir });
  const id = r.data.id;
  srv.brain.write('facts.md', '- keep me\n');
  fs.rmSync(dir, { recursive: true });
  r = await call('GET', '/api/projects');
  assert.deepStrictEqual(byId(r.data, id).folderStatus.map(f => f.exists), [false]);
  // a missing folder never blocks other edits (rename, add folder)
  const extra = mk('moving-extra');
  r = await call('PATCH', `/api/projects/${id}`, { name: 'Moving', folders: [...byId(r.data, id).folders, extra] });
  assert.strictEqual(r.status, 200);
  // Locate…: replace the missing folder
  const moved = mk('moved-here');
  r = await call('PATCH', `/api/projects/${id}`, { folders: [moved, srv.norm(extra)] });
  assert.deepStrictEqual(byId(r.data, id).folderStatus.map(f => f.exists), [true, true]);
  assert.match(srv.brain.read('facts.md'), /keep me/);
  // a folder belongs to one project only
  r = await call('PATCH', '/api/projects/solo-crew', { folders: [moved] });
  assert.strictEqual(r.status, 400);
  assert.match(r.data.error, /already belongs to Moving/);
});

test('remove from recent hides a project until it is opened again', async () => {
  let r = await call('PATCH', '/api/projects/solo-crew', { hideRecent: true });
  assert.ok(!r.data.recent.includes('solo-crew'));
  r = await call('POST', '/api/projects/solo-crew/activate');
  assert.strictEqual(r.data.recent[0], 'solo-crew');
});

test('pick-folder returns what the native picker returns', async () => {
  srv.setFolderPicker(async () => ({ path: 'C:\\dev\\x' }));
  assert.deepStrictEqual((await call('POST', '/api/projects/pick-folder')).data, { path: 'C:\\dev\\x' });
  srv.setFolderPicker(async () => ({ cancelled: true }));
  assert.deepStrictEqual((await call('POST', '/api/projects/pick-folder')).data, { cancelled: true });
});

test('show in Explorer opens only the project\'s own folder', async () => {
  const opened = [];
  srv.setFolderRevealer(async f => { opened.push(f); return { ok: true }; });
  const dir = mk('reveal-me');
  let r = await call('POST', '/api/projects/open-folder', { path: dir });
  r = await call('POST', `/api/projects/${r.data.id}/reveal`, { path: 'C:\\Windows' }); // a body path is ignored
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(opened, [srv.norm(dir)]);
  fs.rmSync(dir, { recursive: true });
  r = await call('POST', `/api/projects/${srv.project.id}/reveal`);
  assert.strictEqual(r.status, 400);
  assert.match(r.data.error, /Can't find/);
});

test('start without a folder (or a rename) keeps the first-run project', async () => {
  const p = srv.projects.create({ name: 'My company', placeholder: true });
  let r = await call('PATCH', `/api/projects/${p.id}`, { placeholder: false });
  assert.strictEqual(byId(r.data, p.id).placeholder, false);
  const q = srv.projects.create({ name: 'My company', placeholder: true });
  r = await call('PATCH', `/api/projects/${q.id}`, { name: 'Landing page' });
  assert.strictEqual(byId(r.data, q.id).placeholder, false);
});

test('inbox tasks are listed with sender and date, and the founder can close one', async () => {
  srv.brain.write('inbox/engineer.md', '# Inbox: engineer\n\n- [ ] 2026-12-05 from designer: 2026-12-05 from designer: Build the switcher\n- [ ] 2026-12-05 from designer: GO, build it\n- [x] 2026-12-01 from qa: old\n');
  let r = await call('GET', '/api/inbox/engineer');
  assert.deepStrictEqual(r.data.map(i => [i.from, i.date, i.text]), [['designer', '2026-12-05', 'Build the switcher'], ['designer', '2026-12-05', 'GO, build it']]);
  r = await call('POST', '/api/inbox/engineer/close', { raw: r.data[0].raw, note: 'superseded' });
  assert.strictEqual(r.data.length, 1);
  assert.match(srv.brain.read('inbox/engineer.md'), /- \[x\] .*Build the switcher → closed by founder: superseded/);
  const today = (await call('GET', '/api/today')).data;
  assert.deepStrictEqual(today.inbox.map(i => [i.role, i.from, i.text]), [['engineer', 'designer', 'GO, build it']]);
});

test('first run: the automatic project is a placeholder, replaced by the first opened folder', () => {
  const { Projects } = require('../app/projects');
  const ps = new Projects(path.join(tmp, 'fresh'));
  const p = ps.create({ name: 'My company', placeholder: true });
  assert.strictEqual(ps.get(p.id).placeholder, true);
  assert.ok(ps.isEmpty(p.id));
  ps.remove(p.id);
  assert.strictEqual(ps.list().length, 0);
});
