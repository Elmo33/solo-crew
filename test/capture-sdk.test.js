// Auto-capture through the real Agent SDK (against the fake Claude API).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startFake, systemText } = require('./fake-anthropic');
const { Brain } = require('../app/brain');
const { Memory } = require('../app/memory');
const { Capture, sdkModel } = require('../app/capture');

test('auto-capture runs through the Agent SDK with no tools', { timeout: 120000 }, async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-cap-')));
  const brain = new Brain(path.join(tmp, 'brain'), path.join(__dirname, '..', 'templates', 'company'));
  brain.seed();
  const memory = new Memory(brain); memory.init();
  let req;
  const fake = await startFake(b => {
    if (!systemText(b).includes('extract durable memory')) return { content: [{ type: 'text', text: 'side' }], stop_reason: 'end_turn' };
    req = b;
    return { content: [{ type: 'text', text: JSON.stringify({ summary: 'Employment update', items: [{ kind: 'fact', text: 'Saba is employed through Deel' }] }) }], stop_reason: 'end_turn' };
  });
  const saved = { ...process.env };
  Object.assign(process.env, { ANTHROPIC_BASE_URL: fake.url, ANTHROPIC_API_KEY: 'test', HOME: path.join(tmp, 'home') });
  fs.mkdirSync(process.env.HOME);
  try {
    const cap = new Capture({ memory, model: sdkModel('haiku') });
    const r = await cap.enqueue('legal', { userText: 'I am under Deel now', reply: 'Noted.' });
    assert.ok(r, 'capture ran');
    assert.strictEqual(r.added.length, 1);
    assert.match(brain.read('facts.md'), /\[legal\] \(fact\) Saba is employed through Deel/);
    assert.ok(!(req.tools || []).some(t => ['Bash', 'Read', 'Write', 'Edit'].includes(t.name)), 'no tools offered to the capture model');
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fake.server.close();
  }
});
