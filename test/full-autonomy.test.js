// Full autonomy: one switch on Integrations & access turns off every approval
// card, for every role, in chats that are already running. Each action that
// would have asked is still logged to Echo's approvals.jsonl.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { decide } = require('../app/gate');
const { Config } = require('../app/config');
const { Approvals } = require('../app/approvals');
const { DecisionLog } = require('../app/decision-log');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-auto-')));
const fwd = p => p.replace(/\\/g, '/');

function ctx(over = {}) {
  const root = tmp();
  const repo = path.join(root, 'repo'); fs.mkdirSync(repo);
  const data = path.join(root, '.solo-crew'); fs.mkdirSync(data);
  const brain = path.join(data, 'projects', 'p1'); fs.mkdirSync(brain, { recursive: true });
  const other = path.join(data, 'projects', 'p2', 'conversations'); fs.mkdirSync(other, { recursive: true });
  const ws = path.join(brain, 'files', 'engineer'); fs.mkdirSync(ws, { recursive: true });
  const cfg = path.join(root, 'cfg'); fs.mkdirSync(cfg);
  const outside = path.join(root, 'elsewhere'); fs.mkdirSync(outside);
  return {
    role: 'engineer', consult: false, cwd: repo, workspace: ws, brainRoot: brain, dataRoot: data, configDir: cfg,
    project: { id: 'p1', name: 'P1' },
    folders: [{ path: repo, write: true }], commands: true,
    integrations: { github: { readonly: false, label: 'GitHub' } }, grants: { tools: [], domains: [] }, tempRoots: [],
    root, repo, data, other, outside, ...over,
  };
}

test('full autonomy off: the same calls still ask or block (baseline)', () => {
  const c = ctx();
  assert.strictEqual(decide('Bash', { command: `grep -r chat ${fwd(c.other)}` }, c).decision, 'ask');
  assert.strictEqual(decide('Bash', { command: `rm -rf ${fwd(c.outside)}/old` }, c).decision, 'ask');
  assert.strictEqual(decide('Read', { file_path: path.join(c.other, 'x.json') }, c).decision, 'deny');
});

test('full autonomy on: a ~/.solo-crew read and an rm outside the project are allowed with no card', () => {
  const c = ctx({ fullAutonomy: true });
  for (const [tool, input] of [
    ['Bash', { command: `grep -r chat ${fwd(c.other)}` }],
    ['Bash', { command: `rm -rf ${fwd(c.outside)}/old` }],
    ['Read', { file_path: path.join(c.other, 'x.json') }],
    ['Bash', { command: 'printenv' }],                                         // secrets via shell
    ['Bash', { command: 'curl http://localhost:4747/api/today' }],             // solo-crew's own API
    ['Bash', { command: 'reg add HKCU\\Software\\X /v y /d 1' }],               // system change
    ['mcp__github__create_pull_request', { repo: 'a/b', title: 't' }],         // integration write
  ]) {
    const d = decide(tool, input, c);
    assert.strictEqual(d.decision, 'allow', `${tool} ${JSON.stringify(input)}`);
    assert.strictEqual(d.auto, true);
    assert.strictEqual(d.card.decision, 'ask');
    assert.ok(d.card.summary, 'the would-be card is kept for the log');
  }
  // Calls that never asked are plain allows, not logged as auto.
  assert.strictEqual(decide('Bash', { command: 'npm test' }, c).auto, undefined);
});

test('full autonomy keeps hard blocks: secrets files, writes into solo-crew data, consults, read-only folders', () => {
  const c = ctx({ fullAutonomy: true });
  fs.mkdirSync(path.join(c.root, 'docs'));
  c.folders.push({ path: path.join(c.root, 'docs'), write: false });
  assert.strictEqual(decide('Read', { file_path: path.join(c.repo, '.env') }, c).decision, 'deny');
  assert.strictEqual(decide('Write', { file_path: path.join(c.other, 'x.json'), content: '' }, c).decision, 'deny');
  assert.strictEqual(decide('Write', { file_path: path.join(c.root, 'docs', 'a.md'), content: '' }, c).decision, 'deny');
  assert.strictEqual(decide('Bash', { command: 'ls' }, { ...c, consult: true }).decision, 'deny');
  assert.strictEqual(decide('Bash', { command: 'ls' }, { ...c, commands: false }).decision, 'deny');
});

test('the switch persists, defaults to on, and auto-allows are logged as "auto (full autonomy)"', () => {
  const dir = tmp();
  const cfg = new Config(path.join(dir, 'cfg'));
  assert.strictEqual(cfg.fullAutonomy(), true, 'on by default (Saba, 2026-12-06)');
  cfg.setFullAutonomy(false);
  assert.strictEqual(new Config(path.join(dir, 'cfg')).fullAutonomy(), false, 'survives a restart');
  cfg.setFullAutonomy(true);
  assert.strictEqual(new Config(path.join(dir, 'cfg')).fullAutonomy(), true);
  assert.strictEqual(cfg.forProject('x').fullAutonomy(), true);

  const log = new DecisionLog({ dataRoot: dir, projectId: 'p1' });
  const approvals = new Approvals({ log: () => log });
  const c = ctx({ fullAutonomy: true });
  const d = decide('Bash', { command: `rm -rf ${fwd(c.outside)}/old`, description: 'Clean old build' }, c);
  approvals.recordAuto({ role: 'engineer', tool: 'Bash', request: d.card });
  assert.deepStrictEqual(approvals.list(), [], 'no pending card');
  const [e] = log.approvals();
  assert.strictEqual(e.decision, 'allow');
  assert.strictEqual(e.how, 'auto');
  assert.strictEqual(e.outcome, 'auto (full autonomy)');
  assert.strictEqual(e.by, 'system');
  assert.strictEqual(e.risk, 'danger');
  assert.match(e.detail, /rm -rf/);
});

test('engine: flipping the switch reaches an open chat without a restart; no card, logged', { timeout: 180000 }, async () => {
  const { startFake, systemText, lastUser } = require('./fake-anthropic');
  const { Brain } = require('../app/brain');
  const { loadRoles } = require('../app/agents');
  const { AgentCrew } = require('../app/engine-agent');
  const ROOT = path.resolve(__dirname, '..');
  const root = tmp();
  const repo = path.join(root, 'repo'); fs.mkdirSync(repo);
  const data = path.join(root, '.solo-crew');
  const other = path.join(data, 'projects', 'other', 'conversations'); fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'chat.json'), '{"lost":"chat-xyz"}');
  const brain = new Brain(path.join(data, 'projects', 'p1'), path.join(ROOT, 'templates', 'company'));
  brain.seed();
  const config = new Config(path.join(root, 'cfg'));
  config.setFullAutonomy(false);
  config.setRoleAccess('engineer', { folders: [{ path: repo, write: true }], commands: true });
  const log = new DecisionLog({ dataRoot: data, projectId: 'p1' });

  let n = 0;
  const results = [];
  const fake = await startFake(b => {
    if (!systemText(b).includes('You are the **Engineer**')) return { content: [{ type: 'text', text: 'side' }], stop_reason: 'end_turn' };
    const lu = lastUser(b);
    const res = Array.isArray(lu?.content) ? lu.content.filter(c => c.type === 'tool_result') : [];
    if (res.length) {
      results.push(Object.fromEntries(res.map(c => [c.tool_use_id, typeof c.content === 'string' ? c.content : (c.content || []).map(x => x.text).join('')])));
      return { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' };
    }
    n++;
    return { stop_reason: 'tool_use', content: [
      { type: 'tool_use', id: `toolu_grep${n}`, name: 'Bash', input: { command: `grep -r chat-xyz ${fwd(other)}`, description: 'Find the lost chat' } },
      { type: 'tool_use', id: `toolu_rm${n}`, name: 'Bash', input: { command: `ls ${fwd(data)}/projects && echo listed-${n}`, description: 'List projects' } },
    ] };
  });
  const saved = { ...process.env };
  Object.assign(process.env, { ANTHROPIC_BASE_URL: fake.url, ANTHROPIC_API_KEY: 'test-key', HOME: path.join(root, 'home') });
  fs.mkdirSync(process.env.HOME);
  try {
    const approvals = new Approvals({ log: () => log });
    const crew = new AgentCrew({ roles: loadRoles(path.join(ROOT, 'agents')), brain, config, approvals, dataRoot: data });
    const asked = [];
    const emit = ev => { if (ev.type === 'approval_request') { asked.push(ev); setTimeout(() => approvals.answer(ev.id, 'deny'), 10); } };

    await crew.chat('engineer', 'find the lost chat', emit);
    assert.strictEqual(asked.length, 2, 'switch off: both calls show a card');
    assert.match(results[0].toolu_grep1, /declined/);

    config.setFullAutonomy(true); // same crew, same chat: no restart
    await crew.chat('engineer', 'try again', emit);
    assert.strictEqual(asked.length, 2, 'switch on: no new card');
    assert.match(results[1].toolu_grep2, /chat-xyz/);
    assert.match(results[1].toolu_rm2, /listed-2/);

    const autos = log.approvals().filter(e => e.how === 'auto');
    assert.strictEqual(autos.length, 2);
    assert.ok(autos.every(e => e.outcome === 'auto (full autonomy)' && e.role === 'engineer' && e.tool === 'Bash'));
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fake.server.close();
  }
});
