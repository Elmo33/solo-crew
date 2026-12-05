// Project scoping: isolation between projects, resource scope in the gate,
// folder-link refusals, shared private list, migration and path auto-select.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { decide } = require('../app/gate');
const { Config, validateFolder } = require('../app/config');
const { Brain } = require('../app/brain');
const { Projects, migrate, reposIn } = require('../app/projects');

const TEMPLATES = path.join(__dirname, '..', 'templates', 'company');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-proj-')));

// Two projects under one data root, plus a linked repo for project A.
function world() {
  const t = tmp();
  const dataRoot = path.join(t, '.solo-crew');
  const projects = new Projects(dataRoot);
  const a = projects.create({ name: 'Audio Twin' });
  const b = projects.create({ name: 'solo-crew' });
  fs.mkdirSync(projects.meRoot, { recursive: true });
  fs.writeFileSync(path.join(projects.meRoot, 'private.md'), '## Never share\n- salary. keywords: salary, payslip\n');
  const brainA = new Brain(projects.root(a.id), TEMPLATES, { meRoot: projects.meRoot, project: a });
  const brainB = new Brain(projects.root(b.id), TEMPLATES, { meRoot: projects.meRoot, project: b });
  brainA.write('facts.md', '- A fact\n');
  brainB.write('facts.md', '- B secret plan\n');
  const repo = path.join(t, 'repo'); fs.mkdirSync(repo);
  const cfgDir = path.join(t, 'cfg'); fs.mkdirSync(cfgDir);
  const ws = path.join(brainA.root, 'files', 'engineer'); fs.mkdirSync(ws, { recursive: true });
  const ctx = (over = {}) => ({
    role: 'engineer', consult: false, project: a, cwd: repo, workspace: ws,
    brainRoot: brainA.root, meRoot: projects.meRoot, dataRoot, configDir: cfgDir,
    folders: [{ path: repo, write: true }], commands: false,
    integrations: {
      github: { type: 'github', readonly: true, label: 'GitHub', scope: { repos: ['Elmo33/audio-twin'] } },
      neon: { type: 'neon', readonly: true, label: 'Neon', scope: { projectId: 'lucky-wildflower-17921136' } },
      __vercel: { scope: { projectId: 'prj_audio' } },
    },
    grants: { tools: [], domains: [] }, ...over,
  });
  return { t, dataRoot, projects, a, b, brainA, brainB, repo, cfgDir, ctx };
}

test('a role in project A cannot read project B (brain tools or absolute paths)', () => {
  const w = world();
  // read_brain_file / search_brain go through Brain.resolve on the active project
  assert.match(w.brainA.read('facts.md'), /A fact/);
  assert.throws(() => w.brainA.read('../solo-crew/facts.md'), /outside the company brain/);
  assert.throws(() => w.brainA.read(path.join(w.brainB.root, 'facts.md')), /outside the company brain/);
  assert.ok(!w.brainA.list().some(f => f.includes('solo-crew')));
  // normal file tools on an absolute path
  const c = w.ctx();
  assert.strictEqual(decide('Read', { file_path: path.join(w.brainA.root, 'facts.md') }, c).decision, 'allow');
  assert.strictEqual(decide('Read', { file_path: path.join(w.brainB.root, 'facts.md') }, c).decision, 'deny');
  assert.strictEqual(decide('Grep', { pattern: 'secret', path: w.dataRoot }, c).decision, 'deny');
  assert.strictEqual(decide('Glob', { pattern: '**/*', path: path.join(w.dataRoot, 'projects') }, c).decision, 'deny');
  assert.strictEqual(decide('Read', { file_path: path.join(w.dataRoot, 'WHERE.md') }, c).decision, 'deny');
  // me/ is readable but never writable
  assert.strictEqual(decide('Read', { file_path: path.join(w.projects.meRoot, 'private.md') }, c).decision, 'allow');
  assert.strictEqual(decide('Write', { file_path: path.join(w.projects.meRoot, 'private.md'), content: '' }, c).decision, 'deny');
  // own scratch folder stays writable
  assert.strictEqual(decide('Write', { file_path: path.join(c.workspace, 'draft.md'), content: '' }, c).decision, 'allow');
});

test('GitHub calls outside the allowlist are denied, search_code needs repo:', () => {
  const c = world().ctx();
  const ok = (tool, input) => assert.strictEqual(decide(`mcp__github__${tool}`, input, c).decision, 'allow', `${tool} ${JSON.stringify(input)}`);
  const no = (tool, input) => assert.strictEqual(decide(`mcp__github__${tool}`, input, c).decision, 'deny', `${tool} ${JSON.stringify(input)}`);
  ok('get_file_contents', { owner: 'Elmo33', repo: 'audio-twin', path: '/' });
  ok('get_file_contents', { owner: 'elmo33', repo: 'Audio-Twin', path: '/' }); // GitHub names are case-insensitive
  no('get_file_contents', { owner: 'Elmo33', repo: 'solo-crew', path: '/' });
  no('list_commits', { owner: 'someone', repo: 'else' });
  ok('search_code', { query: 'useState repo:Elmo33/audio-twin' });
  no('search_code', { query: 'useState' });
  no('search_code', { query: 'useState language:ts' });
  no('search_code', { query: 'x repo:Elmo33/audio-twin repo:Elmo33/solo-crew' });
  no('search_code', { query: 'x repo:Elmo33/audio-twin org:Elmo33' });
  ok('search_issues', { query: 'login', owner: 'Elmo33', repo: 'audio-twin' });
  no('search_issues', { query: 'login' });
  no('search_pull_requests', { query: 'is:open' });
  no('search_commits', { query: 'fix' });
  ok('get_me', {});
  no('search_repositories', { query: 'machine learning' });
  ok('search_repositories', { query: 'user:Elmo33' });
  no('list_issue_types', { owner: 'torvalds' });
  // no allowlist at all = fail closed
  const unset = world().ctx({ integrations: { github: { type: 'github', readonly: true, label: 'GitHub', scope: null } } });
  assert.strictEqual(decide('mcp__github__get_file_contents', { owner: 'Elmo33', repo: 'audio-twin' }, unset).decision, 'deny');
  // scope is checked before the write approval: an out-of-scope write is denied, not asked
  const rw = world().ctx({ integrations: { github: { type: 'github', readonly: false, label: 'GitHub', scope: { repos: ['Elmo33/audio-twin'] } } } });
  assert.strictEqual(decide('mcp__github__create_pull_request', { owner: 'Elmo33', repo: 'solo-crew' }, rw).decision, 'deny');
  const ask = decide('mcp__github__create_pull_request', { owner: 'Elmo33', repo: 'audio-twin' }, rw);
  assert.strictEqual(ask.decision, 'ask');
  assert.strictEqual(ask.project.id, 'audio-twin'); // approval card shows the project
  assert.match(ask.summary, /^\[Audio Twin\]/);
});

test('Neon and Vercel calls for another project are denied', () => {
  const c = world().ctx();
  assert.strictEqual(decide('mcp__neon__run_sql', { project_id: 'lucky-wildflower-17921136', sql: 'select 1' }, c).decision, 'allow');
  assert.strictEqual(decide('mcp__neon__run_sql', { project_id: 'other-project-1', sql: 'select 1' }, c).decision, 'deny');
  assert.strictEqual(decide('mcp__neon__run_sql', { sql: 'select 1' }, c).decision, 'deny');
  assert.strictEqual(decide('mcp__neon__list_projects', {}, c).decision, 'deny');
  assert.strictEqual(decide('mcp__neon__search_docs', { query: 'branching' }, c).decision, 'allow');
  assert.strictEqual(decide('mcp__vercel_builtin__list_deployments', { projectId: 'prj_audio' }, c).decision, 'allow');
  assert.strictEqual(decide('mcp__vercel_builtin__list_deployments', { projectId: 'prj_other' }, c).decision, 'deny');
  assert.strictEqual(decide('mcp__vercel_builtin__list_deployments', {}, c).decision, 'deny');
});

test('solo-crew data folders cannot be linked', () => {
  const t = tmp();
  const data = path.join(t, '.solo-crew');
  const proj = path.join(data, 'projects', 'x'); fs.mkdirSync(proj, { recursive: true });
  const cfg = path.join(t, 'cfg');
  assert.throws(() => validateFolder(data, cfg, data), /solo-crew's own data/);
  assert.throws(() => validateFolder(proj, cfg, data), /solo-crew's own data/);
  assert.throws(() => validateFolder(t, cfg, data), /private config|solo-crew's own data/); // a parent of it
  const ok = path.join(t, 'code'); fs.mkdirSync(ok);
  assert.strictEqual(validateFolder(ok, cfg, data), ok);
  const config = new Config(cfg, { dataRoot: data });
  assert.throws(() => config.setRoleAccess('engineer', { folders: [{ path: proj, write: true }] }), /solo-crew's own data/);
});

test('private.md is shared by every project', () => {
  const w = world();
  for (const brain of [w.brainA, w.brainB]) {
    assert.match(brain.read('private.md'), /keywords: salary, payslip/);
    assert.strictEqual(brain.resolve('private.md'), path.join(w.projects.meRoot, 'private.md'));
    assert.ok(brain.list().includes('me/private.md'));
  }
  assert.ok(!fs.existsSync(path.join(w.brainA.root, 'private.md')));
});

test('access, grants and integration roles are per project', () => {
  const t = tmp();
  const cfg = new Config(path.join(t, 'cfg'), { dataRoot: path.join(t, 'data') });
  const repo = path.join(t, 'repo'); fs.mkdirSync(repo);
  cfg.upsertIntegration({ type: 'github', secret: 'github_pat_SECRET', readonly: true, roles: ['engineer'] }, 'audio-twin');
  cfg.setRoleAccess('engineer', { folders: [{ path: repo, write: true }], commands: true }, 'audio-twin');
  cfg.addGrant('engineer', 'domains', 'example.com', 'audio-twin');
  const a = cfg.forProject('audio-twin');
  const b = cfg.forProject('solo-crew');
  assert.strictEqual(a.integrationsForRole('engineer').length, 1);
  assert.strictEqual(b.integrationsForRole('engineer').length, 0);
  assert.strictEqual(a.roleAccess('engineer').folders.length, 1);
  assert.strictEqual(b.roleAccess('engineer').folders.length, 0);
  assert.deepStrictEqual(b.grants('engineer').domains, []);
  a.setScope('github', { repos: ['Elmo33/audio-twin'] });
  assert.deepStrictEqual(a.integrationsForRole('engineer')[0].scope, { repos: ['Elmo33/audio-twin'], confirmed: true });
  assert.throws(() => a.setScope('github', { repos: ['not a repo'] }), /owner\/repo/);
  assert.ok(!JSON.stringify(a.listIntegrations()).includes('SECRET'));
});

// ------------------------------------------------------------------ migration
function legacyWorld() {
  const t = tmp();
  const root = path.join(t, '.solo-crew');
  fs.mkdirSync(path.join(root, 'roles'), { recursive: true });
  fs.mkdirSync(path.join(root, 'files', 'engineer'), { recursive: true });
  fs.mkdirSync(path.join(root, 'conversations'), { recursive: true });
  fs.writeFileSync(path.join(root, 'company.md'), [
    '# Company brief', '## The product', '- **Name:** Audio Twin (audiotwinapp.com)',
    '- **URL / repo(s):** https://audiotwinapp.com · github.com/Elmo33/audio-twin (code in `web/`)',
    '## The founder', '- **Name:** Saba', '- **Hours:** side project', '## Tech stack', '- Next.js',
  ].join('\n'));
  fs.writeFileSync(path.join(root, 'facts.md'), '- fact one\n');
  fs.writeFileSync(path.join(root, 'private.md'), '## Never share\n- keywords: salary\n');
  fs.writeFileSync(path.join(root, 'roles', 'engineer.md'), '# Engineer notes\n');
  fs.writeFileSync(path.join(root, 'files', 'engineer', 'draft.md'), 'draft');
  fs.writeFileSync(path.join(root, 'conversations', 'engineer.json'), '{"messages":[]}');
  const cfgDir = path.join(t, 'cfg'); fs.mkdirSync(cfgDir);
  fs.writeFileSync(path.join(cfgDir, 'config.json'), JSON.stringify({
    integrations: { github: { type: 'github', name: 'GitHub', secret: 'ghp_x', readonly: true, roles: ['engineer', 'qa'] } },
    access: { engineer: { folders: [], commands: false } },
    grants: { engineer: { tools: [], domains: ['boe.es'] } },
  }));
  return { t, root, cfgDir };
}

function tree(dir, skip = () => false) {
  const out = {};
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      const rel = path.relative(dir, full).split(path.sep).join('/');
      if (skip(rel)) continue;
      if (e.isDirectory()) walk(full);
      else out[rel] = fs.readFileSync(full, 'utf8').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'TS');
    }
  };
  walk(dir);
  return out;
}

test('migration: old layout → projects/<id> + me/, config moved under the project', () => {
  const w = legacyWorld();
  const config = new Config(w.cfgDir, { dataRoot: w.root });
  const r = migrate(w.root, { config, now: new Date('2026-12-05T12:00:00Z') });
  assert.strictEqual(r.id, 'audio-twin');
  const p = path.join(w.root, 'projects', 'audio-twin');
  assert.ok(fs.existsSync(path.join(p, 'project.json')));
  assert.match(fs.readFileSync(path.join(p, 'facts.md'), 'utf8'), /fact one/);
  assert.match(fs.readFileSync(path.join(p, 'files', 'engineer', 'draft.md'), 'utf8'), /draft/);
  assert.match(fs.readFileSync(path.join(p, 'changelog.md'), 'utf8'), /migrated the single brain/);
  assert.ok(!fs.existsSync(path.join(p, 'private.md')));
  assert.match(fs.readFileSync(path.join(w.root, 'me', 'private.md'), 'utf8'), /keywords: salary/);
  const founder = fs.readFileSync(path.join(w.root, 'me', 'founder.md'), 'utf8');
  assert.match(founder, /Saba/);
  assert.doesNotMatch(founder, /Next\.js/);
  assert.match(fs.readFileSync(path.join(p, 'company.md'), 'utf8'), /## The founder/); // company.md left as is
  assert.ok(!fs.existsSync(path.join(w.root, 'company.md')));
  assert.ok(fs.existsSync(path.join(w.root, '.backup-20261205', 'company.md')));
  assert.ok(fs.existsSync(path.join(w.root, '.backup-20261205', 'private.md')));
  assert.ok(fs.existsSync(path.join(w.root, 'WHERE.md')));
  // config
  const saved = JSON.parse(fs.readFileSync(path.join(w.cfgDir, 'config.json'), 'utf8'));
  assert.strictEqual(saved.activeProject, 'audio-twin');
  assert.deepStrictEqual(saved.projects['audio-twin'].integrations.github.roles, ['engineer', 'qa']);
  assert.deepStrictEqual(saved.projects['audio-twin'].grants.engineer.domains, ['boe.es']);
  assert.deepStrictEqual(saved.projects['audio-twin'].scope.github, { repos: ['Elmo33/audio-twin'], confirmed: false });
  assert.strictEqual(saved.integrations.github.roles, undefined);
  assert.strictEqual(saved.integrations.github.secret, 'ghp_x');
  assert.strictEqual(saved.access, undefined);
  assert.ok(fs.existsSync(path.join(w.cfgDir, 'config.json.bak-20261205')));
});

test('migration: running twice equals running once', () => {
  const w = legacyWorld();
  const config = new Config(w.cfgDir, { dataRoot: w.root });
  migrate(w.root, { config, now: new Date('2026-12-05T12:00:00Z') });
  const once = tree(w.root);
  const cfgOnce = fs.readFileSync(path.join(w.cfgDir, 'config.json'), 'utf8');
  const second = migrate(w.root, { config: new Config(w.cfgDir, { dataRoot: w.root }), now: new Date('2026-12-06T12:00:00Z') });
  assert.strictEqual(second.migrated, false);
  assert.deepStrictEqual(tree(w.root), once);
  assert.strictEqual(fs.readFileSync(path.join(w.cfgDir, 'config.json'), 'utf8'), cfgOnce);
});

test('migration: a failure in the middle leaves the old layout intact', () => {
  for (const failAt of ['copy', 'me', 'config']) {
    const w = legacyWorld();
    const notBackup = rel => rel.startsWith('.backup-');
    const before = tree(w.root, notBackup);
    const cfgBefore = fs.readFileSync(path.join(w.cfgDir, 'config.json'), 'utf8');
    const config = new Config(w.cfgDir, { dataRoot: w.root });
    assert.throws(() => migrate(w.root, { config, failAt }), /injected/);
    assert.deepStrictEqual(tree(w.root, notBackup), before, failAt);
    assert.strictEqual(fs.readFileSync(path.join(w.cfgDir, 'config.json'), 'utf8'), cfgBefore, failAt);
    // and a clean retry still works
    const r = migrate(w.root, { config: new Config(w.cfgDir, { dataRoot: w.root }) });
    assert.strictEqual(r.id, 'audio-twin', failAt);
  }
});

test('repos are found in the brain for the GitHub allowlist', () => {
  assert.deepStrictEqual(reposIn('see github.com/Elmo33/audio-twin (code) and https://github.com/Elmo33/solo-crew.git'), ['Elmo33/audio-twin', 'Elmo33/solo-crew']);
});

// --------------------------------------------------------------- auto-select
test('launching with a path auto-selects the project', () => {
  const t = tmp();
  const projects = new Projects(path.join(t, '.solo-crew'));
  const at = path.join(t, 'code', 'audio-twin'); fs.mkdirSync(path.join(at, 'web', 'src'), { recursive: true });
  const sc = path.join(t, 'code', 'solo-crew'); fs.mkdirSync(sc, { recursive: true });
  projects.create({ name: 'Audio Twin', folders: [at] });
  projects.create({ name: 'solo-crew', folders: [sc] });
  assert.strictEqual(projects.forPath(at).id, 'audio-twin');
  assert.strictEqual(projects.forPath(path.join(at, 'web', 'src')).id, 'audio-twin');
  assert.strictEqual(projects.forPath(sc).id, 'solo-crew');
  assert.strictEqual(projects.forPath(path.join(t, 'code')), null); // → offer "Create project for this folder?"
  assert.strictEqual(projects.forPath(path.join(t, 'code', 'audio-twin-old')), null); // prefix is not containment
  projects.update('audio-twin', { archived: true });
  assert.strictEqual(projects.forPath(at), null);
  assert.match(fs.readFileSync(path.join(t, '.solo-crew', 'WHERE.md'), 'utf8'), /Audio Twin \(archived\)/);
});

// ------------------------------------------------------------ engine wiring
test('the engine gives the gate every integration with its type and scope', () => {
  const { gateIntegrations } = require('../app/engine-agent');
  const t = tmp();
  const cfg = new Config(path.join(t, 'cfg'), { dataRoot: path.join(t, 'data') });
  for (const type of ['github', 'neon', 'vercel', 'resend']) cfg.upsertIntegration({ type, secret: 'x', roles: ['engineer'] }, 'audio-twin');
  const a = cfg.forProject('audio-twin');
  a.setScope('github', { repos: ['Elmo33/audio-twin'] });
  a.setScope('neon', { projectId: 'lucky-1' });
  const ints = gateIntegrations(a.integrationsForRole('engineer').map(i => ({ ...i, label: i.name })));
  for (const [id, it] of Object.entries(ints)) assert.ok(it.type, `${id} has no type`);
  assert.deepStrictEqual(Object.keys(ints).sort(), ['__vercel', 'github', 'neon', 'resend']);
  assert.deepStrictEqual(ints.github.scope.repos, ['Elmo33/audio-twin']);
  assert.strictEqual(ints.neon.scope.projectId, 'lucky-1');
  assert.strictEqual(ints.__vercel.scope, null); // not set: the gate fails closed
  assert.ok(!JSON.stringify(ints).includes('"x"'), 'no secrets in the gate context');
});

test('the crew in project A: gate ctx, prompt and search_brain stay inside A', async () => {
  const w = world();
  const { AgentCrew } = require('../app/engine-agent');
  const { Memory } = require('../app/memory');
  const { loadRoles, handleBrainTool } = require('../app/agents');
  const roles = loadRoles(path.join(__dirname, '..', 'agents'));
  w.brainA.seed();
  fs.writeFileSync(path.join(w.projects.meRoot, 'founder.md'), '# Founder\n\n## The founder\n- **Name:** Zorblax the founder\n');
  const cfg = new Config(w.cfgDir, { dataRoot: w.dataRoot });
  cfg.upsertIntegration({ type: 'github', secret: 'github_pat_SECRET', readonly: true, roles: ['engineer'] }, w.a.id);
  cfg.forProject(w.a.id).setScope('github', { repos: ['Elmo33/audio-twin'] });
  const memory = new Memory(w.brainA);
  const crew = new AgentCrew({ roles, brain: w.brainA, config: cfg.forProject(w.a.id), approvals: {}, memory, dataRoot: w.dataRoot });

  // search_brain: only this project + me/
  const search = q => handleBrainTool('search_brain', { query: q }, { brain: w.brainA, memory, roles, roleId: 'engineer', record: () => {} });
  assert.match(search('secret plan'), /No matches/);          // only in B's facts.md
  assert.match(search('Zorblax'), /founder\.md/);              // me/founder.md is searchable
  assert.match(handleBrainTool('read_brain_file', { path: '../solo-crew/facts.md' }, { brain: w.brainA, memory, roles, roleId: 'engineer', record: () => {} }), /^Error: path is outside/);

  // the prompt names the project and the repo scope, never the key
  const sp = crew.systemPromptFor('engineer', { consult: null, access: crew.config.roleAccess('engineer'), integrations: crew.integrationsFor('engineer'), workspace: w.t });
  const prompt = sp.prompt ?? sp.append;
  assert.match(prompt, /Project: \*\*Audio Twin\*\*/);
  assert.match(prompt, /only Elmo33\/audio-twin/);
  assert.match(prompt, /Zorblax/);                             // founder.md is in every project's prompt
  assert.doesNotMatch(prompt, /SECRET|B secret plan/);
});
