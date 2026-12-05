#!/usr/bin/env node
// Download or refresh the law pack into your brain (~/.solo-crew/legal/laws).
//   npm run law-pack                    starter set: EU, Spain, UK, US
//   npm run law-pack -- --only es,eu    only some jurisdictions
//   npm run law-pack -- --laws gdpr,lssi
//   npm run law-pack -- --all           also the very large codes (Código Civil, ...)
//   npm run law-pack -- --list          show what's available and what you have
'use strict';
const os = require('os');
const path = require('path');
const fs = require('fs');
const { Brain } = require('../app/brain');
const { LawPack, JURISDICTIONS } = require('../app/lawpack');

const ROOT = path.join(__dirname, '..');
try { // same .env as the app, for CREW_HOME
  for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*(CREW_HOME)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env */ }
const HOME = path.resolve((process.env.CREW_HOME || path.join(os.homedir(), '.solo-crew')).replace(/^~(?=$|[/\\])/, os.homedir()));

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true) : undefined; };

const brain = new Brain(HOME, path.join(ROOT, 'templates', 'company'));
brain.seed();
const pack = new LawPack({ brain });

if (opt('list')) {
  const st = pack.status();
  for (const [j, name] of Object.entries(JURISDICTIONS)) {
    console.log(`\n${name}`);
    for (const l of st.laws.filter(x => x.jurisdiction === j)) {
      const mark = l.file ? (l.error ? '!' : '✓') : ' ';
      console.log(`  [${mark}] ${l.id.padEnd(24)} ${l.title}${l.optional ? '  (--all)' : ''}${l.checkedAt ? `  checked ${l.checkedAt.slice(0, 10)}` : ''}`);
    }
  }
  console.log(`\n${st.count} downloaded, in ${path.join(HOME, 'legal', 'laws')}\n`);
  process.exit(0);
}

const list = pack.select({ only: opt('only'), laws: opt('laws'), all: Boolean(opt('all')) });
if (!list.length) { console.error('Nothing matches. Run with --list to see the law ids.'); process.exit(1); }
console.log(`\nDownloading ${list.length} law(s) from the official sources into ${path.join(HOME, 'legal', 'laws')}\n`);
let shown = -1;
pack.update({ only: opt('only'), laws: opt('laws'), all: Boolean(opt('all')), onProgress: p => {
  if (p.current && p.done < p.total && shown !== p.done) { shown = p.done; process.stdout.write(`  [${p.done + 1}/${p.total}] ${p.current}\n`); }
} }).then(p => {
  const ok = p.total - p.failed.length;
  console.log(`\n${ok} of ${p.total} downloaded or up to date${p.changed.length ? `; changed since last time: ${p.changed.join(', ')}` : ''}.`);
  for (const f of p.failed) console.log(`  ✗ ${f.id}: ${f.error}`);
  if (p.failed.length) console.log('\nFailed laws are still reachable live: Legal opens the official page when it needs them. Try again later.');
  console.log('');
  process.exit(p.failed.length === p.total ? 1 : 0);
});
