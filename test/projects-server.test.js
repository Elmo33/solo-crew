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

  // the first project can't be archived while active; another one can
  r = await call('PATCH', '/api/projects/solo-crew', { archived: true });
  assert.strictEqual(r.status, 400);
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
