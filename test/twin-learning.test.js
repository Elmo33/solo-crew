// Twin learning L0–L2 (files/architect/design-twin-learning.md):
// versioned learned/ store, prompt order, voice from the manager's own words
// kept verbatim, priorities from corrections counted by code, never from
// Full-autonomy "auto" approvals.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Echo } = require('../app/echo');
const { LearnedStore, parseProfile, contradicts } = require('../app/echo/learned');
const { collectSignals } = require('../app/echo/signals');
const { DecisionLog } = require('../app/decision-log');
const { Brain } = require('../app/brain');

const ROOT = path.resolve(__dirname, '..');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-twin-')));
const privateCheck = t => (/retention bonus|salary/i.test(t) ? 'private topic: pay' : null);

function setup({ answers = [], alerts = [] } = {}) {
  const root = tmp();
  const brain = new Brain(path.join(root, 'projects', 'p1'), path.join(ROOT, 'templates', 'company'));
  brain.seed();
  const calls = [];
  const model = async (system, prompt) => { calls.push({ system, prompt }); return answers.length ? answers.shift() : '{"verdict":"approve","reason":"fine","rule":""}'; };
  const log = new DecisionLog({ dataRoot: root, projectId: 'p1', check: privateCheck });
  const echo = Echo.forProject({ dataRoot: root, projectId: 'p1', check: privateCheck, model, brain, roles: () => ['engineer', 'designer'], log, alerts: () => alerts });
  return { root, brain, echo, store: echo.store, calls, log };
}
const msg = (text, extra = {}) => ({ role: 'user', text, from: 'founder', ts: new Date(Date.now() - 1000).toISOString(), ...extra });

// ------------------------------------------------------------------- L0
test('L0: each version is its own immutable file; index.json holds current, paused, undone', () => {
  const { store } = setup();
  const v1 = store.saveStyle({ profile: { voice: ['short, lowercase'], priorities: [], samples: ['why do istill see this'] }, basedOn: 3 });
  const v2 = store.saveStyle({ profile: { voice: ['short, lowercase', 'swears when tired'], priorities: [{ text: 'hates approval cards', n: 4 }], samples: [] } });
  const dir = path.join(store.dir, 'learned');
  assert.deepStrictEqual(fs.readdirSync(dir).filter(f => f.endsWith('.md')).sort(), ['v0001.md', 'v0002.md']);
  const before = fs.readFileSync(path.join(dir, 'v0002.md'), 'utf8');
  assert.match(before, /## Priorities\n- hates approval cards \(4\)/);

  store.undoStyle(v2.version);
  let ix = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  assert.deepStrictEqual([ix.current, ix.undone], [1, [2]]);
  assert.strictEqual(store.style().version, v1.version);
  store.redoStyle(v2.version);
  assert.strictEqual(store.style().version, 2);
  store.updateSettings({ paused: true });
  ix = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  assert.strictEqual(ix.paused, true);
  assert.strictEqual(store.settings().paused, true);
  store.updateSettings({ paused: false });
  assert.strictEqual(store.settings().paused, false);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'v0002.md'), 'utf8'), before, 'undo/redo/pause never rewrite a version');
  assert.ok(!('paused' in JSON.parse(fs.readFileSync(store.file('settings.json'), 'utf8'))));
});

test('L0: validation: caps, private lines and rule contradictions dropped; samples verbatim, never cut', () => {
  const { store } = setup();
  store.savePersonality({ description: '', rules: ['Escalate anything that costs money'] });
  const long = 'x'.repeat(201);
  const v = store.saveStyle({ profile: {
    voice: Array.from({ length: 12 }, (_, i) => `trait ${i}`).concat(['talks about his salary']),
    priorities: [{ text: 'never escalate things that cost money', n: 3 }, { text: 'wants IDE-like UX', n: 2 }],
    samples: ['horrible UI, why couldnt it be just open project like a normal IDE', 'I ame xtremely tired of click allow, nobody reads this shit', long, 'two\nlines', 'my retention bonus'],
  } });
  assert.strictEqual(v.sections.voice.length, 8);
  assert.deepStrictEqual(v.sections.priorities.map(p => p.text), ['wants IDE-like UX']);
  assert.deepStrictEqual(v.sections.samples, ['horrible UI, why couldnt it be just open project like a normal IDE', 'I ame xtremely tired of click allow, nobody reads this shit']);
  assert.ok(contradicts('never escalate things that cost money', ['Escalate anything that costs money']));
  assert.ok(!contradicts('escalates money stuff fast', ['Escalate anything that costs money']));
});

test('L0: nothing valid left = old version stays, error logged', () => {
  const { store } = setup();
  store.saveStyle({ profile: { voice: ['ok'], priorities: [], samples: [] } });
  assert.strictEqual(store.saveStyle({ profile: { voice: ['my salary'], priorities: [], samples: [] } }), null);
  assert.strictEqual(store.style().version, 1);
  assert.match(fs.readFileSync(path.join(store.dir, 'learned', 'errors.jsonl'), 'utf8'), /nothing valid/);
});

test('L0: the Phase 1 style.jsonl is imported once, undone state kept', () => {
  const { store } = setup();
  fs.mkdirSync(store.dir, { recursive: true });
  fs.writeFileSync(store.file('style.jsonl'), [
    { version: 1, at: '2026-12-05T00:00:00Z', profile: '- hates clutter', basedOn: 20, changes: { added: [], removed: [] } },
    { version: 2, at: '2026-12-06T00:00:00Z', profile: '- hates clutter\n- swears', basedOn: 40, changes: { added: [], removed: [] } },
    { undo: 2 },
  ].map(x => JSON.stringify(x)).join('\n') + '\n');
  const fresh = new LearnedStore({ dir: store.dir, legacy: () => store.legacyStyle() });
  assert.strictEqual(fresh.versions().length, 2);
  assert.strictEqual(fresh.current().version, 1);
  assert.deepStrictEqual(fresh.current().sections.voice, ['hates clutter']);
});

test('L0: prompt order is rules > Priorities > Voice > samples > reply; Twin writes in the learned voice', async () => {
  const { echo, store, calls } = setup();
  store.savePersonality({ description: 'Solo founder.', rules: ['No clutter'] });
  await echo.review({ role: 'engineer', reply: 'Done.' });
  assert.doesNotMatch(calls[0].system, /exactly the way the founder writes/, 'no learned voice yet: no voice instruction');
  store.saveStyle({ profile: { voice: ['lowercase, swears'], priorities: [{ text: 'hates approval cards', n: 6 }], samples: ['nobody reads this shit'] } });
  await echo.review({ role: 'engineer', userText: 'fix it', reply: 'Refactored the modal.' });
  const { system, prompt } = calls[1];
  const at = s => system.indexOf(s);
  assert.ok(at('No clutter') < at('hates approval cards (6)'));
  assert.ok(at('hates approval cards') < at('lowercase, swears'));
  assert.ok(at('lowercase, swears') < at('nobody reads this shit'));
  assert.match(system, /typical typos[\s\S]*Keep "verdict" and "rule" plain/);
  assert.match(prompt, /<reply>\nRefactored the modal\.\n<\/reply>/);
});

test('parseProfile reads the three sections and the counts', () => {
  const p = parseProfile('## Voice\n- a\n## Priorities\n- b (3)\n## Voice samples\n- c  with  spaces');
  assert.deepStrictEqual(p, { voice: ['a'], priorities: [{ text: 'b', n: 3 }], samples: ['c  with  spaces'] });
});

// ------------------------------------------------------------------- L1
test('L1: learns only from the manager\'s own short messages; samples copied as typed', async () => {
  const answer = '## Voice\n- types fast, skips apostrophes\n## Priorities\n- wants fewer clicks [m1]\n## Voice samples\n1, 2';
  const { echo, store, brain, calls } = setup({ answers: [answer] });
  brain.saveConversation('engineer', { messages: [
    msg('why do istill see this, it should be automatic'),
    msg('x'.repeat(1600)),
    msg('look:\n```js\nconst a = 1\n```'),
    msg('Twin asked for changes, cut it', { author: 'echo' }),
    { role: 'assistant', text: 'agent reply', ts: new Date().toISOString() },
    msg('my salary is private dont learn it'),
  ] });
  brain.saveConversation('designer', { messages: [msg('horrible UI, why couldnt it be just open project like a normal IDE')] });
  const v = await echo.refreshStyle();
  const sent = calls[0].prompt;
  assert.match(sent, /why do istill see this/);
  assert.doesNotMatch(sent, /x{1600}|const a = 1|cut it|agent reply|salary/);
  assert.deepStrictEqual(v.sections.voice, ['types fast, skips apostrophes']);
  // samples are the exact messages, typos included, never the model's wording
  assert.ok(v.sections.samples.includes('why do istill see this, it should be automatic'));
  assert.ok(v.sections.samples.includes('horrible UI, why couldnt it be just open project like a normal IDE'));
  assert.deepStrictEqual(v.sections.priorities, [{ text: 'wants fewer clicks', n: 1 }]);
  assert.strictEqual(store.settings().seen, 0);
});

// ------------------------------------------------------------------- L2
test('L2: Full-autonomy "auto" approvals are ignored; manual ones, disagreements and alert outcomes count', () => {
  const { log } = setup();
  for (let i = 0; i < 30; i++) log.recordApproval({ role: 'engineer', tool: 'Bash', request: { summary: 'rm -rf build' }, decision: 'allow', how: 'auto' });
  log.recordApproval({ role: 'devops', tool: 'Bash', request: { summary: 'vercel deploy --prod' }, decision: 'deny', how: 'founder' });
  log.recordApproval({ role: 'devops', tool: 'Bash', request: { summary: 'x' }, decision: 'deny', how: 'timeout' });
  log.recordDisagreement({ role: 'content', echoVerdict: 'approve', founderVerdict: 'changes', note: 'too salesy' });
  log.recordDisagreement({ role: 'engineer', echoVerdict: 'escalate', founderVerdict: 'approve', note: 'Not needed' });
  const alerts = [{ role: 'qa', title: 'Flaky test', outcome: 'disregarded', resolvedAt: new Date().toISOString() }, { role: 'qa', title: 'unread' }];
  const ev = collectSignals({ log, alerts, check: privateCheck });
  const keys = ev.map(e => e.key).sort();
  assert.deepStrictEqual(keys, ['alert:qa:disregarded', 'approval:devops:deny', 'disagree:content:approve>changes', 'notneeded:engineer']);
  assert.ok(!ev.some(e => e.key.startsWith('approval:engineer')), 'auto rows never count');
  assert.deepStrictEqual(ev.find(e => e.key === 'disagree:content:approve>changes').examples, ['too salesy']);
});

test('L2: priority counts come from code, not the model; ungrounded ones dropped; stale ones drop after 3 refreshes', async () => {
  const reply = '## Priorities\n- hates salesy copy (99) [e1]\n- loves rockets\n## Voice\n- blunt';
  const keep = '## Priorities\n- hates salesy copy\n## Voice\n- blunt';
  const { echo, log, brain } = setup({ answers: [reply, keep, keep, keep] });
  brain.saveConversation('engineer', { messages: [msg('keep it short and stop the fluff please')] });
  log.recordDisagreement({ role: 'content', echoVerdict: 'approve', founderVerdict: 'changes', note: 'too salesy' });
  log.recordDisagreement({ role: 'content', echoVerdict: 'approve', founderVerdict: 'changes', note: 'still salesy' });
  const v1 = await echo.refreshStyle();
  assert.deepStrictEqual(v1.sections.priorities, [{ text: 'hates salesy copy', n: 2 }]);
  const v2 = await echo.refreshStyle(); // no new evidence: stale 1
  assert.deepStrictEqual(v2.sections.priorities, [{ text: 'hates salesy copy', n: 2 }]);
  await echo.refreshStyle(); // stale 2
  const v4 = await echo.refreshStyle(); // stale 3: dropped
  assert.deepStrictEqual(v4.sections.priorities, []);
});

test('L2: 5 corrections trigger a refresh while on; "I disagree" is a correction; paused blocks it', async () => {
  const { echo, store, brain, calls } = setup({ answers: ['{"verdict":"approve","reason":"ok","rule":""}', '- blunt'] });
  brain.saveConversation('engineer', { messages: [msg('stop asking me to click allow')] });
  store.savePersonality({ description: 'x', rules: [] });
  store.updateSettings({ enabled: true, paused: true });
  for (let i = 0; i < 6; i++) echo.noteCorrection();
  assert.strictEqual(echo.styleRunning, null, 'paused: no refresh');
  store.updateSettings({ paused: false });
  store.resetSeen();
  const v = await echo.review({ role: 'engineer', reply: 'Done.' });
  for (let i = 0; i < 4; i++) echo.noteCorrection();
  assert.strictEqual(echo.styleRunning, null);
  echo.disagree({ id: v.id, founderVerdict: 'changes' });
  await echo.styleRunning;
  assert.strictEqual(calls.length, 2, 'one review + one learning call');
  assert.match(calls[1].prompt, /Overruled Twin on engineer/);
  assert.strictEqual(store.style().version, 1);
});
