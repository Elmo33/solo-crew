const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { Brain } = require('../app/brain');
const { loadRoles, normalizeRole, systemPrompt, Crew } = require('../app/agents');
const { createProvider } = require('../app/providers');

function freshBrain() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-'));
  const b = new Brain(dir, path.join(ROOT, 'templates', 'company'));
  b.seed();
  return b;
}
const roles = loadRoles(path.join(ROOT, 'agents'));

// Scripted provider: returns queued responses in order, records what it saw.
function scripted(responses) {
  const seen = [];
  return {
    name: 'scripted', model: 'x', configured: true, seen,
    start(system, history) { const s = { system, history: [...history], results: [] }; seen.push(s); return s; },
    async call(state, tools) { state.tools = tools.map(t => t.name); const r = responses.shift(); if (!r) throw new Error('no more scripted responses'); return { text: '', toolCalls: [], ...r }; },
    addToolResults(state, res, results) { state.results.push(...results); },
  };
}

test('roles load with metadata and sidebar order', () => {
  const ids = Object.keys(roles);
  assert.strictEqual(ids[0], 'chief-of-staff');
  assert.ok(ids.includes('legal') && ids.includes('qa'));
  for (const r of Object.values(roles)) {
    assert.ok(r.title && r.icon && r.tagline, r.id);
    assert.ok(!r.prompt.includes('{{PROTOCOL}}'), r.id);
    assert.ok(!r.prompt.startsWith('---'), r.id);
  }
});

test('role aliases resolve', () => {
  assert.strictEqual(normalizeRole(roles, 'lawyer'), 'legal');
  assert.strictEqual(normalizeRole(roles, 'Legal'), 'legal');
  assert.strictEqual(normalizeRole(roles, 'pm'), 'product-manager');
  assert.strictEqual(normalizeRole(roles, 'Chief of Staff'), 'chief-of-staff');
  assert.strictEqual(normalizeRole(roles, 'astronaut'), null);
});

test('brain refuses paths outside its folder', () => {
  const b = freshBrain();
  assert.throws(() => b.read('../../etc/passwd'), /outside/);
  assert.throws(() => b.write('../evil.md', 'x'), /outside/);
  const abs = path.join(path.dirname(b.root), 'sibling', 'x.md');
  if (process.platform === 'win32') {
    // C:\… keeps its drive, so it can't be made brain-relative: refused
    assert.throws(() => b.write(abs, 'y'), /outside/);
  } else {
    // absolute paths are treated as brain-relative, so they stay inside
    b.write(abs, 'y');
    assert.ok(fs.existsSync(path.join(b.root, path.dirname(b.root), 'sibling', 'x.md')));
  }
  assert.throws(() => b.read('roles/../../x.md'), /outside/);
  assert.strictEqual(b.read('/company.md').length > 0, true); // leading slash is brain-relative
});

test('seed never overwrites existing files', () => {
  const b = freshBrain();
  b.write('company.md', 'mine');
  assert.strictEqual(b.seed(), 0);
  assert.strictEqual(b.read('company.md'), 'mine');
});

test('system prompt includes brain, colleagues and protocol', () => {
  const b = freshBrain();
  b.write('company.md', '# Acme\nWe sell rockets.');
  const sp = systemPrompt({ roles, brain: b, roleId: 'marketing' });
  assert.match(sp, /We sell rockets/);
  assert.match(sp, /`legal` \(Legal\)/);
  assert.match(sp, /ask_colleague/);
  const consult = systemPrompt({ roles, brain: b, roleId: 'legal', consult: { from: 'marketing' } });
  assert.match(consult, /BEING CONSULTED/);
  assert.doesNotMatch(consult, /Your colleagues/);
});

test('consult flow: agent asks a colleague and gets the answer back', async () => {
  const b = freshBrain();
  const p = scripted([
    { text: 'Let me check with legal.', toolCalls: [{ id: '1', name: 'ask_colleague', input: { role: 'lawyer', question: 'Is a giveaway OK?' } }] },
    { text: 'Yes, with clear rules.' },            // legal's answer
    { text: 'Legal says yes; here is the plan.' }, // marketing's final reply
  ]);
  const crew = new Crew({ roles, brain: b, provider: p });
  const events = [];
  const text = await crew.chat('marketing', 'Plan a giveaway', ev => events.push(ev));
  assert.strictEqual(text, 'Legal says yes; here is the plan.');
  assert.deepStrictEqual(events.map(e => e.type), ['thinking', 'consult_start', 'consult_end', 'done']);
  assert.strictEqual(events[2].to, 'legal');
  assert.strictEqual(events[2].answer, 'Yes, with clear rules.');
  // the consulted agent only gets read access (no nested consults)
  assert.deepStrictEqual(p.seen[1].tools, ['read_brain_file', 'search_brain', 'search_law', 'read_law']);
  assert.match(p.seen[1].system, /BEING CONSULTED/);
  // result fed back to marketing
  assert.match(p.seen[0].results[0].content, /Legal says:\n\nYes, with clear rules\./);
  // persisted, with events
  const convo = b.loadConversation('marketing');
  assert.strictEqual(convo.messages.length, 2);
  assert.strictEqual(convo.messages[1].events.length, 2);
  // and the colleague remembers being consulted
  const legal = b.loadConversation('legal', 'consults');
  assert.strictEqual(b.loadConversation('legal').messages.length, 0); // founder's own chat stays clean
  assert.strictEqual(legal.messages.length, 2);
  assert.strictEqual(legal.messages[0].via, 'marketing');
  assert.strictEqual(legal.messages[1].text, 'Yes, with clear rules.');
});

test('memory tools write to the brain; empty overwrites are refused', async () => {
  const b = freshBrain();
  const p = scripted([
    { toolCalls: [
      { id: 'a', name: 'log_decision', input: { decision: 'Free until 1k users' } },
      { id: 'b', name: 'handoff', input: { role: 'qa', task: 'Test signup' } },
      { id: 'c', name: 'save_my_notes', input: { content: '' } },
      { id: 'd', name: 'update_company_brief', input: { content: 'tiny' } },
      { id: 'e', name: 'read_brain_file', input: { path: '../../etc/passwd' } },
    ] },
    { text: 'Done.' },
  ]);
  const crew = new Crew({ roles, brain: b, provider: p });
  await crew.chat('finance', 'We stay free until 1k users');
  assert.match(b.read('decisions.md'), /\[finance\] Free until 1k users/);
  assert.match(b.read('inbox/qa.md'), /- \[ \] \d{4}-\d\d-\d\d from finance: Test signup/);
  assert.strictEqual(b.openInboxCount('qa'), 1);
  const r = p.seen[0].results;
  assert.match(r[2].content, /Refused/);
  assert.match(r[3].content, /Refused/);
  assert.match(r[4].content, /Error: .*outside/);
  assert.match(b.read('company.md'), /Company brief/); // untouched
});

test('complete_inbox_task ticks the matching task', async () => {
  const b = freshBrain();
  b.append('inbox/engineer.md', '- [ ] 2026-01-01 from marketing: add UTM tracking');
  const p = scripted([
    { toolCalls: [{ id: 'a', name: 'complete_inbox_task', input: { match: 'utm', outcome: 'shipped' } }] },
    { text: 'ok' },
  ]);
  await new Crew({ roles, brain: b, provider: p }).chat('engineer', 'done with utm');
  assert.match(b.read('inbox/engineer.md'), /- \[x\] .*add UTM tracking → shipped/);
  assert.strictEqual(b.openInboxCount('engineer'), 0);
});

test('handoff, log_decision and add_note never double the date/role prefix', async () => {
  const b = freshBrain();
  const today = new Date().toISOString().slice(0, 10);
  const p = scripted([
    { toolCalls: [
      { id: 'a', name: 'handoff', input: { role: 'engineer', task: `${today} from designer: ${today} from designer: Build the switcher` } },
      { id: 'b', name: 'log_decision', input: { decision: `${today} [designer] Founder approved the spec` } },
      { id: 'c', name: 'add_note', input: { text: `${today} Spec proposed` } },
      { id: 'd', name: 'log_decision', input: { decision: '2027-01-15 is the launch date' } }, // a date that is content stays
    ] },
    { text: 'ok' },
  ]);
  await new Crew({ roles, brain: b, provider: p }).chat('designer', 'hand it over');
  assert.match(b.read('inbox/engineer.md'), new RegExp(`^- \\[ \\] ${today} from designer: Build the switcher$`, 'm'));
  assert.match(b.read('decisions.md'), new RegExp(`^- ${today} \\[designer\\] Founder approved the spec$`, 'm'));
  assert.match(b.read('decisions.md'), /\[designer\] 2027-01-15 is the launch date$/m);
  assert.match(b.read('roles/designer.md'), new RegExp(`^- ${today} Spec proposed$`, 'm'));
});

test('a role can close or replace only the handoffs it sent', async () => {
  const b = freshBrain();
  b.append('inbox/engineer.md', '- [ ] 2026-12-05 from designer: Build the switcher. Wait for the founder\'s OK');
  b.append('inbox/engineer.md', '- [ ] 2026-12-05 from qa: Fix flaky test');
  const p = scripted([
    { toolCalls: [
      { id: 'a', name: 'handoff', input: { role: 'engineer', task: 'GO: build the switcher', supersedes: "wait for the founder's ok" } },
      { id: 'b', name: 'close_handoff', input: { role: 'engineer', match: 'flaky' } }, // not ours
    ] },
    { text: 'ok' },
  ]);
  await new Crew({ roles, brain: b, provider: p }).chat('designer', 'approved');
  const inbox = b.read('inbox/engineer.md');
  assert.match(inbox, /- \[x\] .*Wait for the founder's OK → withdrawn by designer: replaced by a newer task/);
  assert.match(inbox, /- \[ \] .*from qa: Fix flaky test/);
  assert.deepStrictEqual(b.inboxItems('engineer').map(i => i.text), ['Fix flaky test', 'GO: build the switcher']);
  assert.match(p.seen[0].results[0].content, /older task it replaces was closed/);
  assert.match(p.seen[0].results[1].content, /No open task from designer/);
});

test('loop stops after max steps and a role cannot run twice at once', async () => {
  const b = freshBrain();
  const forever = { name: 'f', model: 'f', start: () => ({}), addToolResults() {},
    async call() { await new Promise(r => setTimeout(r, 5)); return { text: '', toolCalls: [{ id: 'x', name: 'read_brain_file', input: { path: 'company.md' } }] }; } };
  const crew = new Crew({ roles, brain: b, provider: forever, maxSteps: 3 });
  const first = crew.chat('qa', 'go');
  await assert.rejects(crew.chat('qa', 'again'), /still working/);
  assert.match(await first, /too many steps/);
});

test('history sent to the model starts with a user turn and is capped', async () => {
  const b = freshBrain();
  const msgs = [{ role: 'assistant', text: 'orphan' }];
  for (let i = 0; i < 40; i++) msgs.push({ role: i % 2 ? 'assistant' : 'user', text: String(i) });
  b.saveConversation('legal', { messages: msgs });
  const p = scripted([{ text: 'hi' }]);
  await new Crew({ roles, brain: b, provider: p, historyLimit: 10 }).chat('legal', 'new');
  const h = p.seen[0].history;
  assert.strictEqual(h[0].role, 'user');
  assert.ok(h.length <= 11);
  assert.deepStrictEqual(h.at(-1), { role: 'user', text: 'new' });
});

// ---- provider adapters with a stubbed fetch
async function withFetch(fake, fn) {
  const orig = global.fetch; global.fetch = fake;
  try { return await fn(); } finally { global.fetch = orig; }
}
const jsonRes = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });

test('anthropic adapter: request shape, tool calls and tool results', async () => {
  let sent;
  const p = createProvider({ ANTHROPIC_API_KEY: 'k', CREW_MODEL: 'm' });
  assert.strictEqual(p.name, 'anthropic');
  await withFetch(async (url, opts) => {
    sent = { url, headers: opts.headers, body: JSON.parse(opts.body) };
    return jsonRes(200, { content: [{ type: 'text', text: 'hmm' }, { type: 'tool_use', id: 'tu1', name: 'handoff', input: { role: 'qa', task: 't' } }], stop_reason: 'tool_use' });
  }, async () => {
    const st = p.start('SYS', [{ role: 'user', text: 'hi' }]);
    const res = await p.call(st, [{ name: 'handoff', description: 'd', parameters: { type: 'object' } }]);
    assert.strictEqual(sent.url, 'https://api.anthropic.com/v1/messages');
    assert.strictEqual(sent.headers['x-api-key'], 'k');
    assert.strictEqual(sent.body.system[0].text, 'SYS');
    assert.strictEqual(sent.body.model, 'm');
    assert.deepStrictEqual(sent.body.tools[0].input_schema, { type: 'object' });
    assert.strictEqual(sent.body.tools[1].type, 'web_search_20250305');
    assert.deepStrictEqual(res.toolCalls, [{ id: 'tu1', name: 'handoff', input: { role: 'qa', task: 't' } }]);
    p.addToolResults(st, res, [{ id: 'tu1', content: 'ok' }]);
    assert.strictEqual(st.messages.at(-1).content[0].type, 'tool_result');
    assert.strictEqual(st.messages.at(-2).role, 'assistant');
  });
});

test('openai adapter: request shape and tool results', async () => {
  let sent;
  const p = createProvider({ CREW_PROVIDER: 'openai', OPENAI_API_KEY: 'k', CREW_BASE_URL: 'https://example.com/v1/' });
  await withFetch(async (url, opts) => {
    sent = { url, headers: opts.headers, body: JSON.parse(opts.body) };
    return jsonRes(200, { choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'log_decision', arguments: '{"decision":"x"}' } }] } }] });
  }, async () => {
    const st = p.start('SYS', [{ role: 'user', text: 'hi' }]);
    const res = await p.call(st, [{ name: 'log_decision', description: 'd', parameters: { type: 'object' } }]);
    assert.strictEqual(sent.url, 'https://example.com/v1/chat/completions');
    assert.strictEqual(sent.headers.authorization, 'Bearer k');
    assert.ok('max_tokens' in sent.body && !('max_completion_tokens' in sent.body));
    assert.deepStrictEqual(sent.body.messages[0], { role: 'system', content: 'SYS' });
    assert.deepStrictEqual(res.toolCalls[0].input, { decision: 'x' });
    p.addToolResults(st, res, [{ id: 'c1', content: 'ok' }]);
    assert.deepStrictEqual(st.messages.at(-1), { role: 'tool', tool_call_id: 'c1', content: 'ok' });
  });
});

test('API errors surface a readable message', async () => {
  const p = createProvider({ ANTHROPIC_API_KEY: 'bad' });
  await withFetch(async () => jsonRes(401, { error: { message: 'invalid x-api-key' } }), async () => {
    await assert.rejects(p.call(p.start('s', [{ role: 'user', text: 'x' }]), []), /401 from api\.anthropic\.com: invalid x-api-key/);
  });
  await withFetch(async () => { throw Object.assign(new Error('fetch failed'), { cause: new Error('ENOTFOUND') }); }, async () => {
    await assert.rejects(p.call(p.start('s', [{ role: 'user', text: 'x' }]), []), /Could not reach api\.anthropic\.com: ENOTFOUND/);
  });
});

test('provider auto-detect', () => {
  assert.strictEqual(createProvider({}).name, 'mock');
  assert.strictEqual(createProvider({ OPENAI_API_KEY: 'x' }).name, 'openai');
  const ant = createProvider({ CREW_PROVIDER: 'anthropic' });
  assert.strictEqual(ant.configured, false);
  assert.strictEqual(createProvider({ CREW_PROVIDER: 'openai', CREW_BASE_URL: 'http://localhost:11434/v1' }).configured, true);
  assert.throws(() => createProvider({ CREW_PROVIDER: 'nope' }), /Unknown/);
});

test('parallel consults run concurrently and both answers come back', async () => {
  const b = freshBrain();
  let active = 0, maxActive = 0;
  const p = {
    name: 'p', model: 'p',
    start: (system, history) => ({ system, history, results: [], consulted: system.includes('BEING CONSULTED') }),
    addToolResults(st, res, results) { st.results = results; },
    async call(st) {
      if (st.consulted) {
        active++; maxActive = Math.max(maxActive, active);
        await new Promise(r => setTimeout(r, 30));
        active--;
        return { text: 'opinion', toolCalls: [] };
      }
      if (!st.results.length) return { text: '', toolCalls: [
        { id: '1', name: 'ask_colleague', input: { role: 'legal', question: 'q1' } },
        { id: '2', name: 'ask_colleague', input: { role: 'finance', question: 'q2' } },
      ] };
      return { text: st.results.map(r => r.content).join(' | '), toolCalls: [] };
    },
  };
  const text = await new Crew({ roles, brain: b, provider: p }).chat('chief-of-staff', 'should we launch?');
  assert.strictEqual(maxActive, 2);
  assert.match(text, /Legal says/); assert.match(text, /Finance says/);
});

test('anthropic: web search can be disabled; pause_turn is continued', async () => {
  const off = createProvider({ ANTHROPIC_API_KEY: 'k', CREW_WEB_SEARCH: '0' });
  let bodies = [];
  await withFetch(async (url, opts) => { bodies.push(JSON.parse(opts.body)); return jsonRes(200, { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }); },
    async () => { await off.call(off.start('s', [{ role: 'user', text: 'x' }]), []); });
  assert.strictEqual(bodies[0].tools, undefined);

  const on = createProvider({ ANTHROPIC_API_KEY: 'k' });
  const replies = [
    { content: [{ type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'gdpr giveaway' } }], stop_reason: 'pause_turn' },
    { content: [{ type: 'text', text: 'Found ' }, { type: 'text', text: 'it.' }], stop_reason: 'end_turn' },
  ];
  bodies = [];
  await withFetch(async (url, opts) => { bodies.push(JSON.parse(opts.body)); return jsonRes(200, replies.shift()); }, async () => {
    const st = on.start('s', [{ role: 'user', text: 'x' }]);
    const res = await on.call(st, []);
    assert.strictEqual(res.text, 'Found it.');
    assert.deepStrictEqual(res.searches, ['gdpr giveaway']);
    assert.strictEqual(bodies[1].messages.at(-1).role, 'assistant'); // paused turn sent back
    assert.strictEqual(st.messages.length, 1); // state not polluted
  });
});

test('official OpenAI API gets max_completion_tokens', async () => {
  const p = createProvider({ CREW_PROVIDER: 'openai', OPENAI_API_KEY: 'k' });
  let body;
  await withFetch(async (url, opts) => { body = JSON.parse(opts.body); return jsonRes(200, { choices: [{ message: { content: 'hi' } }] }); },
    async () => { assert.strictEqual((await p.call(p.start('s', [{ role: 'user', text: 'x' }]), [])).text, 'hi'); });
  assert.ok(body.max_completion_tokens && !body.max_tokens);
});

test('aborting a chat stops the loop, keeps the message as stopped and saves no reply', async () => {
  const b = freshBrain();
  const ac = new AbortController();
  const p = { name: 'p', model: 'p', start: () => ({}), addToolResults() {},
    async call(st, tools, opts) {
      ac.abort();
      if (opts.signal.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
    } };
  const crew = new Crew({ roles, brain: b, provider: p });
  await assert.rejects(crew.chat('qa', 'go', () => {}, ac.signal));
  const msgs = b.loadConversation('qa').messages;
  assert.deepStrictEqual(msgs.map(m => [m.role, m.text, Boolean(m.stopped), Boolean(m.pending)]), [['user', 'go', true, false]]);
  assert.ok(!crew.busy.has('qa'));
});
