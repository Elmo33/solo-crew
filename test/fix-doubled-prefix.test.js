const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fixLine, run } = require('../scripts/fix-doubled-prefix');

test('fixLine strips a doubled inbox, decision and note prefix', () => {
  assert.strictEqual(fixLine('- [x] 2026-12-05 from designer: 2026-12-05 from designer: Build it'), '- [x] 2026-12-05 from designer: Build it');
  assert.strictEqual(fixLine('- [ ] 2026-12-05 from designer: 2026-12-05 from qa: Test it'), '- [ ] 2026-12-05 from designer: Test it');
  assert.strictEqual(fixLine('- 2026-12-05 [product-manager] 2026-12-05 [product-manager] Echo'), '- 2026-12-05 [product-manager] Echo');
  assert.strictEqual(fixLine('- 2026-12-05 2026-12-05 Spec proposed'), '- 2026-12-05 Spec proposed');
});

test('fixLine leaves clean lines, content dates and different bare dates alone', () => {
  for (const l of [
    '- [ ] 2026-12-05 from designer: Build it',
    '- 2026-12-05 [pm] 2027-01-15 is the launch date',
    '- 2026-12-05 2026-12-06 Working style: no approvals', // ambiguous: kept
    '- [ ] YYYY-MM-DD from <role>: task',
    '# Inbox: engineer',
    '',
  ]) assert.strictEqual(fixLine(l), l);
});

test('run is a dry run by default, --write fixes, and a second run finds nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-prefix-'));
  fs.mkdirSync(path.join(dir, 'inbox'));
  const inbox = '# Inbox\r\n- [ ] 2026-12-05 from designer: 2026-12-05 from designer: Build it\r\n';
  fs.writeFileSync(path.join(dir, 'inbox/engineer.md'), inbox);
  fs.writeFileSync(path.join(dir, 'decisions.md'), '- 2026-12-05 [designer] 2026-12-05 [designer] Ok\n');
  const log = () => {};
  assert.strictEqual(run(dir, { log }), 2);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'inbox/engineer.md'), 'utf8'), inbox);
  assert.strictEqual(run(dir, { write: true, log }), 2);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'inbox/engineer.md'), 'utf8'), '# Inbox\r\n- [ ] 2026-12-05 from designer: Build it\r\n');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'decisions.md'), 'utf8'), '- 2026-12-05 [designer] Ok\n');
  assert.strictEqual(run(dir, { write: true, log }), 0);
  fs.rmSync(dir, { recursive: true, force: true });
});
