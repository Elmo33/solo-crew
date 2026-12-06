// Echo Phase 0: approval-card decisions and "I disagree" are persisted.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Approvals } = require('../app/approvals');
const { DecisionLog, ECHO_NAME } = require('../app/decision-log');
const { Brain } = require('../app/brain');
const { Memory } = require('../app/memory');

const ROOT = path.join(__dirname, '..');
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crew-echo-'));

function setup() {
  const home = tmpDir();
  const brain = new Brain(path.join(home, 'projects', 'p1'), path.join(ROOT, 'templates'), { meRoot: path.join(home, 'me') });
  brain.seed();
  const memory = new Memory(brain);
  memory.init();
  fs.writeFileSync(brain.resolve('private.md'), '# Private\n\n## Never share\n- Pay. keywords: retention bonus, salary\n');
  const log = new DecisionLog({ dataRoot: home, projectId: 'p1', check: t => memory.check(t) });
  return { home, brain, log };
}

test('user-facing name constant is Twin', () => assert.strictEqual(ECHO_NAME, 'Twin'));

test('founder answer is appended with role, tool, summary and decision', async () => {
  const { log } = setup();
  const approvals = new Approvals({ log: () => log });
  const events = [];
  const p = approvals.request({ role: 'engineer', tool: 'Bash', request: { summary: 'Delete C:/old', detail: 'rm -rf C:/old', risk: 'danger', grantKey: 'cmd:rm', grantLabel: 'Always allow rm' }, emit: e => events.push(e) });
  const [card] = approvals.list();
  assert.ok(approvals.answer(card.id, 'deny'));
  assert.strictEqual(await p, 'deny');
  const [e] = log.approvals();
  assert.strictEqual(e.role, 'engineer');
  assert.strictEqual(e.tool, 'Bash');
  assert.strictEqual(e.summary, 'Delete C:/old');
  assert.strictEqual(e.detail, 'rm -rf C:/old');
  assert.strictEqual(e.decision, 'deny');
  assert.strictEqual(e.how, 'founder');
  assert.strictEqual(e.by, 'founder');
  assert.strictEqual(e.project, 'p1');
  assert.ok(e.at && e.decidedAt);
});

test('log is append-only across answers', async () => {
  const { log } = setup();
  const approvals = new Approvals({ log: () => log });
  for (const d of ['allow', 'always', 'deny']) {
    const p = approvals.request({ role: 'qa', tool: 'Edit', request: { summary: d, grantKey: 'edit:x' }, emit: () => {} });
    approvals.answer(approvals.list()[0].id, d);
    await p;
  }
  assert.deepStrictEqual(log.approvals().map(e => e.decision), ['allow', 'always', 'deny']);
});

test('timeout and abort are logged as system, not founder', async () => {
  const { log } = setup();
  const approvals = new Approvals({ log: () => log });
  await approvals.request({ role: 'qa', tool: 'Bash', request: { summary: 'slow' }, emit: () => {}, timeoutMs: 5 });
  const ac = new AbortController();
  const p = approvals.request({ role: 'qa', tool: 'Bash', request: { summary: 'stopped' }, emit: () => {}, signal: ac.signal });
  ac.abort();
  await p;
  assert.deepStrictEqual(log.approvals().map(e => [e.how, e.by, e.decision]), [['timeout', 'system', 'deny'], ['aborted', 'system', 'deny']]);
});

test('private.md keywords and secrets are redacted, never stored', async () => {
  const { log } = setup();
  const approvals = new Approvals({ log: () => log });
  const key = 'sk-ant-' + 'a'.repeat(30);
  const p = approvals.request({ role: 'finance', tool: 'Write', request: { summary: 'Save my salary sheet', detail: `export KEY=${key}` }, emit: () => {} });
  approvals.answer(approvals.list()[0].id, 'allow');
  await p;
  const raw = fs.readFileSync(log.approvalsFile, 'utf8');
  assert.ok(!/salary/i.test(raw), raw);
  assert.ok(!raw.includes(key), raw);
  assert.match(raw, /\[redacted: /);
});

test('the log lives outside the brain, so brain tools cannot read it', () => {
  const { brain, log } = setup();
  assert.ok(!log.approvalsFile.startsWith(brain.root + path.sep));
  const rel = path.relative(brain.root, log.approvalsFile);
  assert.throws(() => brain.resolve(rel), /outside the company brain/);
});

test('a broken log never blocks the approval', async () => {
  const approvals = new Approvals({ log: () => ({ recordApproval() { throw new Error('disk full'); } }) });
  const err = console.error; console.error = () => {};
  try {
    const p = approvals.request({ role: 'qa', tool: 'Bash', request: { summary: 'x' }, emit: () => {} });
    approvals.answer(approvals.list()[0].id, 'allow');
    assert.strictEqual(await p, 'allow');
  } finally { console.error = err; }
});

test('without a log (tests, old callers) approvals still work', async () => {
  const approvals = new Approvals();
  const p = approvals.request({ role: 'qa', tool: 'Bash', request: { summary: 'x' }, emit: () => {} });
  approvals.answer(approvals.list()[0].id, 'allow');
  assert.strictEqual(await p, 'allow');
});

test('disagree log format: founder override of an Echo verdict', () => {
  const { log } = setup();
  const e = log.recordDisagreement({ role: 'content', chatId: 'c1', output: 'the reply text', echoVerdict: 'approve', echoReason: 'fine', echoRule: 'no hype', founderVerdict: 'changes', note: 'too salesy' });
  assert.strictEqual(e.by, 'founder');
  assert.strictEqual(e.outputHash.length, 16);
  assert.ok(!JSON.stringify(log.disagreements()).includes('the reply text'), 'reply text is hashed, not copied');
  assert.deepStrictEqual(log.disagreements().map(d => [d.echoVerdict, d.founderVerdict, d.note]), [['approve', 'changes', 'too salesy']]);
  assert.throws(() => log.recordDisagreement({ echoVerdict: 'approve', founderVerdict: 'yes' }), /founderVerdict/);
  assert.match(log.recordDisagreement({ echoVerdict: 'escalate', founderVerdict: 'approve', note: 'my retention bonus' }).note, /redacted/);
});

test('bad project ids cannot escape the echo folder', () => {
  assert.throws(() => new DecisionLog({ dataRoot: tmpDir(), projectId: '../x' }), /bad project id/);
});

// Hard rule 2: no code path from an Echo verdict to Approvals.answer.
test('only the founder endpoint in server.js answers approval cards', () => {
  const appDir = path.join(ROOT, 'app');
  const callers = {};
  const walk = dir => {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, f.name);
      if (f.isDirectory()) { if (f.name !== 'public') walk(full); continue; }
      if (!f.name.endsWith('.js')) continue;
      const n = (fs.readFileSync(full, 'utf8').match(/approvals\??\.answer\s*\(/gi) || []).length;
      if (n) callers[path.relative(appDir, full).split(path.sep).join('/')] = n;
    }
  };
  walk(appDir);
  assert.deepStrictEqual(callers, { 'server.js': 1 });
  assert.ok(!/require\(['"]\.\/approvals['"]\)/.test(fs.readFileSync(path.join(appDir, 'decision-log.js'), 'utf8')));
});
