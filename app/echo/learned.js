// Twin learning, L0 (files/architect/design-twin-learning.md §4.1, §4.5):
// what Twin learned about the manager, one IMMUTABLE markdown file per version.
//
//   <echoDir>/learned/v0001.md     <!-- twin-learned {meta} -->  + three sections
//   <echoDir>/learned/index.json   { current, paused, undone: [] }
//   <echoDir>/learned/errors.jsonl refreshes that failed validation (kept the old version)
//
// Sections: ## Voice (≤ 8), ## Priorities (≤ 10, each "text (n)", n counted by
// code), ## Voice samples (≤ 8, the manager's own lines VERBATIM: typos, casing
// and swearing kept, never cleaned up; too long = left out, never cut).
// Undo/redo/pause only touch index.json; version files are never rewritten.
const fs = require('fs');
const path = require('path');

const SECTIONS = [['voice', 'Voice'], ['priorities', 'Priorities'], ['samples', 'Voice samples']];
const CAPS = { voice: 8, priorities: 10, samples: 8 };
const SAMPLE_MAX = 200;
const BULLET_MAX = 240;
const META = /^<!-- twin-learned (\{.*\}) -->\r?\n?/;

const NEG = /\b(no|not|never|don'?t|do not|avoid|stop|without|hates?)\b/i;
const words = s => new Set(String(s).toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []);
// "Simple keyword check" (§4.2): a learned bullet that talks about the same
// thing as one of the manager's rules but with the opposite polarity is dropped.
function contradicts(bullet, rules) {
  const b = words(bullet);
  return rules.some(r => {
    const rw = words(r);
    if (rw.size < 2) return false;
    let shared = 0;
    for (const w of rw) if (b.has(w)) shared++;
    return shared / rw.size >= 0.5 && NEG.test(bullet) !== NEG.test(r);
  });
}

// "text (12)" -> { text, n }
const splitCount = line => {
  const m = String(line).match(/^(.*?)\s*\((\d+)\)\s*$/);
  return m ? { text: m[1], n: Number(m[2]) } : { text: String(line), n: 0 };
};

function parseProfile(md) {
  const out = { voice: [], priorities: [], samples: [] };
  let cur = 'voice'; // a flat legacy profile (no headings) is all Voice
  for (const raw of String(md || '').replace(META, '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) { cur = SECTIONS.find(([, title]) => title.toLowerCase() === h[1].toLowerCase())?.[0] || null; continue; }
    const b = line.match(/^\s*[-*]\s+(.*\S)\s*$/);
    if (!b || !cur) continue;
    // Samples keep their exact text (only the "- " marker is removed).
    out[cur].push(cur === 'samples' ? line.replace(/^\s*[-*]\s/, '') : b[1]);
  }
  out.priorities = out.priorities.map(splitCount);
  return out;
}

function renderProfile(p) {
  const blocks = [];
  if (p.voice.length) blocks.push(`## Voice\n${p.voice.map(v => `- ${v}`).join('\n')}`);
  if (p.priorities.length) blocks.push(`## Priorities\n${p.priorities.map(x => `- ${x.text}${x.n ? ` (${x.n})` : ''}`).join('\n')}`);
  if (p.samples.length) blocks.push(`## Voice samples\n${p.samples.map(s => `- ${s}`).join('\n')}`);
  return blocks.join('\n\n');
}

// Diff lines for the "What Twin learned" panel. Counts don't make a change.
const diffLines = p => [
  ...p.voice.map(v => `Voice: ${v}`),
  ...p.priorities.map(x => `Priority: ${x.text}`),
  ...p.samples.map(s => `Sample: ${s}`),
];

class LearnedStore {
  // dir: <echoDir>; check(text) -> null | reason (private.md + secrets)
  constructor({ dir, check = () => null, legacy = () => [] }) {
    this.root = path.join(dir, 'learned');
    this.check = check;
    this.legacy = legacy;
    this.migrated = false;
  }
  private(t) { try { return this.check(String(t || '')); } catch { return 'privacy check failed'; } }
  file(n) { return path.join(this.root, `v${String(n).padStart(4, '0')}.md`); }

  index() {
    this.migrate();
    try {
      const j = JSON.parse(fs.readFileSync(path.join(this.root, 'index.json'), 'utf8'));
      return { current: j.current ?? null, paused: j.paused === true, undone: Array.isArray(j.undone) ? j.undone.map(Number) : [] };
    } catch { return { current: null, paused: false, undone: [] }; }
  }
  writeIndex(ix) {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const nums = this.numbers().filter(n => !ix.undone.includes(n));
    ix.current = nums.length ? nums.at(-1) : null; // the newest version that isn't undone
    const f = path.join(this.root, 'index.json');
    fs.writeFileSync(`${f}.tmp-${process.pid}`, JSON.stringify(ix, null, 2), { mode: 0o600 });
    fs.renameSync(`${f}.tmp-${process.pid}`, f);
    return ix;
  }
  numbers() {
    try { return fs.readdirSync(this.root).map(f => f.match(/^v(\d{4,})\.md$/)?.[1]).filter(Boolean).map(Number).sort((a, b) => a - b); }
    catch { return []; }
  }
  read(n) {
    try {
      const raw = fs.readFileSync(this.file(n), 'utf8');
      const meta = JSON.parse(raw.match(META)?.[1] || '{}');
      const md = raw.replace(META, '').trim();
      return { ...meta, version: n, profile: md, sections: parseProfile(md) };
    } catch { return null; }
  }
  versions() {
    const { undone } = this.index();
    return this.numbers().map(n => this.read(n)).filter(Boolean).map(v => ({ ...v, undone: undone.includes(v.version) }));
  }
  current() {
    const { current } = this.index();
    const v = current ? this.read(current) : null;
    return v ? { ...v, undone: false } : null;
  }
  paused() { return this.index().paused; }
  setPaused(on) { const ix = this.index(); ix.paused = Boolean(on); return this.writeIndex(ix).paused; }

  undo(version) {
    const n = Number(version);
    if (!this.numbers().includes(n)) throw new Error('unknown style version');
    const ix = this.index();
    if (!ix.undone.includes(n)) ix.undone.push(n);
    this.writeIndex(ix);
    return this.current();
  }
  redo(version) {
    const n = Number(version);
    if (!this.numbers().includes(n)) throw new Error('unknown style version');
    const ix = this.index();
    ix.undone = ix.undone.filter(x => x !== n);
    this.writeIndex(ix);
    return this.current();
  }

  // Validates in code (§4.2), then writes a new immutable version.
  // Returns the version, or null when nothing valid was left (old one stays; logged).
  save({ voice = [], priorities = [], samples = [] }, { basedOn = 0, signals = 0, rules = [], by = 'twin', meta = {} } = {}) {
    const dropped = [];
    const keep = (line, why) => { if (why) dropped.push(why); return !why; };
    const v = voice.map(s => String(s).trim().slice(0, BULLET_MAX)).filter(Boolean)
      .filter(s => keep(s, this.private(s) || (contradicts(s, rules) && 'contradicts one of your rules')))
      .slice(0, CAPS.voice);
    const pr = priorities.map(x => (typeof x === 'string' ? splitCount(x) : x))
      .map(x => ({ ...x, text: String(x.text || '').trim().slice(0, BULLET_MAX) })).filter(x => x.text)
      .filter(x => keep(x.text, this.private(x.text) || (contradicts(x.text, rules) && 'contradicts one of your rules')))
      .slice(0, CAPS.priorities);
    // Verbatim: no trimming of inner text, casing or typos. Multi-line or long = skipped.
    const sm = [...new Set(samples.map(String))]
      .filter(s => s.trim() && !/[\r\n]/.test(s) && s.length <= SAMPLE_MAX)
      .filter(s => keep(s, this.private(s)))
      .slice(0, CAPS.samples);
    const profile = { voice: v, priorities: pr, samples: sm };
    if (!v.length && !pr.length && !sm.length) {
      this.logError({ reason: 'nothing valid left after validation', dropped: dropped.length });
      return null;
    }
    const prev = this.current();
    const before = new Set(prev ? diffLines(prev.sections) : []);
    const after = diffLines(profile);
    const changes = { added: after.filter(l => !before.has(l)), removed: [...before].filter(l => !after.includes(l)) };
    const version = (this.numbers().at(-1) || 0) + 1;
    const head = { at: new Date().toISOString(), basedOn: Number(basedOn) || 0, signals: Number(signals) || 0, dropped: dropped.length, changes, by, ...meta };
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.file(version), `<!-- twin-learned ${JSON.stringify(head)} -->\n${renderProfile(profile)}\n`, { mode: 0o600, flag: 'wx' });
    this.writeIndex(this.index());
    return this.read(version);
  }
  logError(entry) {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    fs.appendFileSync(path.join(this.root, 'errors.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', { mode: 0o600 });
  }

  // One time: style.jsonl (Phase 1 flat profile) becomes learned/ versions,
  // undone state kept. style.jsonl is left on disk untouched.
  migrate() {
    if (this.migrated) return;
    this.migrated = true;
    if (this.numbers().length || fs.existsSync(path.join(this.root, 'index.json'))) return;
    const old = this.legacy();
    if (!old.length) return;
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    old.forEach((o, i) => {
      const sections = parseProfile(o.profile);
      const head = { at: o.at, basedOn: o.basedOn || 0, signals: 0, dropped: o.dropped || 0, changes: o.changes || { added: [], removed: [] }, by: 'twin', from: 'style.jsonl' };
      fs.writeFileSync(this.file(i + 1), `<!-- twin-learned ${JSON.stringify(head)} -->\n${renderProfile(sections)}\n`, { mode: 0o600, flag: 'wx' });
    });
    const undone = old.map((o, i) => (o.undone ? i + 1 : null)).filter(Boolean);
    this.writeIndex({ current: null, paused: false, undone });
  }
}

module.exports = { LearnedStore, parseProfile, renderProfile, contradicts, splitCount, CAPS, SAMPLE_MAX };
