// Shared memory: one place every role writes durable knowledge to and reads
// from, with a private exception list, a changelog with undo, a facts log
// with dedup + summarised archive, and cross-role search.
//
// Files (all plain markdown except the history folder):
//   private.md            what must never be shared (+ what explicitly may be)
//   facts.md              shared, dated log of facts / decisions / open questions
//   facts-archive/*.md    older facts moved out of facts.md (originals, never lost)
//   summaries/<role>.md   one line per exchange: what was discussed
//   files/INDEX.md        every shared upload, from every role
//   changelog.md          every brain write: who, when, what (newest last)
//   .history/             previous versions (for undo) + log.jsonl
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const today = () => new Date().toISOString().slice(0, 10);

// ------------------------------------------------------------ private rules
const PRIVATE_TEMPLATE = `# Private: never shared between roles

> Things listed under "Never share" stay in the chat where you said them. They are
> never written to the shared brain (notes, facts, decisions, company brief) and
> are hidden from other roles. Add a line any time. "keywords:" feed an automatic
> filter that blocks matching text before anything is saved.

## Never share
- Salary figures, pay, bonuses and compensation amounts. keywords: salary, gross pay, net pay, compensation, bonus amount, per annum, annual pay, payslip, retention bonus amount
- The terms and the amount of my EDB retention letter (contractually confidential). keywords: retention letter, retention agreement, retention terms, retention bonus, retention payment
- ID numbers, home address, bank details, passwords, API keys and other secrets. keywords: passport number, national id, dni, nie number, social security number, home address, my address, iban, my password

## OK to share
- That I have employment constraints, and who I work for (for example: employed through Deel, a former EDB/Altinity situation, notice periods, non-compete or side-project limits). Only the amounts and the retention letter's terms are private.
`;

// Always blocked, whatever private.md says.
const SECRET_PATTERNS = [
  [/\bsk-(ant-)?[A-Za-z0-9_-]{16,}/, 'an API key'],
  [/\b(ghp|gho|ghs|ghu)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/, 'a GitHub token'],
  [/\bre_[A-Za-z0-9]{16,}/, 'a Resend key'],
  [/\b(AKIA|ASIA)[A-Z0-9]{16}\b/, 'an AWS key'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/, 'a Slack token'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
  [/\b(postgres(ql)?|mysql|mongodb(\+srv)?):\/\/[^\s:@]+:[^\s@]+@/i, 'a database URL with a password'],
  [/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}\b/, 'a bank account number (IBAN)'],
  [/\b(?:\d[ -]?){13,19}\b/, 'a long number (card or ID number)'],
  [/\b\d{8}[A-Z]\b|\b[XYZ]\d{7}[A-Z]\b/, 'a Spanish ID number'],
];

function parsePrivate(md) {
  const rules = { never: [], ok: [] };
  let section = null;
  for (const raw of String(md || '').split('\n')) {
    const line = raw.trim();
    if (/^##\s*never share/i.test(line)) { section = 'never'; continue; }
    if (/^##\s*ok to share/i.test(line)) { section = 'ok'; continue; }
    if (/^##/.test(line)) { section = null; continue; }
    if (!section || !line.startsWith('- ')) continue;
    const body = line.slice(2);
    const m = body.match(/keywords?:\s*(.+)$/i);
    const topic = (m ? body.slice(0, m.index) : body).replace(/[.\s]+$/, '').trim();
    const keywords = m ? m[1].split(',').map(k => k.trim().toLowerCase()).filter(k => k.length >= 3) : [];
    rules[section].push({ topic, keywords });
  }
  return rules;
}

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Returns null if `text` may be shared, else a short reason.
function privacyCheck(text, rules) {
  const t = String(text || '');
  for (const [re, what] of SECRET_PATTERNS) if (re.test(t)) return `contains ${what}`;
  const lower = t.toLowerCase();
  for (const r of rules.never) {
    for (const k of r.keywords) {
      if (new RegExp(`(^|[^a-z])${esc(k)}([^a-z]|$)`, 'i').test(lower)) return `private topic: ${r.topic}`;
    }
  }
  return null;
}

// ------------------------------------------------------------------- facts
const KINDS = { fact: 'fact', decision: 'decision', question: 'open question' };
const LINE_RE = /^- (\d{4}-\d\d-\d\d) \[([a-z-]+)\] \((fact|decision|open question)\) (.+)$/;

const norm = s => String(s).toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();
const tokens = s => new Set(norm(s).split(' ').filter(w => w.length > 2 || /\d/.test(w)));
const numbers = s => norm(s).split(' ').filter(w => /\d/.test(w)).sort().join(' ');
function similar(a, b) {
  if (norm(a) === norm(b)) return true;
  // Different numbers (amounts, dates, counts) = different facts.
  if (numbers(a) !== numbers(b)) return false;
  const A = tokens(a), B = tokens(b);
  if (!A.size || !B.size) return false;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / Math.min(A.size, B.size) >= 0.85 && inter / Math.max(A.size, B.size) >= 0.6;
}

const FACTS_HEADER = `# Shared facts

> Everything durable the founder told any role: facts, decisions and open questions,
> newest last. Written automatically after each conversation and by the roles
> themselves. Older entries move to facts-archive/ and are summarised below.

## Earlier (summary)
_(nothing archived yet)_

## Log
`;

const FACTS_LIMIT = 300;   // entries kept in facts.md before archiving
const ARCHIVE_BATCH = 150; // how many of the oldest to move out at once

class Memory {
  constructor(brain) {
    this.brain = brain;
    this.histDir = path.join(brain.root, '.history');
  }

  // Create the new shared-memory files if missing. Never touches existing files.
  init() {
    const created = [];
    const ensure = (rel, content) => { if (!fs.existsSync(this.brain.resolve(rel))) { this.brain.write(rel, content); created.push(rel); } };
    ensure('private.md', PRIVATE_TEMPLATE);
    ensure('facts.md', FACTS_HEADER);
    ensure('changelog.md', '# Changelog\n\n> Every change to the shared brain, newest last. Undo any of them in solo-crew (🧩 Shared memory).\n\n');
    fs.mkdirSync(this.histDir, { recursive: true });
    return created;
  }

  rules() { return parsePrivate(this.brain.read('private.md')); }
  check(text) { return privacyCheck(text, this.rules()); }

  // ------------------------------------------------------ write + history
  // Every brain write by a role goes through here: snapshot, write, log.
  write(rel, content, { by, summary }) {
    const full = this.brain.resolve(rel);
    const existed = fs.existsSync(full);
    const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    fs.mkdirSync(this.histDir, { recursive: true });
    if (existed) fs.copyFileSync(full, path.join(this.histDir, `${id}.prev`));
    this.brain.write(rel, content);
    const entry = { id, at: new Date().toISOString(), by, file: rel, summary: String(summary || 'updated').replace(/\s+/g, ' ').slice(0, 200), existed };
    fs.appendFileSync(path.join(this.histDir, 'log.jsonl'), JSON.stringify(entry) + '\n');
    this.brain.append('changelog.md', `- ${entry.at.slice(0, 16).replace('T', ' ')} [${by}] ${rel}: ${entry.summary}`);
    return entry;
  }

  appendLine(rel, line, meta) {
    const cur = this.brain.read(rel);
    return this.write(rel, cur + (cur && !cur.endsWith('\n') ? '\n' : '') + line + '\n', meta);
  }

  changes(limit = 100) {
    let lines = [];
    try { lines = fs.readFileSync(path.join(this.histDir, 'log.jsonl'), 'utf8').trim().split('\n').filter(Boolean); } catch { /* none yet */ }
    const entries = lines.map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const undone = new Set(entries.filter(e => e.undoes).map(e => e.undoes));
    return entries.reverse().slice(0, limit).map(e => ({ ...e, undone: undone.has(e.id) }));
  }

  // Restore the file as it was before change `id`. Later changes to the same
  // file are undone with it (the file returns to that exact earlier state).
  undo(id) {
    const entry = this.changes(100000).find(e => e.id === id);
    if (!entry) throw new Error('change not found');
    if (entry.undoes) throw new Error('that entry is itself an undo');
    if (entry.undone) throw new Error('already undone');
    const full = this.brain.resolve(entry.file);
    const prev = path.join(this.histDir, `${id}.prev`);
    let restored;
    if (entry.existed) restored = fs.readFileSync(prev, 'utf8');
    const now = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
    const undoId = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    if (now !== null) fs.writeFileSync(path.join(this.histDir, `${undoId}.prev`), now);
    if (entry.existed) this.brain.write(entry.file, restored);
    else if (now !== null) fs.unlinkSync(full);
    const undoEntry = { id: undoId, at: new Date().toISOString(), by: 'founder', file: entry.file, summary: `undid: ${entry.summary}`, existed: now !== null, undoes: id };
    fs.appendFileSync(path.join(this.histDir, 'log.jsonl'), JSON.stringify(undoEntry) + '\n');
    this.brain.append('changelog.md', `- ${undoEntry.at.slice(0, 16).replace('T', ' ')} [founder] ${entry.file}: ${undoEntry.summary}`);
    return undoEntry;
  }

  // ------------------------------------------------------------------ facts
  factEntries(rel = 'facts.md') {
    return this.brain.read(rel).split('\n').map(l => l.match(LINE_RE)).filter(Boolean)
      .map(m => ({ date: m[1], role: m[2], kind: m[3], text: m[4] }));
  }

  // items: [{ kind: 'fact'|'decision'|'question', text }]
  addFacts(items, { role, via = 'capture' }) {
    if (!fs.existsSync(this.brain.resolve('facts.md'))) this.init();
    const rules = this.rules();
    const existing = [...this.factEntries(), ...this.archivedEntries()];
    const added = [], skipped = { duplicate: 0, private: [] };
    for (const it of items || []) {
      const kind = KINDS[String(it.kind || 'fact').toLowerCase().replace('open question', 'question')] || 'fact';
      const text = String(it.text || '').replace(/\s+/g, ' ').trim().replace(/^[-*]\s*/, '');
      if (text.length < 8) continue;
      const why = privacyCheck(text, rules);
      if (why) { skipped.private.push(why); continue; }
      if ([...existing, ...added].some(e => similar(e.text, text))) { skipped.duplicate++; continue; }
      added.push({ date: today(), role, kind, text: text.slice(0, 400) });
    }
    if (added.length) {
      const cur = this.brain.read('facts.md');
      const lines = added.map(a => `- ${a.date} [${a.role}] (${a.kind}) ${a.text}`).join('\n');
      this.write('facts.md', cur + (cur.endsWith('\n') ? '' : '\n') + lines + '\n', {
        by: role, summary: `${via === 'capture' ? 'auto-captured' : 'added'} ${added.length} item${added.length > 1 ? 's' : ''}: ${added.map(a => a.text).join(' | ').slice(0, 150)}`,
      });
    }
    return { added, skipped };
  }

  archivedEntries() {
    const dir = this.brain.resolve('facts-archive');
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter(f => f.endsWith('.md')).flatMap(f => this.factEntries(`facts-archive/${f}`));
  }

  // Move the oldest entries to facts-archive/ and put a summary in their place.
  // summarise(entries) -> Promise<string bullets> (optional; falls back to a plain pointer).
  async compactFacts(summarise) {
    const entries = this.factEntries();
    if (entries.length <= FACTS_LIMIT) return null;
    const old = entries.slice(0, ARCHIVE_BATCH);
    const month = old[0].date.slice(0, 7);
    const archiveRel = `facts-archive/${month}.md`;
    const oldLines = old.map(e => `- ${e.date} [${e.role}] (${e.kind}) ${e.text}`);
    let summary = '';
    try { summary = summarise ? String(await summarise(old)).trim() : ''; } catch { summary = ''; }
    if (!summary) summary = `- ${old.length} entries from ${old[0].date} to ${old.at(-1).date}; search them with search_brain.`;
    const archiveCur = this.brain.read(archiveRel, `# Archived facts (${month})\n\n> Moved out of facts.md to keep it short. Nothing here was deleted.\n\n`);
    this.write(archiveRel, archiveCur + oldLines.join('\n') + '\n', { by: 'memory', summary: `archived ${old.length} older facts` });
    const cur = this.brain.read('facts.md');
    const remove = new Set(oldLines);
    let body = cur.split('\n').filter(l => !remove.has(l)).join('\n');
    const block = `### ${old[0].date} to ${old.at(-1).date} (full list in ${archiveRel})\n${summary}\n`;
    body = body.replace(/## Earlier \(summary\)\n(?:_\(nothing archived yet\)_\n)?/, m => `## Earlier (summary)\n${block}\n`);
    this.write('facts.md', body, { by: 'memory', summary: `summarised ${old.length} older facts` });
    return { archived: old.length, archiveRel };
  }

  // -------------------------------------------------------------- summaries
  addSummary(role, line) {
    const text = String(line || '').replace(/\s+/g, ' ').trim();
    if (text.length < 5 || privacyCheck(text, this.rules())) return false;
    const rel = `summaries/${role}.md`;
    const cur = this.brain.read(rel, `# ${role}: conversation summaries\n\n> One line per exchange, newest last. Written automatically.\n\n`);
    this.brain.write(rel, cur + `- ${new Date().toISOString().slice(0, 16).replace('T', ' ')} ${text.slice(0, 300)}\n`);
    return true;
  }

  // ----------------------------------------------------------------- search
  // Keyword search across everything shareable. Never searches raw chats.
  search(query, { role, sharedFiles = [], limit = 15 } = {}) {
    const terms = [...tokens(query)];
    if (!terms.length) return [];
    const phrase = norm(query);
    const sources = [];
    const addFile = (rel, label = rel) => { const t = this.brain.read(rel); if (t) sources.push({ rel, label, text: t }); };
    // private.md and founder.md resolve to the shared me/ folder (Brain.resolve).
    for (const rel of ['company.md', 'decisions.md', 'facts.md', 'private.md', 'founder.md']) addFile(rel);
    for (const dir of ['roles', 'inbox', 'summaries', 'facts-archive']) {
      const d = this.brain.resolve(dir);
      if (fs.existsSync(d)) for (const f of fs.readdirSync(d).filter(f => f.endsWith('.md'))) addFile(`${dir}/${f}`);
    }
    addFile('files/INDEX.md');
    for (const f of sharedFiles) {
      if (f.type === 'text/plain' && f.size < 200000) addFile(f.path, `${f.path} (uploaded file "${f.name}")`);
    }
    const hits = [];
    for (const s of sources) {
      const lines = s.text.split('\n');
      lines.forEach((line, i) => {
        const n = norm(line);
        if (!n || line.startsWith('>') || line.startsWith('<!--')) return;
        let score = 0;
        for (const t of terms) if (n.includes(t)) score += 1;
        if (!score) return;
        if (terms.length > 1 && n.includes(phrase)) score += terms.length;
        if (s.rel === 'facts.md' || s.rel === 'decisions.md') score += 0.5;
        hits.push({ score, source: s.label, line: i + 1, text: [lines[i - 1], line, lines[i + 1]].filter(l => l && l.trim() && !l.startsWith('<!--')).join('\n').slice(0, 500) });
      });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }
}

module.exports = { Memory, parsePrivate, privacyCheck, similar, PRIVATE_TEMPLATE, FACTS_LIMIT, LINE_RE };
