// Missing-chats bug (2026-12-06): a chat vanished from the list while it was
// working (its file had no messages until the reply arrived), and links to it
// fell back to another chat. Plus one-click archive with restore.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-chats-')));
process.env.CREW_HOME = path.join(tmp, 'home');
process.env.CREW_CONFIG_DIR = path.join(tmp, 'cfg');
process.env.CREW_PROVIDER = 'mock';
const srv = require('../app/server');
const { Brain } = require('../app/brain');
const { loadRoles, Crew } = require('../app/agents');

const roles = loadRoles(path.join(ROOT, 'agents'));
function freshBrain() {
  const b = new Brain(fs.mkdtempSync(path.join(tmp, 'b-')), path.join(ROOT, 'templates', 'company'));
  b.seed();
  return b;
}
// A provider whose replies wait until released, so we can look mid-run.
function gated() {
  const waiting = [];
  return {
    name: 'gated', model: 'x', configured: true,
    start(system, history) { return { history }; },
    call(state) { return new Promise((resolve, reject) => waiting.push({ state, resolve, reject })); },
    addToolResults() {},
    waiting,
    async until(n) { while (waiting.length < n) await new Promise(r => setTimeout(r, 5)); },
  };
}

let base;
test.before(() => new Promise(r => srv.server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${srv.server.address().port}`; r(); })));
test.after(() => srv.server.close());
const call = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: { 'x-crew-token': srv.API_TOKEN, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
};

test('a working chat is listed with the founder\'s message before the reply arrives', async () => {
  const b = freshBrain();
  const p = gated();
  const crew = new Crew({ roles, brain: b, provider: p });
  const a = b.createThread('engineer');
  const run = crew.chat('engineer', 'Fix the Today page', () => {}, undefined, [], a);
  await p.until(1);
  const t = b.listThreads('engineer').find(x => x.id === a);
  assert.strictEqual(t.messages, 1, 'the message is on disk while the run works');
  assert.strictEqual(t.title, 'Fix the Today page');
  assert.ok(b.loadConversation('engineer', a).messages[0].pending);
  p.waiting[0].resolve({ text: 'Done.', toolCalls: [] });
  await run;
  const msgs = b.loadConversation('engineer', a).messages;
  assert.deepStrictEqual(msgs.map(m => [m.role, m.text, Boolean(m.pending)]), [['user', 'Fix the Today page', false], ['assistant', 'Done.', false]]);
});

test('parallel chats (same role and other roles) all keep their messages and stay listed', async () => {
  const b = freshBrain();
  const p = gated();
  const crew = new Crew({ roles, brain: b, provider: p });
  const ids = [b.createThread('engineer'), b.createThread('engineer'), b.createThread('engineer')];
  const other = b.createThread('qa');
  const runs = ids.map((id, i) => crew.chat('engineer', `task ${i}`, () => {}, undefined, [], id));
  runs.push(crew.chat('qa', 'test it', () => {}, undefined, [], other));
  await p.until(4);
  assert.deepStrictEqual(b.listThreads('engineer').filter(t => t.messages).map(t => t.id).sort(), [...ids].sort());
  // Replies land in reverse order: no writer may drop another chat's message.
  for (const w of [...p.waiting].reverse()) w.resolve({ text: `re: ${w.state.history.at(-1).text}`, toolCalls: [] });
  await Promise.all(runs);
  ids.forEach((id, i) => assert.deepStrictEqual(b.loadConversation('engineer', id).messages.map(m => m.text), [`task ${i}`, `re: task ${i}`]));
  assert.deepStrictEqual(b.loadConversation('qa', other).messages.map(m => m.text), ['test it', 're: test it']);
  assert.strictEqual(b.listThreads('engineer').filter(t => t.messages === 2).length, 3);
});

test('a failed run keeps the message, marked as unanswered', async () => {
  const b = freshBrain();
  const p = gated();
  const crew = new Crew({ roles, brain: b, provider: p });
  const a = b.createThread('legal');
  const run = crew.chat('legal', 'Read LSSI 21', () => {}, undefined, [], a);
  await p.until(1);
  p.waiting[0].reject(new Error('rate limit'));
  await assert.rejects(run, /rate limit/);
  const [m] = b.loadConversation('legal', a).messages;
  assert.strictEqual(m.text, 'Read LSSI 21');
  assert.ok(m.stopped && !m.pending);
  assert.match(m.error, /rate limit/);
  assert.strictEqual(b.listThreads('legal').find(t => t.id === a).messages, 1);
});

test('an unreadable chat file is listed and backed up, never silently dropped', () => {
  const b = freshBrain();
  const a = b.createThread('designer');
  fs.writeFileSync(b.resolve(b.convPath('designer', a)), '{"messages": [ {"role": "user", "te');
  const t = b.listThreads('designer').find(x => x.id === a);
  assert.ok(t && t.messages > 0, 'still in the list');
  assert.match(t.title, /Unreadable/);
  b.listThreads('designer');
  const backups = fs.readdirSync(b.resolve('conversations/corrupt'));
  assert.strictEqual(backups.length, 1, 'one backup, not one per listing');
  assert.match(fs.readFileSync(path.join(b.resolve('conversations/corrupt'), backups[0]), 'utf8'), /"te$/);
});

test('server: unknown chat is 404 "chat not found"; working chats are flagged busy', async () => {
  let r = await call('GET', '/api/threads/engineer/c-doesnotexist');
  assert.strictEqual(r.status, 404);
  assert.match(r.data.error, /chat not found/);
  const made = (await call('POST', '/api/threads/engineer', { routeKey: 'r-abc123' })).data;
  assert.strictEqual(made.routeKey, 'r-abc123', 'a hand-off chat can be found again from its card');
  srv.crew.busy.add(`engineer/${made.id}`);
  try {
    r = await call('GET', '/api/threads/engineer');
    assert.ok(r.data.find(t => t.id === made.id).busy);
    r = await call('GET', `/api/threads/engineer/${made.id}`);
    assert.strictEqual(r.data.busy, true);
    r = await call('DELETE', `/api/threads/engineer/${made.id}`);
    assert.strictEqual(r.status, 409, 'a working chat cannot be archived');
  } finally { srv.crew.busy.delete(`engineer/${made.id}`); }
});

test('server: one-click archive, archived list, restore (undo) keeps the chat id', async () => {
  const a = (await call('POST', '/api/threads/content', { title: 'Launch posts' })).data;
  srv.brain.finishTurn('content', a.id, null, { fallbackUser: { text: 'hi' }, add: [{ role: 'assistant', text: 'hello' }] });
  let r = await call('DELETE', `/api/threads/content/${a.id}`);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.archived, a.id);
  assert.ok(!(await call('GET', '/api/threads/content')).data.some(t => t.id === a.id));
  r = await call('GET', '/api/threads/content/archived');
  assert.deepStrictEqual(r.data.map(t => [t.id, t.title, t.messages]), [[a.id, 'Launch posts', 2]]);
  r = await call('POST', `/api/threads/content/archived/${a.id}/restore`);
  assert.deepStrictEqual(r.data, { id: a.id });
  const back = (await call('GET', `/api/threads/content/${a.id}`)).data;
  assert.deepStrictEqual(back.messages.map(m => m.text), ['hi', 'hello']);
  assert.ok(!('archivedAt' in back) && !('originalId' in back));
  assert.deepStrictEqual((await call('GET', '/api/threads/content/archived')).data, []);
  r = await call('POST', `/api/threads/content/archived/${a.id}/restore`);
  assert.strictEqual(r.status, 404);
});

test('archiving the same chat id twice keeps both copies', () => {
  const b = freshBrain();
  b.saveConversation('legal', { messages: [{ role: 'user', text: 'one' }] });
  assert.strictEqual(b.archiveThread('legal', 'main'), 'main');
  b.saveConversation('legal', { messages: [{ role: 'user', text: 'two' }] });
  const second = b.archiveThread('legal', 'main');
  assert.notStrictEqual(second, 'main');
  assert.strictEqual(b.listArchived('legal').length, 2);
  assert.strictEqual(b.restoreThread('legal', second), 'main');
  assert.strictEqual(b.loadConversation('legal').messages[0].text, 'two');
  // 'main' is taken again, so the older copy comes back as a new chat.
  const older = b.restoreThread('legal', 'main');
  assert.match(older, /^c-/);
  assert.strictEqual(b.loadConversation('legal', older).messages[0].text, 'one');
  assert.strictEqual(b.restoreThread('legal', 'nope'), null);
});
