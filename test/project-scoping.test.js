// Two projects must never see each other's tasks or alerts: a handoff or a
// notify_founder in project A stays out of project B's inbox, Today and badges.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-scoping-')));
process.env.CREW_HOME = path.join(tmp, 'home');
process.env.CREW_CONFIG_DIR = path.join(tmp, 'cfg');
process.env.CREW_PROVIDER = 'mock';
const srv = require('../app/server');
const { handleBrainTool } = require('../app/agents');

let base;
test.before(() => new Promise(r => srv.server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${srv.server.address().port}`; r(); })));
test.after(() => srv.server.close());
const call = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: { 'x-crew-token': srv.API_TOKEN, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
};
// What a specialist's tool call does, in whatever project is active right now.
const tool = (name, input, roleId = 'designer') => handleBrainTool(name, input, {
  brain: srv.brain, memory: srv.memory, roles: srv.roles, roleId, record: () => {}, notify: srv.crew.notify, team: srv.team,
});
const engineerBadge = async () => (await call('GET', '/api/roles')).data.find(r => r.id === 'engineer').inbox;

test('a handoff and an alert in project A never show up in project B', async () => {
  const a = { id: (await call('POST', '/api/projects', { name: 'Project A', folders: [] })).data.created };
  const b = { id: (await call('POST', '/api/projects', { name: 'Project B', folders: [] })).data.created };

  assert.strictEqual((await call('POST', `/api/projects/${a.id}/activate`)).status, 200);
  assert.match(tool('handoff', { role: 'engineer', task: 'Only for A' }), /Added/);
  tool('notify_founder', { title: 'A is on fire' }, 'devops');
  srv.notify({ role: 'legal', title: 'Law library updated' }); // app-wide, no project
  assert.strictEqual(await engineerBadge(), 1);
  let today = (await call('GET', '/api/today')).data;
  assert.ok(['api', 'plan'].includes(today.usage.billing.mode), 'Today says who pays for AI calls');
  assert.ok(today.usage.billing.label);
  assert.deepStrictEqual(today.inbox.map(i => i.text), ['Only for A']);
  assert.deepStrictEqual(today.alerts.map(x => x.title).sort(), ['A is on fire', 'Law library updated']);

  assert.strictEqual((await call('POST', `/api/projects/${b.id}/activate`)).status, 200);
  assert.strictEqual(await engineerBadge(), 0);
  assert.deepStrictEqual((await call('GET', '/api/inbox/engineer')).data, []);
  today = (await call('GET', '/api/today')).data;
  assert.deepStrictEqual(today.inbox, []);
  assert.deepStrictEqual(today.alerts.map(x => x.title), ['Law library updated']);
  assert.doesNotMatch(srv.brain.read('inbox/engineer.md'), /Only for A/);

  // Completed / Disregard on one alert; another project's alert can't be resolved from here
  const law = today.alerts[0];
  assert.strictEqual((await call('POST', `/api/alerts/${law.id}/resolve`, { outcome: 'maybe' })).status, 400);
  assert.strictEqual((await call('POST', `/api/alerts/${law.id}/resolve`, { outcome: 'disregarded' })).data.outcome, 'disregarded');
  assert.strictEqual((await call('GET', '/api/today')).data.alerts.length, 0);
  const aAlert = JSON.parse(fs.readFileSync(path.join(process.env.CREW_CONFIG_DIR, 'alerts.json'), 'utf8')).find(x => x.title === 'A is on fire');
  assert.strictEqual((await call('POST', `/api/alerts/${aAlert.id}/resolve`, { outcome: 'completed' })).status, 404);

  // "Mark all read" (API) in B leaves A's alert unread
  await call('POST', '/api/alerts/read', {});
  assert.strictEqual((await call('GET', '/api/today')).data.alerts.length, 0);

  // a handoff in B stays in B
  tool('handoff', { role: 'engineer', task: 'Only for B' });
  await call('POST', `/api/projects/${a.id}/activate`);
  today = (await call('GET', '/api/today')).data;
  assert.deepStrictEqual(today.inbox.map(i => i.text), ['Only for A']);
  assert.deepStrictEqual(today.alerts.map(x => x.title), ['A is on fire']);
});
