const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Brain } = require('../app/brain');
const { Memory } = require('../app/memory');
const { Business } = require('../app/business');
const { Usage } = require('../app/usage');
const { Config } = require('../app/config');
const { Automations, nextRun, TEMPLATES } = require('../app/automations');
const { handleBrainTool, brainContext, loadRoles } = require('../app/agents');

const ROOT = path.resolve(__dirname, '..');
const roles = loadRoles(path.join(ROOT, 'agents'));
function fresh() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-biz-')));
  const brain = new Brain(path.join(dir, 'brain'), path.join(ROOT, 'templates', 'company'));
  brain.seed();
  const memory = new Memory(brain); memory.init();
  return { dir, brain, memory, biz: new Business(brain, memory), config: new Config(path.join(dir, 'cfg')) };
}

test('metrics keep history, daily trend and change; private names refused', () => {
  const { brain, biz } = fresh();
  biz.recordMetric({ name: 'Signups', value: 480000, at: '2026-12-03T22:00:00Z', by: 'engineer' });
  biz.recordMetric({ name: 'Signups', value: '495,000', at: '2026-12-04T22:00:00Z', by: 'engineer' });
  const m = biz.recordMetric({ name: 'signups', value: 498500, note: 'slowing', by: 'engineer' });
  assert.strictEqual(m.latest, 498500);
  assert.strictEqual(m.change, 3500);
  assert.strictEqual(m.series.length, 3);
  assert.match(brain.read('metrics.md'), /\| Signups \| 498\.5k \| \+3500 \|/);
  assert.throws(() => biz.recordMetric({ name: 'My salary', value: 1 }), /private/);
  assert.throws(() => biz.recordMetric({ name: 'x', value: 'lots' }), /not a number/);
});

test('pipeline upserts by name, validates, and lists due follow-ups', () => {
  const { brain, biz } = fresh();
  biz.upsert({ name: 'Equals', kind: 'partner', stage: 'won', next: 'banner live 1 week' }, 'marketing');
  biz.upsert({ name: '1soul', kind: 'partner', stage: 'negotiating', next: 'send counter-offer', followUp: '2026-12-01' }, 'legal');
  const again = biz.upsert({ name: '1SOUL', notes: 'asked for proof of the $10M valuation' }, 'chief-of-staff');
  assert.strictEqual(biz.pipeline().length, 2);
  assert.strictEqual(again.stage, 'negotiating');
  assert.deepStrictEqual(biz.due('2026-12-05').map(i => i.name), ['1soul']); // won deals never due
  assert.match(brain.read('pipeline.md'), /## Negotiating\n- \*\*1soul\*\*, partner\. Next: send counter-offer\. Follow up 2026-12-01/);
  assert.throws(() => biz.upsert({ name: 'x', stage: 'maybe' }), /stage must be/);
  assert.throws(() => biz.upsert({ name: 'x', followUp: 'next week' }), /follow-up date/);
  assert.match(brain.read('changelog.md'), /pipeline: added Equals/);
});

test('agents use the tools; numbers and deals show up in every role\'s context', () => {
  const { brain, memory } = fresh();
  const ctx = { brain, memory, roles, record: () => {} };
  assert.match(handleBrainTool('record_metric', { name: 'Users per hour', value: 1200, unit: 'users' }, { ...ctx, roleId: 'engineer' }), /Recorded Users per hour = 1200 users/);
  assert.match(handleBrainTool('update_pipeline', { name: 'findmyaudiotwin', kind: 'partner', stage: 'talking', next_step: 'call', follow_up: '2026-12-08' }, { ...ctx, roleId: 'marketing' }), /Pipeline updated/);
  let notified = null;
  assert.match(handleBrainTool('notify_founder', { title: 'Build failed', message: 'prod deploy error' }, { ...ctx, roleId: 'devops', notify: n => (notified = n) }), /notified/);
  assert.strictEqual(notified.title, 'Build failed');
  const c = brainContext(brain, 'legal', roles);
  assert.match(c, /Users per hour: 1200 users/);
  assert.match(c, /findmyaudiotwin: partner, talking; next: call; follow up 2026-12-08/);
});

test('usage: per-message spend, budget check, model per role', () => {
  const { config } = fresh();
  const u = new Usage(config);
  u.record({ role: 'legal', cost: 0.12 });
  u.record({ role: 'marketing', cost: 0.08, kind: 'automation' });
  assert.ok(Math.abs(u.spentToday() - 0.2) < 1e-9);
  assert.strictEqual(u.remainingToday(), Infinity);
  u.updateSettings({ dailyBudgetUsd: 0.2, models: { support: 'haiku' } });
  assert.throws(() => u.assertBudget(), /Daily AI budget reached/);
  assert.strictEqual(u.modelFor('support', 'x'), 'haiku');
  assert.strictEqual(u.modelFor('legal', 'x'), 'x');
  assert.throws(() => u.updateSettings({ dailyBudgetUsd: -1 }), /positive/);
  assert.throws(() => u.updateSettings({ models: { legal: 'gpt-9' } }), /Unknown model/);
  const s = u.summary();
  assert.strictEqual(s.days.length, 30);
  assert.ok(Math.abs(s.byRole.legal - 0.12) < 1e-9);
  assert.ok(Math.abs(new Usage(config).spentToday() - 0.2) < 1e-9); // persisted
});

test('schedules: weekdays, weekly, hourly windows and end dates', () => {
  const f = (a, after) => { const r = nextRun(a, new Date(after)); return r && `${r.getDate()} ${r.getHours()}:${String(r.getMinutes()).padStart(2, '0')}`; };
  assert.strictEqual(f({ schedule: { kind: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] } }, '2026-12-05T10:00'), '7 9:00'); // Sat -> Mon
  assert.strictEqual(f({ schedule: { kind: 'weekly', time: '09:30', days: [1] } }, '2026-12-07T09:31'), '14 9:30');
  assert.strictEqual(f({ schedule: { kind: 'hourly', every: 60, from: '09:00', to: '23:00' } }, '2026-12-05T10:15'), '5 11:00');
  assert.strictEqual(f({ schedule: { kind: 'hourly', every: 60, from: '09:00', to: '23:00' } }, '2026-12-05T23:05'), '6 9:00');
  assert.strictEqual(f({ schedule: { kind: 'hourly', every: 60, from: '09:00', to: '23:00' }, until: '2026-12-05' }, '2026-12-05T23:05'), null);
  assert.ok(TEMPLATES.length >= 6 && TEMPLATES.every(t => roles[t.role]));
});

test('automations: create from template, run with a fresh session in its own chat, log, alert on failure', async () => {
  const { brain, config } = fresh();
  const calls = [];
  const events = [];
  const crew = {
    async chat(role, prompt, emit, signal, att, thread, opts) {
      calls.push({ role, prompt, thread, opts });
      if (prompt.includes('FAIL')) throw new Error('boom');
      emit({ type: 'done', text: 'All good. Signups 498k.', cost: 0.03 });
      return 'All good. Signups 498k.';
    },
  };
  const autos = new Automations({ config, brain, crew, roles, onEvent: e => events.push(e) });
  const a = autos.create({ template: 'morning-brief' });
  assert.strictEqual(a.role, 'chief-of-staff');
  assert.ok(a.nextRunAt);
  const launch = autos.create({ template: 'launch-mode' });
  assert.match(launch.until, /^\d{4}-\d\d-\d\d$/);
  const r = await autos.run(a.id, { manual: true });
  assert.strictEqual(r.status, 'ok');
  assert.strictEqual(r.cost, 0.03);
  assert.strictEqual(calls[0].thread, `auto-${a.id}`);
  assert.deepStrictEqual(calls[0].opts, { fresh: true, kind: 'automation' });
  assert.match(calls[0].prompt, /scheduled automation "Morning brief"/);
  assert.match(brain.listThreads('chief-of-staff').find(t => t.id === `auto-${a.id}`).title, /Morning brief/);
  assert.strictEqual(autos.list().find(x => x.id === a.id).lastStatus, 'ok');
  const bad = autos.create({ name: 'Broken', role: 'qa', prompt: 'FAIL please', schedule: { kind: 'daily', time: '07:00' } });
  const r2 = await autos.run(bad.id);
  assert.strictEqual(r2.status, 'error');
  assert.ok(events.some(e => e.type === 'alert' && /Broken/.test(e.title)));
  assert.strictEqual(autos.runs().length, 2);
  // due automations run from the scheduler tick, once
  const data = autos.load();
  data.items.find(x => x.id === a.id).nextRunAt = new Date(Date.now() - 1000).toISOString();
  autos.save(data);
  autos.tick();
  autos.tick();
  await autos.queue;
  assert.strictEqual(calls.filter(c => c.thread === `auto-${a.id}`).length, 2);
  assert.ok(new Date(autos.list().find(x => x.id === a.id).nextRunAt) > new Date());
  assert.throws(() => autos.create({ name: 'x', role: 'astronaut', prompt: 'y', schedule: { kind: 'daily' } }), /unknown specialist/);
});

test('compliance kit: seeded for new and existing brains, tool updates with changelog, status counts', () => {
  const { brain, memory } = fresh();
  const { complianceStatus } = require('../app/agents');
  assert.match(brain.read('compliance/policies.md'), /Policy versions/);
  const st = complianceStatus(brain);
  assert.strictEqual(st.docs.length, 7);
  assert.ok(st.total >= 15 && st.checked === 0);
  const ctx = { brain, memory, roles, record: () => {}, roleId: 'legal' };
  const v2 = brain.read('compliance/policies.md').replace('| TODO v1 | Privacy policy | TODO date | TODO | First version | everyone from launch | n/a |',
    '| v1 | Privacy policy | 2026-12-02 | /privacy | First version, 60-day deletion | cards created before 5 Dec | n/a |\n| v2 | Privacy policy | 2026-12-05 | /privacy | 18+ only; no 60-day deletion for new cards | cards created from 5 Dec | banner |');
  assert.match(handleBrainTool('update_compliance_doc', { doc: 'policies', content: v2, summary: 'v2: 18+, new cards only' }, ctx), /Updated compliance\/policies\.md/);
  assert.match(brain.read('changelog.md'), /compliance: updated policies: v2: 18\+, new cards only/);
  assert.match(handleBrainTool('update_compliance_doc', { doc: '../company', content: 'x'.repeat(40) }, ctx), /Unknown compliance file/);
  assert.match(brainContext(brain, 'legal', roles), /compliance\/policies\.md ---[\s\S]*cards created from 5 Dec/);
  assert.match(brainContext(brain, 'marketing', roles), /Due-diligence checklist: 0\/\d+ done/);
  assert.ok(TEMPLATES.some(t => t.key === 'compliance-check' && t.role === 'legal' && t.schedule.kind === 'monthly'));
});
