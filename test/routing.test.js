'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Brain } = require('../app/brain');
const { Config } = require('../app/config');
const { Memory } = require('../app/memory');
const { Team } = require('../app/team');
const { handleBrainTool } = require('../app/agents');

const ROOT = path.resolve(__dirname, '..');

function setup(enabled) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-route-')));
  const brain = new Brain(path.join(tmp, 'brain'), path.join(ROOT, 'templates', 'company'));
  brain.seed();
  const memory = new Memory(brain); memory.init();
  const config = new Config(path.join(tmp, 'cfg'));
  const team = new Team({ agentsDir: path.join(ROOT, 'agents'), brain, config });
  team.setEnabled(enabled);
  const roles = {}; team.apply(roles);
  const events = [];
  const call = (roleId, input) => handleBrainTool('route', input, { brain, memory, roles, roleId, record: ev => events.push(ev), notify: () => {}, team });
  return { call, events, roles, team };
}

test('chief transfers a clear specialist task automatically', () => {
  const { call, events } = setup(['legal', 'engineer']);
  const out = call('chief-of-staff', { action: 'transfer', roles: ['lawyer'], brief: 'Founder asks whether the EDB non-compete covers side projects.', reason: 'contract question' });
  assert.match(out, /Transferring/);
  assert.strictEqual(events[0].action, 'transfer');
  assert.deepStrictEqual(events[0].roles, ['legal']);
  assert.strictEqual(events[0].auto, true);
});

test('a specialist only offers the handover', () => {
  const { call, events } = setup(['legal', 'engineer']);
  const out = call('engineer', { action: 'transfer', roles: ['legal'], brief: 'Licence question about a dependency' });
  assert.match(out, /Offered/);
  assert.strictEqual(events[0].auto, false);
});

test('a specialist who is not on the team is offered to the founder', () => {
  const { call, events } = setup(['engineer']);
  const out = call('chief-of-staff', { action: 'transfer', roles: ['legal'], brief: 'GDPR question' });
  assert.match(out, /not on the founder's team/);
  assert.deepStrictEqual(events[0].missing.map(m => m.id), ['legal']);
  assert.strictEqual(events[0].auto, false);
});

test('opinions and discussions with several specialists; bad input is explained', () => {
  const { call, events } = setup(['legal', 'finance', 'marketing']);
  assert.match(call('chief-of-staff', { action: 'discussion', roles: ['legal', 'finance', 'marketing'], brief: 'Should we run a paid giveaway?' }), /discussion/);
  assert.deepStrictEqual(events[0].roles, ['legal', 'finance', 'marketing']);
  assert.match(call('marketing', { action: 'opinions', roles: ['legal'], brief: 'Giveaway rules' }), /opinion/);
  assert.match(call('chief-of-staff', { action: 'transfer', roles: ['legal', 'finance'], brief: 'x' }), /one specialist/);
  assert.match(call('chief-of-staff', { action: 'transfer', roles: ['astrologer'], brief: 'x' }), /No specialist called "astrologer"/);
  assert.match(call('legal', { action: 'transfer', roles: ['legal'], brief: 'x' }), /That is you/);
  assert.match(call('chief-of-staff', { action: 'transfer', roles: ['legal'], brief: 'key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }), /Refused|secret|key/i);
});

test('the chief is told to route every request, everyone else to offer', () => {
  const chief = fs.readFileSync(path.join(ROOT, 'agents', 'chief-of-staff.md'), 'utf8');
  assert.match(chief, /Every request: who should do it\?/);
  const { AGENT_PROTOCOL } = require('../app/engine-agent');
  const { APP_PROTOCOL } = require('../app/agents');
  for (const p of [AGENT_PROTOCOL, APP_PROTOCOL].filter(Boolean)) assert.match(p, /Right person for the job/);
});

test('end to end (real SDK, fake API): chief routes a law question to Legal', { timeout: 120000 }, async () => {
  const { startFake, systemText, lastUser } = require('./fake-anthropic');
  const { Approvals } = require('../app/approvals');
  const { AgentCrew } = require('../app/engine-agent');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-route-e2e-')));
  const brain = new Brain(path.join(tmp, 'brain'), path.join(ROOT, 'templates', 'company'));
  brain.seed();
  const config = new Config(path.join(tmp, 'cfg'));
  const team = new Team({ agentsDir: path.join(ROOT, 'agents'), brain, config });
  team.setEnabled(['legal', 'engineer']);
  const roles = {}; team.apply(roles);
  let chiefSystem = '';
  let toolResult = '';
  const fake = await startFake(b => {
    const sys = systemText(b);
    if (!sys.includes('Chief of Staff')) return { content: [{ type: 'text', text: 'side' }], stop_reason: 'end_turn' };
    chiefSystem = sys;
    const lu = lastUser(b);
    const res = Array.isArray(lu?.content) && lu.content.find(c => c.type === 'tool_result');
    if (res) {
      toolResult = typeof res.content === 'string' ? res.content : (res.content || []).map(x => x.text).join('');
      return { content: [{ type: 'text', text: "Legal's taking this." }], stop_reason: 'end_turn' };
    }
    return { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_route', name: 'mcp__crew__route', input: { action: 'transfer', roles: ['legal'], brief: 'Check the non-compete clause against the Estatuto de los Trabajadores, art. 21.', reason: 'employment law' } }] };
  });
  const saved = { ...process.env };
  Object.assign(process.env, { ANTHROPIC_BASE_URL: fake.url, ANTHROPIC_API_KEY: 'test-key', HOME: path.join(tmp, 'home') });
  fs.mkdirSync(process.env.HOME);
  try {
    const crew = new AgentCrew({ roles, brain, config, approvals: new Approvals() });
    crew.team = team;
    const events = [];
    const r = await crew.chat('chief-of-staff', 'Can my employer stop me working on my app at night?', ev => events.push(ev));
    assert.match(String(r?.text ?? r), /Legal's taking this/);
    const route = events.find(e => e.type === 'route');
    assert.ok(route, 'route event streamed to the founder');
    assert.strictEqual(route.auto, true);
    assert.deepStrictEqual(route.roles, ['legal']);
    assert.match(route.request, /employer stop me/);
    assert.match(toolResult, /Transferring/);
    assert.match(chiefSystem, /Every request: who should do it\?/);
    assert.match(chiefSystem, /Not on the team yet[\s\S]*`marketing`/);
    const saved2 = brain.loadConversation('chief-of-staff', 'main');
    assert.ok(saved2.messages.at(-1).events.some(e => e.type === 'route'), 'the card is kept in the chat history');
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fake.server.close();
  }
});
