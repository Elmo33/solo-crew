const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { decide, isSecretPath } = require('../app/gate');
const { Config, validateFolder } = require('../app/config');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-sec-')));

function ctx(over = {}) {
  const root = tmp();
  const repo = path.join(root, 'repo'); fs.mkdirSync(repo);
  const ro = path.join(root, 'docs'); fs.mkdirSync(ro);
  const brain = path.join(root, 'brain'); fs.mkdirSync(brain);
  const ws = path.join(brain, 'files', 'engineer'); fs.mkdirSync(ws, { recursive: true });
  const cfg = path.join(root, 'cfg'); fs.mkdirSync(cfg);
  return {
    role: 'engineer', consult: false, cwd: repo, workspace: ws, brainRoot: brain, configDir: cfg,
    folders: [{ path: repo, write: true }, { path: ro, write: false }],
    commands: true, integrations: { github: { readonly: false, label: 'GitHub' }, neon: { readonly: true, label: 'Neon' } },
    grants: { tools: [], domains: [] }, tempRoots: [], root, repo, ro, ...over,
  };
}

test('secret files are recognised', () => {
  for (const p of ['/x/.env', '/x/.env.local', '/x/app/.env.production', '/h/.ssh/id_rsa', '/x/key.pem', '/x/.npmrc', '/h/.aws/credentials', '/x/secrets.json', '/h/.claude/.credentials.json', '/h/.claude.json'])
    assert.ok(isSecretPath(p), p);
  for (const p of ['/x/src/env.ts', '/x/README.md', '/x/environment.md', '/x/keyboard.js', '/x/.envoy/config.md'])
    assert.ok(!isSecretPath(p), p);
});

test('reads: inside linked folders and brain allowed, outside denied', () => {
  const c = ctx();
  assert.strictEqual(decide('Read', { file_path: path.join(c.repo, 'src/a.ts') }, c).decision, 'allow');
  assert.strictEqual(decide('Read', { file_path: 'src/relative.ts' }, c).decision, 'allow');
  assert.strictEqual(decide('Read', { file_path: path.join(c.ro, 'a.md') }, c).decision, 'allow');
  assert.strictEqual(decide('Read', { file_path: path.join(c.brainRoot, 'company.md') }, c).decision, 'allow');
  assert.strictEqual(decide('Grep', { pattern: 'x' }, c).decision, 'allow'); // defaults to cwd
  assert.strictEqual(decide('Read', { file_path: '/etc/passwd' }, c).decision, 'deny');
  assert.strictEqual(decide('Read', { file_path: path.join(c.repo, '../outside.txt') }, c).decision, 'deny');
  assert.strictEqual(decide('Read', { file_path: path.join(c.repo, '.env') }, c).decision, 'deny');
  assert.strictEqual(decide('Read', { file_path: path.join(c.configDir, 'config.json') }, c).decision, 'deny');
  assert.strictEqual(decide('Glob', { pattern: '*', path: '/' }, c).decision, 'deny');
  assert.strictEqual(decide('Read', {}, c).decision, 'deny'); // Read needs an explicit file
});

test('symlinks cannot escape a linked folder', t => {
  const c = ctx();
  const outside = path.join(c.root, 'outside'); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
  try { fs.symlinkSync(outside, path.join(c.repo, 'link'), 'junction'); } catch (e) {
    if (e.code === 'EPERM') return t.skip('this account may not create links');
    throw e;
  }
  assert.strictEqual(decide('Read', { file_path: path.join(c.repo, 'link', 'secret.txt') }, c).decision, 'deny');
  assert.strictEqual(decide('Write', { file_path: path.join(c.repo, 'link', 'new.txt'), content: 'x' }, c).decision, 'deny');
});

test('writes: free in editable folders and the workspace; denied in read-only folders, brain, secrets and elsewhere', () => {
  const c = ctx();
  assert.strictEqual(decide('Edit', { file_path: path.join(c.repo, 'a.ts'), old_string: 'a', new_string: 'b' }, c).decision, 'allow');
  assert.strictEqual(decide('Write', { file_path: path.join(c.repo, 'package.json'), content: '{}' }, c).decision, 'allow');
  // read-only folder: a write offers "Allow editing" (autonomy off), or stays blocked (autonomy on)
  const up = decide('Write', { file_path: path.join(c.ro, 'a.md'), content: '' }, c);
  assert.strictEqual(up.decision, 'ask');
  assert.deepStrictEqual(up.upgrade, { folder: c.ro });
  assert.strictEqual(up.grantLabel, 'Allow editing');
  const blocked = decide('Write', { file_path: path.join(c.ro, 'a.md'), content: '' }, { ...c, fullAutonomy: true });
  assert.strictEqual(blocked.decision, 'deny');
  assert.match(blocked.reason, /Can edit.*Integrations & access/);
  assert.strictEqual(decide('Write', { file_path: path.join(c.ro, 'a.md'), content: '' }, { ...c, consult: true }).decision, 'deny');
  assert.strictEqual(decide('Write', { file_path: path.join(c.brainRoot, 'company.md'), content: '' }, c).decision, 'deny');
  assert.strictEqual(decide('Write', { file_path: path.join(c.workspace, 'draft.md'), content: '' }, c).decision, 'allow');
  assert.strictEqual(decide('Write', { file_path: path.join(c.brainRoot, 'files', 'legal', 'x.md'), content: '' }, c).decision, 'deny');
  assert.strictEqual(decide('Write', { file_path: path.join(c.repo, '.env'), content: 'X=1' }, c).decision, 'deny');
  assert.strictEqual(decide('Write', { file_path: path.join(c.root, 'outside.txt'), content: '' }, c).decision, 'deny');
  assert.strictEqual(decide('Edit', { file_path: path.join(c.repo, 'a.ts') }, ctx({ consult: true })).decision, 'deny');
});

test('commands (hands-off): building inside the project never asks', () => {
  const c = ctx();
  const fwd = c.repo.replace(/\\/g, '/');
  for (const cmd of [
    'ls', 'npm test', 'npm install left-pad', 'npm ci', 'npm run build', 'npx tsc --noEmit', 'git add -A && git commit -m "fix curl and vercel docs"',
    'git push', 'git push origin main', 'git pull', 'git fetch', 'git checkout -b feat', 'git stash', 'git reset --hard', 'git clean -fd',
    'rm -rf build', 'rm -rf node_modules && npm i', 'mv a.js b.js', 'cp -r src backup', 'mkdir x', 'echo hi > out.txt', "sed -i 's/a/b/' x.js",
    'node -e "console.log(1)"', 'node scripts/x.js', 'vercel deploy --prod', 'gh pr create --fill', 'curl https://example.com', 'curl http://localhost:3000/api',
    `cd "${fwd}" && npm test 2>&1 | tail -5`, 'grep -rn "/api/inbox" app', `ls "${c.workspace}"`, 'cat README.md >/dev/null',
    ...(process.platform === 'win32' ? [`cd ${fwd.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`)} && rm -rf dist`] : []),
  ]) assert.strictEqual(decide('Bash', { command: cmd }, c).decision, 'allow', cmd);
});

test('commands (hands-off): harm outside the project, system changes, secrets and solo-crew itself still ask', () => {
  const c = ctx();
  const outside = path.join(c.root, 'elsewhere'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'x.txt'), 'x');
  for (const cmd of [
    'rm -rf C:\\Windows\\System32', 'rm -rf /', 'rm -rf ~', 'rm -rf $HOME/docs', 'del %USERPROFILE%\\x', `rm "${path.join(outside, 'x.txt')}"`,
    `mv a.js "${outside}"`, 'rm -rf ../other-repo', `echo x > "${path.join(outside, 'y.txt')}"`, `cd "${outside}" && rm -rf .`,
    'rm -rf .', 'rm -rf *', `rm -rf "${c.repo}"`,
    'reg add HKLM\\x', 'setx PATH x', 'schtasks /create x', 'shutdown /s', 'diskpart', 'sudo npm i', 'format C:', 'ls && sudo rm x',
    'cat .env', 'printenv', 'curl -s http://127.0.0.1:4747/', 'ls ~/.solo-crew/projects',
  ]) assert.strictEqual(decide('Bash', { command: cmd }, c).decision, 'ask', cmd);
  // reading outside is not harm
  assert.strictEqual(decide('Bash', { command: `cat "${path.join(outside, 'x.txt')}"` }, c).decision, 'allow');
  // the role switch and consults still apply
  assert.strictEqual(decide('Bash', { command: 'ls' }, ctx({ commands: false })).decision, 'deny');
  assert.strictEqual(decide('Bash', { command: 'ls' }, ctx({ consult: true })).decision, 'deny');
});

test('commands: reading this project\'s own brain runs; other projects, private parts and writes still ask', () => {
  const c = ctx();
  const data = path.join(c.root, '.solo-crew');
  const brain = path.join(data, 'projects', 'solo-crew');
  for (const d of ['inbox', 'roles', 'conversations', path.join('..', 'other')]) fs.mkdirSync(path.join(brain, d), { recursive: true });
  fs.mkdirSync(path.join(data, 'me'), { recursive: true });
  fs.writeFileSync(path.join(brain, 'decisions.md'), '- x\n');
  fs.writeFileSync(path.join(data, 'me', 'private.md'), 'secret\n');
  fs.writeFileSync(path.join(brain, 'conversations', 'x.json'), '{}');
  c.brainRoot = brain; c.dataRoot = data;
  const b = brain.replace(/\\/g, '/');
  const allow = [
    `cd "${b}" && grep -nE '\\d{4}-\\d{2}-\\d{2} (from [a-z-]+:|\\[[a-z-]+\\])' inbox/*.md decisions.md roles/*.md | cut -c1-140`,
    `cat "${b}/decisions.md"`, `wc -l "${b}/decisions.md"`,
  ];
  for (const cmd of allow) assert.strictEqual(decide('Bash', { command: cmd }, c).decision, 'allow', cmd);
  const ask = [
    `cat "${path.join(data, 'me', 'private.md').replace(/\\/g, '/')}"`,       // your private list
    `ls "${path.join(data, 'projects', 'other').replace(/\\/g, '/')}"`,         // another project
    `cd "${b}" && grep -r secret .`,                                              // recursive: would reach private chats
    `cd "${b}" && cat conversations/legal/x.json`,                                // another role's chat
    `cd "${b}" && sed -i 's/a/b/' decisions.md`,                                  // writing the brain
    `cd "${b}" && echo x > decisions.md`,
  ];
  for (const cmd of ask) assert.strictEqual(decide('Bash', { command: cmd }, c).decision, 'ask', cmd);
});

test('the temp folder is free scratch space for commands and file tools', () => {
  const c = ctx();
  const t = path.join(c.root, 'systemp'); fs.mkdirSync(t);
  c.tempRoots = [t];
  const tf = t.replace(/\\/g, '/');
  for (const cmd of [
    `npm test > "${tf}/inbox-a.log" 2>&1; echo exit=$?; grep -E "^i (tests|pass|fail)" "${tf}/inbox-a.log" | head`,
    `rm -rf "${tf}/build-out"`, `cp -r src "${tf}/copy"`,
  ]) assert.strictEqual(decide('Bash', { command: cmd }, c).decision, 'allow', cmd);
  assert.strictEqual(decide('Write', { file_path: path.join(t, 'x.log'), content: 'x' }, c).decision, 'allow');
  assert.strictEqual(decide('Read', { file_path: path.join(t, 'x.log') }, c).decision, 'allow');
  assert.strictEqual(decide('Write', { file_path: path.join(t, '.env'), content: 'x' }, c).decision, 'deny'); // secrets still blocked
  assert.strictEqual(decide('Bash', { command: `rm -rf "${tf}"` }, c).decision, 'ask');                       // not the temp folder itself
  assert.strictEqual(decide('Write', { file_path: path.join(t, 'x.log'), content: 'x' }, { ...c, consult: true }).decision, 'deny');
  // Git Bash /tmp is the real temp folder on Windows
  if (process.platform === 'win32') {
    const real = { ...c, tempRoots: undefined };
    assert.strictEqual(decide('Bash', { command: 'npm test > /tmp/inbox-a.log 2>&1' }, real).decision, 'allow');
  }
});

test('commands in a folder the founder made read-only: only read-only ones run', () => {
  const r = ctx(); r.cwd = r.ro; r.folders = [{ path: r.ro, write: false }];
  assert.strictEqual(decide('Bash', { command: 'git status' }, r).decision, 'allow');
  assert.strictEqual(decide('Bash', { command: 'npm test' }, r).decision, 'ask');
  assert.strictEqual(decide('Bash', { command: 'rm x' }, r).decision, 'ask');
});

test('integrations: off-role denied, reads allowed, writes ask, read-only mode allows all', () => {
  const c = ctx();
  assert.strictEqual(decide('mcp__github__list_issues', {}, c).decision, 'allow');
  assert.strictEqual(decide('mcp__github__get_file_contents', {}, c).decision, 'allow');
  assert.strictEqual(decide('mcp__github__create_pull_request', {}, c).decision, 'ask');
  assert.strictEqual(decide('mcp__github__merge_pull_request', {}, c).decision, 'ask');
  assert.strictEqual(decide('mcp__neon__run_sql', {}, c).decision, 'allow'); // server enforces read-only
  const social = ctx({ integrations: { metricool: { readonly: false, label: 'Metricool' }, resend: { readonly: false, label: 'Resend' } } });
  assert.strictEqual(decide('mcp__metricool__getScheduledPosts', {}, social).decision, 'allow');
  assert.strictEqual(decide('mcp__metricool__getAnalyticsDataByMetrics', {}, social).decision, 'allow');
  assert.strictEqual(decide('mcp__metricool__createScheduledPost', {}, social).decision, 'ask');
  assert.strictEqual(decide('mcp__metricool__updateScheduledPost', {}, social).decision, 'ask');
  assert.strictEqual(decide('mcp__resend__send-email', {}, social).decision, 'ask');
  assert.strictEqual(decide('mcp__resend__list-domains', {}, social).decision, 'allow');
  assert.strictEqual(decide('mcp__metricool__getaway', {}, social).decision, 'ask'); // "getaway" is not a read verb + word
  assert.strictEqual(decide('mcp__stripe__list_charges', {}, c).decision, 'deny');
  assert.strictEqual(decide('mcp__github__create_pull_request', {}, ctx({ consult: true })).decision, 'deny');
  const g = ctx(); g.grants.tools.push('mcp__github__create_pull_request');
  assert.strictEqual(decide('mcp__github__create_pull_request', {}, g).decision, 'allow');
});

test('crew tools, web, unknown tools', () => {
  const c = ctx();
  assert.strictEqual(decide('mcp__crew__save_my_notes', {}, c).decision, 'allow');
  assert.strictEqual(decide('mcp__crew__save_my_notes', {}, ctx({ consult: true })).decision, 'deny');
  assert.strictEqual(decide('mcp__crew__read_brain_file', {}, ctx({ consult: true })).decision, 'allow');
  assert.strictEqual(decide('WebSearch', { query: 'x' }, c).decision, 'allow');
  assert.strictEqual(decide('WebFetch', { url: 'https://example.com/a' }, c).decision, 'allow'); // hands-off: public pages never ask
  assert.strictEqual(decide('Agent', {}, c).decision, 'deny');
  for (const u of ['http://localhost:4747/', 'http://127.0.0.1:4747/api/approvals/x', 'http://[::1]/', 'http://192.168.1.1/', 'http://10.0.0.5/', 'http://169.254.169.254/latest/meta-data'])
    assert.strictEqual(decide('WebFetch', { url: u }, c).decision, 'deny', u);
  const local = decide('Bash', { command: 'curl -s http://127.0.0.1:4747/' }, c);
  assert.strictEqual(local.risk, 'danger');
  assert.match(local.warning, /solo-crew itself/);
  assert.strictEqual(decide('mcp__vercel_builtin__list_projects', {}, c).decision, 'deny');
  // Vercel without a project scope fails closed (like GitHub without repos)
  assert.strictEqual(decide('mcp__vercel_builtin__list_projects', {}, ctx({ integrations: { __vercel: {} } })).decision, 'deny');
  assert.strictEqual(decide('mcp__vercel_builtin__list_projects', {}, ctx({ integrations: { __vercel: { scope: { projectId: 'prj_1' } } } })).decision, 'allow');
});

test('config: secrets file is private, secrets never listed, reserved ids avoided', () => {
  const dir = path.join(tmp(), 'cfg');
  const cfg = new Config(dir);
  const id = cfg.upsertIntegration({ type: 'github', name: 'GitHub', secret: 'ghp_supersecret1234', readonly: true, roles: ['engineer'] });
  assert.strictEqual(id, 'github');
  if (process.platform !== 'win32') {
    assert.strictEqual(fs.statSync(path.join(dir, 'config.json')).mode & 0o777, 0o600);
    assert.strictEqual(fs.statSync(dir).mode & 0o777, 0o700);
  }
  const listed = JSON.stringify(cfg.listIntegrations());
  assert.ok(!listed.includes('supersecret'));
  assert.match(listed, /••••1234/);
  // editing without a new secret keeps the old one
  cfg.upsertIntegration({ id, type: 'github', name: 'GitHub', secret: '', roles: ['engineer', 'qa'] });
  assert.strictEqual(new Config(dir).getIntegration('github').secret, 'ghp_supersecret1234');
  assert.strictEqual(cfg.upsertIntegration({ type: 'mcp', name: 'crew', url: 'https://x.example/mcp' }), 'crew-1');
  assert.throws(() => cfg.upsertIntegration({ type: 'mcp', name: 'x', url: 'http://evil.example/mcp' }), /https/);
  assert.throws(() => cfg.upsertIntegration({ type: 'neon', name: 'n' }), /required/);
  assert.strictEqual(cfg.upsertIntegration({ type: 'metricool', secret: 'mc_key', roles: ['marketing'] }), 'metricool');
  assert.strictEqual(cfg.upsertIntegration({ type: 'resend', secret: 're_key', roles: ['support'] }), 'resend');
  assert.throws(() => cfg.upsertIntegration({ type: 'mcp', name: 'h', url: 'https://x.example', headerName: 'Bad Header:' }), /Header name/);
});

test('config: dangerous folders cannot be linked', () => {
  const t = tmp();
  assert.throws(() => validateFolder('/', t), /whole disk/);
  assert.throws(() => validateFolder(os.homedir(), t), /home folder/);
  assert.throws(() => validateFolder('relative/path', t), /absolute/);
  assert.throws(() => validateFolder(path.join(t, 'nope'), t), /does not exist/);
  assert.throws(() => validateFolder(t, path.join(t, 'cfg')), /private config/);
  const ok = path.join(t, 'proj'); fs.mkdirSync(ok);
  assert.strictEqual(validateFolder(ok, path.join(t, 'cfg')), ok);
});

test('chief of staff sees the live team access map (no secrets)', () => {
  const { AgentCrew } = require('../app/engine-agent');
  const { Brain } = require('../app/brain');
  const { loadRoles } = require('../app/agents');
  const t = tmp();
  const repo = path.join(t, 'repo'); fs.mkdirSync(repo);
  const cfg = new Config(path.join(t, 'cfg'));
  cfg.setRoleAccess('engineer', { folders: [{ path: repo, write: true }], commands: true });
  cfg.upsertIntegration({ type: 'github', secret: 'github_pat_SECRET', readonly: true, roles: ['engineer', 'legal'] });
  const brain = new Brain(path.join(t, 'brain'), path.join(__dirname, '..', 'templates', 'company'));
  brain.seed();
  const crew = new AgentCrew({ roles: loadRoles(path.join(__dirname, '..', 'agents')), brain, config: cfg, approvals: {} });
  const sp = crew.systemPromptFor('chief-of-staff', { consult: null, access: cfg.roleAccess('chief-of-staff'), integrations: [], workspace: t });
  assert.strictEqual(sp.snapshot, false); // rebuilt every message
  const prompt = sp.prompt ?? sp.append;
  assert.match(prompt, /Integrations & access/);
  assert.match(prompt, new RegExp(`engineer.*${repo.replace(/[\\/]/g, '.')} \\(can edit\\); can run commands.*github \\(read-only\\)`));
  assert.match(prompt, /`legal`.*services: github \(read-only\)/);
  assert.match(prompt, /`marketing`.*brain and web only/);
  assert.doesNotMatch(prompt, /SECRET/);
});

test('law sources and any other public page open without approval', () => {
  const { decide } = require('../app/gate');
  const c = { role: 'legal', consult: false, workspace: [], brainDir: '/tmp/b', configDir: '/tmp/c', grants: { tools: [], domains: [] }, integrations: {} };
  for (const u of ['https://www.boe.es/buscar/act.php?id=BOE-A-2018-16673', 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32016R0679', 'https://www.legislation.gov.uk/ukpga/2018/12'])
    assert.strictEqual(decide('WebFetch', { url: u }, c).decision, 'allow', u);
  assert.strictEqual(decide('WebFetch', { url: 'https://www.boe.es/x' }, { ...c, consult: true }).decision, 'allow');
  for (const u of ['https://boe.es.evil.com/x', 'https://notboe.es/x'])
    assert.strictEqual(decide('WebFetch', { url: u }, c).decision, 'allow', u); // public, like any other site
});
