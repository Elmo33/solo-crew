// HTTP-level tests for the founder's inbox view: list, close, counts.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-inboxsrv-')));
process.env.CREW_HOME = path.join(tmp, 'home');
process.env.CREW_CONFIG_DIR = path.join(tmp, 'cfg');
process.env.CREW_PROVIDER = 'mock';
const srv = require('../app/server');

let base;
test.before(() => new Promise(r => srv.server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${srv.server.address().port}`; r(); })));
test.after(() => srv.server.close());
const call = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: { 'x-crew-token': srv.API_TOKEN, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
};

test('a handoff shows up with source and date, and the founder can close it', async () => {
  srv.brain.write('inbox/engineer.md', '# Inbox: engineer\n\n- [ ] 2026-12-05 from designer: Build the switcher\n- [ ] 2026-12-06 from qa: Add tests\n- [x] 2026-12-01 from pm: old\n');

  let r = await call('GET', '/api/roles');
  assert.strictEqual(r.data.find(x => x.id === 'engineer').inbox, 2);

  r = await call('GET', '/api/inbox/engineer');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.data.map(i => [i.from, i.date, i.text]), [['designer', '2026-12-05', 'Build the switcher'], ['qa', '2026-12-06', 'Add tests']]);

  r = await call('GET', '/api/today');
  assert.ok(r.data.inbox.some(i => i.role === 'engineer' && i.from === 'qa' && i.date === '2026-12-06'));

  const raw = (await call('GET', '/api/inbox/engineer')).data[0].raw;
  r = await call('POST', '/api/inbox/engineer/close', { raw });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.data.map(i => i.text), ['Add tests']);
  assert.match(srv.brain.read('inbox/engineer.md'), /- \[x\] 2026-12-05 from designer: Build the switcher → closed by founder/);
  assert.strictEqual((await call('GET', '/api/roles')).data.find(x => x.id === 'engineer').inbox, 1);

  // closing the same line again is refused, so a stale UI can't close the wrong task
  r = await call('POST', '/api/inbox/engineer/close', { raw });
  assert.strictEqual(r.status, 404);
  r = await call('GET', '/api/inbox/nobody');
  assert.strictEqual(r.status, 404);
});
