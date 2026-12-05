#!/usr/bin/env node
// One-off cleanup for bug 2: lines written before the stripPrefix fix carry
// their date/role prefix twice, e.g.
//   - [ ] 2026-12-05 from designer: 2026-12-05 from designer: Build …
//   - 2026-12-05 [designer] 2026-12-05 [designer] Founder approved …
//   - 2026-12-05 2026-12-05 Spec proposed …            (roles/*.md notes)
// Keeps the writer's prefix and strips what the model typed, using the same
// stripPrefix the writers use now. Idempotent. Dry run by default.
//   node scripts/fix-doubled-prefix.js <brain dir> [--write]
const fs = require('fs');
const path = require('path');
const { stripPrefix } = require('../app/agents');

const LINE = [
  /^(- \[[ xX]\] (\d{4}-\d{2}-\d{2}) from [a-z][a-z-]*: )(.*)$/, // inbox
  /^(- (\d{4}-\d{2}-\d{2}) \[[a-z][a-z-]*\] )(.*)$/,           // decisions
  /^(- (\d{4}-\d{2}-\d{2}) )(.*)$/,                               // notes
];

function fixLine(line) {
  for (const re of LINE) {
    const m = line.match(re);
    if (!m) continue;
    const [, head, date, rest] = m;
    const body = stripPrefix(rest, date);
    // Only touch lines where a prefix was actually removed (stripPrefix also
    // squashes whitespace, which alone is not a reason to rewrite).
    return body && body !== rest.replace(/\s+/g, ' ').trim() ? head + body : line;
  }
  return line;
}

function fixText(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const changes = [];
  const out = text.split(/\r?\n/).map((l, i) => {
    const f = fixLine(l);
    if (f !== l) changes.push({ line: i + 1, before: l, after: f });
    return f;
  });
  return { text: out.join(eol), changes };
}

function targets(brainDir) {
  const list = ['decisions.md'];
  for (const dir of ['inbox', 'roles']) {
    const abs = path.join(brainDir, dir);
    if (fs.existsSync(abs)) for (const f of fs.readdirSync(abs)) if (f.endsWith('.md')) list.push(`${dir}/${f}`);
  }
  return list.filter(rel => fs.existsSync(path.join(brainDir, rel)));
}

function run(brainDir, { write = false, log = console.log } = {}) {
  let total = 0;
  for (const rel of targets(brainDir)) {
    const abs = path.join(brainDir, rel);
    const { text, changes } = fixText(fs.readFileSync(abs, 'utf8'));
    if (!changes.length) continue;
    total += changes.length;
    for (const c of changes) log(`${rel}:${c.line}\n  - ${c.before.slice(0, 110)}\n  + ${c.after.slice(0, 110)}`);
    if (write) fs.writeFileSync(abs, text);
  }
  log(total ? `${total} line(s) ${write ? 'fixed' : 'would be fixed (dry run, add --write)'}.` : 'Nothing to fix.');
  return total;
}

module.exports = { fixLine, fixText, run };

if (require.main === module) {
  const args = process.argv.slice(2);
  const dir = args.find(a => !a.startsWith('--'));
  if (!dir) { console.error('Usage: node scripts/fix-doubled-prefix.js <brain dir> [--write]'); process.exit(2); }
  run(path.resolve(dir), { write: args.includes('--write') });
}
