// Folder access mode: a write in a read-only folder offers one "Allow editing"
// card; allowing flips the folder to Can edit, keeping it read-only asks once.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startFake, systemText, lastUser } = require('./fake-anthropic');
const { Brain } = require('../app/brain');
const { loadRoles } = require('../app/agents');
const { Config } = require('../app/config');
const { Approvals } = require('../app/approvals');
const { AgentCrew } = require('../app/engine-agent');

const ROOT = path.resolve(__dirname, '..');

async function runWith(answer) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-folder-')));
  // Not under the system temp folder: the gate treats that as free scratch space.
  const docs = path.join(ROOT, 'node_modules', '.cache', `crew-folder-${process.pid}-${Date.now()}`); fs.mkdirSync(docs, { recursive: true });
  const brain = new Brain(path.join(tmp, 'brain'), path.join(ROOT, 'templates', 'company'));
  brain.seed();
  const config = new Config(path.join(tmp, 'cfg'));
  config.setFullAutonomy(false);
  config.setRoleAccess('engineer', { folders: [{ path: docs, write: false }], commands: false });
  let results = null;
  const fake = await startFake(b => {
    if (!systemText(b).includes('You are the **Engineer**')) return { content: [{ type: 'text', text: 'side' }], stop_reason: 'end_turn' };
    const lu = lastUser(b);
    const res = Array.isArray(lu?.content) ? lu.content.filter(c => c.type === 'tool_result') : [];
    if (res.length) {
      results = Object.fromEntries(res.map(c => [c.tool_use_id, typeof c.content === 'string' ? c.content : (c.content || []).map(x => x.text).join('')]));
      return { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' };
    }
    return { stop_reason: 'tool_use', content: [
      { type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: path.join(docs, 'a.md'), content: 'a' } },
      { type: 'tool_use', id: 'w2', name: 'Write', input: { file_path: path.join(docs, 'b.md'), content: 'b' } },
    ] };
  });
  const saved = { ...process.env };
  Object.assign(process.env, { ANTHROPIC_BASE_URL: fake.url, ANTHROPIC_API_KEY: 'test-key', HOME: path.join(tmp, 'home') });
  fs.mkdirSync(process.env.HOME);
  try {
    const approvals = new Approvals();
    const crew = new AgentCrew({ roles: loadRoles(path.join(ROOT, 'agents')), brain, config, approvals });
    const cards = [];
    await crew.chat('engineer', 'write the docs', ev => {
      if (ev.type === 'approval_request') { cards.push(ev); setTimeout(() => approvals.answer(ev.id, answer), 10); }
    });
    return { cards, results, config, docs, made: [fs.existsSync(path.join(docs, 'a.md')), fs.existsSync(path.join(docs, 'b.md'))] };
  } finally {
    fs.rmSync(docs, { recursive: true, force: true });
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fake.server.close();
  }
}

test('"Allow editing" flips the folder to Can edit and the edits go through', { timeout: 120000 }, async () => {
  const { cards, results, config, docs, made } = await runWith('always');
  assert.ok(cards.length >= 1 && cards[0].upgrade?.folder === docs);
  assert.deepStrictEqual(made, [true, true]);
  assert.doesNotMatch(JSON.stringify(results), /read-only/);
  assert.strictEqual(config.roleAccess('engineer').folders[0].write, true, 'saved as Can edit');
});

test('"Keep read-only" blocks, asks only once per folder per run, and keeps the mode', { timeout: 120000 }, async () => {
  const { cards, results, config, made } = await runWith('deny');
  assert.strictEqual(cards.length, 1, 'one card for two writes');
  assert.deepStrictEqual(made, [false, false]);
  assert.match(results.w1 + results.w2, /read-only/);
  assert.strictEqual(config.roleAccess('engineer').folders[0].write, false);
});
