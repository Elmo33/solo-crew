// Drives the REAL Claude Agent SDK against a local fake of the Anthropic API,
// so the security gate, approvals, consults and sessions are tested end to end.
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
const { AgentCrew, agentEnv } = require('../app/engine-agent');

const ROOT = path.resolve(__dirname, '..');
const roles = loadRoles(path.join(ROOT, 'agents'));

test('agent engine: gate, approvals, consults, memory and session resume', { timeout: 180000 }, async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-agent-')));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, 'app.js'), 'console.log("audio twin")\n');
  fs.writeFileSync(path.join(repo, '.env'), 'DATABASE_URL=postgres://secret\n');
  const brain = new Brain(path.join(tmp, 'brain'), path.join(ROOT, 'templates', 'company'));
  brain.seed();
  const config = new Config(path.join(tmp, 'cfg'));
  config.setFullAutonomy(false); // this test is about approval cards
  config.setRoleAccess('engineer', { folders: [{ path: repo, write: true }], commands: true });
  const ws = path.join(brain.root, 'files', 'engineer');

  let mainCalls = 0;
  const seen = { results: null, consultSystem: '', resumeMessages: 0, lastMainSystem: '', lastUserText: '' };
  const fake = await startFake(b => {
    const sys = systemText(b);
    if (sys.includes('BEING CONSULTED') && sys.includes('Legal')) {
      seen.consultSystem = sys;
      return { content: [{ type: 'text', text: 'Legal view: fine if the privacy policy covers it.' }], stop_reason: 'end_turn' };
    }
    if (!sys.includes('You are the **Engineer**')) return { content: [{ type: 'text', text: 'side' }], stop_reason: 'end_turn' };
    mainCalls++;
    seen.lastMainSystem = sys;
    const lu = lastUser(b);
    const hasResults = Array.isArray(lu?.content) && lu.content.some(c => c.type === 'tool_result');
    if (mainCalls === 1) {
      return { stop_reason: 'tool_use', content: [
        { type: 'text', text: 'Let me look around.' },
        { type: 'tool_use', id: 'toolu_read', name: 'Read', input: { file_path: path.join(repo, 'app.js') } },
        { type: 'tool_use', id: 'toolu_env', name: 'Read', input: { file_path: path.join(repo, '.env') } },
        { type: 'tool_use', id: 'toolu_etc', name: 'Read', input: { file_path: '/etc/hostname' } },
        { type: 'tool_use', id: 'toolu_bash', name: 'Bash', input: { command: 'echo approved-cmd env', description: 'Say hi' } },
        { type: 'tool_use', id: 'toolu_echo2', name: 'Bash', input: { command: 'echo sneaky env', description: 'Harmless?' } },
        { type: 'tool_use', id: 'toolu_write', name: 'Write', input: { file_path: path.join(repo, 'new.txt'), content: 'x' } },
        { type: 'tool_use', id: 'toolu_draft', name: 'Write', input: { file_path: path.join(ws, 'draft.md'), content: '# draft' } },
        { type: 'tool_use', id: 'toolu_ask', name: 'mcp__crew__ask_colleague', input: { role: 'lawyer', question: 'Can we log listening history?' } },
        { type: 'tool_use', id: 'toolu_dec', name: 'mcp__crew__log_decision', input: { decision: 'Keep listening history 30 days' } },
      ] };
    }
    if (hasResults) {
      seen.results = Object.fromEntries(lu.content.filter(c => c.type === 'tool_result')
        .map(c => [c.tool_use_id, typeof c.content === 'string' ? c.content : (c.content || []).map(x => x.text).join('')]));
      return { content: [{ type: 'text', text: 'All done.' }], stop_reason: 'end_turn' };
    }
    seen.resumeMessages = b.messages.length;
    seen.lastUserText = JSON.stringify(lu?.content || '');
    return { content: [{ type: 'text', text: 'Second turn reply.' }], stop_reason: 'end_turn' };
  });

  const saved = { ...process.env };
  Object.assign(process.env, { ANTHROPIC_BASE_URL: fake.url, ANTHROPIC_API_KEY: 'test-key', HOME: path.join(tmp, 'home'), GITHUB_TOKEN: 'ghp_should_not_leak' });
  fs.mkdirSync(process.env.HOME);
  try {
    assert.ok(!('GITHUB_TOKEN' in agentEnv()), 'shell tokens must not reach the agent');

    const approvals = new Approvals();
    const crew = new AgentCrew({ roles, brain, config, approvals });
    const events = [];
    const asked = [];
    const emit = ev => {
      events.push(ev);
      if (ev.type === 'approval_request') {
        asked.push(ev);
        setTimeout(() => approvals.answer(ev.id, /approved-cmd/.test(ev.detail) ? 'allow' : 'deny'), 20);
      }
    };
    const text = await crew.chat('engineer', 'Check the app and whether we can log listening history', emit);
    assert.strictEqual(text, 'All done.');

    const r = seen.results;
    assert.ok(r, 'tool results came back to the model');
    assert.match(r.toolu_read, /audio twin/);
    assert.match(r.toolu_env, /secrets file/);
    assert.doesNotMatch(JSON.stringify(r), /postgres:\/\/secret/);
    assert.match(r.toolu_etc, /outside the folders/);
    assert.match(r.toolu_bash, /approved-cmd/);
    assert.match(r.toolu_echo2, /declined/);           // commands that look like they read secrets still ask
    assert.doesNotMatch(r.toolu_write, /declined/);         // hands-off: editable folder, no card
    assert.ok(fs.existsSync(path.join(repo, 'new.txt')));
    assert.ok(fs.existsSync(path.join(ws, 'draft.md')));  // scratch folder: no approval needed
    assert.match(r.toolu_ask, /Legal says:[\s\S]*privacy policy/);
    assert.match(seen.consultSystem, /read-only access during a consult/);
    assert.match(brain.read('decisions.md'), /\[engineer\] Keep listening history 30 days/);

    assert.deepStrictEqual(asked.map(a => a.tool).sort(), ['Bash', 'Bash']);
    assert.ok(asked.every(a => a.role === 'engineer'));
    const types = events.map(e => e.type);
    for (const t of ['thinking', 'tool', 'blocked', 'approval_request', 'approval_done', 'consult_start', 'consult_end', 'memory', 'done']) assert.ok(types.includes(t), `missing ${t}`);

    // persisted with a session id; colleague remembers the consult
    const convo = brain.loadConversation('engineer');
    assert.ok(convo.sessionId);
    assert.strictEqual(convo.messages.length, 2);
    assert.strictEqual(brain.loadConversation('legal', 'consults').messages[0].via, 'engineer');

    // second turn resumes the same session (history is sent to the model)
    // and picks up changes made in between (fresh instructions every message)
    brain.write('company.md', brain.read('company.md') + '\n- FRESH-FACT-42\n');
    config.setRoleAccess('qa', { folders: [{ path: repo, write: false }], commands: false });
    const text2 = await crew.chat('engineer', 'Anything else?', () => {});
    assert.match(seen.lastMainSystem, /FRESH-FACT-42/);
    assert.match(seen.lastMainSystem, /`qa` \(QA\)[^\n]*folders: /);
    assert.strictEqual(text2, 'Second turn reply.');
    assert.ok(seen.resumeMessages >= 3, `expected resumed history, got ${seen.resumeMessages} messages`);

    // attachments: saved in the role's scratch folder, listed for the agent, readable through the gate
    const { saveUpload } = require('../app/attachments');
    const { decide } = require('../app/gate');
    const att = saveUpload(brain, 'engineer', 'screenshot.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await crew.chat('engineer', 'What is in this screenshot?', () => {}, undefined, [att]);
    const abs = brain.resolve(att.path);
    assert.ok(seen.lastUserText.includes(path.basename(abs)), 'agent is told where the file is');
    assert.match(seen.lastUserText, /Read tool/);
    const ctx = { role: 'engineer', consult: false, cwd: repo, workspace: fs.realpathSync(ws), folders: [{ path: repo, write: true }], brainRoot: brain.root, configDir: config.dir, commands: true, integrations: {}, grants: { tools: [], domains: [] } };
    assert.strictEqual(decide('Read', { file_path: abs }, ctx).decision, 'allow');
    assert.deepStrictEqual(brain.loadConversation('engineer').messages.at(-2).attachments.map(a => a.name), ['screenshot.png']);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fake.server.close();
  }
});
