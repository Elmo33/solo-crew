// Regression: after Stop, the next message to the same specialist must work
// right away, even while the stopped run is still shutting down.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startFake, systemText, lastUser, textOf } = require('./fake-anthropic');
const { Brain } = require('../app/brain');
const { loadRoles } = require('../app/agents');
const { Config } = require('../app/config');
const { Approvals } = require('../app/approvals');
const { AgentCrew } = require('../app/engine-agent');

const ROOT = path.resolve(__dirname, '..');

test('a stopped message frees the specialist immediately', { timeout: 120000 }, async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-stop-')));
  const brain = new Brain(path.join(tmp, 'brain'), path.join(ROOT, 'templates', 'company'));
  brain.seed();
  const seen = [];
  const fake = await startFake(b => {
    if (!systemText(b).includes('You are the **Legal')) return { content: [{ type: 'text', text: 'side' }], stop_reason: 'end_turn' };
    const said = textOf(lastUser(b));
    seen.push(said);
    if (said.includes('slow') && !said.includes('Deel')) return { delayMs: 20000, content: [{ type: 'text', text: 'too late' }], stop_reason: 'end_turn' };
    return { content: [{ type: 'text', text: 'Noted: you are employed through Deel.' }], stop_reason: 'end_turn' };
  });
  const saved = { ...process.env };
  Object.assign(process.env, { ANTHROPIC_BASE_URL: fake.url, ANTHROPIC_API_KEY: 'test', HOME: path.join(tmp, 'home') });
  fs.mkdirSync(process.env.HOME);
  try {
    const crew = new AgentCrew({ roles: loadRoles(path.join(ROOT, 'agents')), brain, config: new Config(path.join(tmp, 'cfg')), approvals: new Approvals() });
    const stop = new AbortController();
    const first = crew.chat('legal', 'slow question about EDB and Altinity', () => {}, stop.signal);
    await new Promise(r => setTimeout(r, 1500));
    const t0 = Date.now();
    stop.abort();
    await assert.rejects(first, /Stopped/);
    assert.ok(Date.now() - t0 < 1000, `stop took ${Date.now() - t0} ms`);
    assert.ok(!crew.busy.has('legal'));

    // the very next message works and the stopped one was not saved
    const reply = await crew.chat('legal', 'actually I am under Deel', () => {});
    assert.match(reply, /Deel/);
    const msgs = brain.loadConversation('legal').messages;
    assert.deepStrictEqual(msgs.map(m => m.text), ['slow question about EDB and Altinity', 'actually I am under Deel', 'Noted: you are employed through Deel.']);
    assert.strictEqual(msgs[0].stopped, true);
    // the specialist saw the stopped message as context for the correction
    assert.match(seen.at(-1), /stopped before you replied[\s\S]*slow question about EDB[\s\S]*actually I am under Deel/);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fake.server.close();
  }
});
