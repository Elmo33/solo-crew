// Echo's files for one project, OUTSIDE the brain so agents' brain tools
// can't see or change them:
//
//   <dataRoot>/echo/<projectId>/settings.json      on/off, per-role overrides, notify
//   <dataRoot>/echo/<projectId>/personality.json   Saba's description + rules (only he edits)
//   <dataRoot>/echo/<projectId>/style.jsonl        auto style profile, one version per line
//   <dataRoot>/echo/<projectId>/log.jsonl          every verdict (author: echo)
//   <dataRoot>/echo/<projectId>/resolved.jsonl     Needs-you items Saba closed
//   (approvals.jsonl / disagree.jsonl belong to decision-log.js, Phase 0)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ECHO_NAME } = require('../decision-log');
const { FORCED_OFF_ROLES } = require('./classify');

const MAX_DESC = 4000;
const MAX_RULE = 300;
const MAX_RULES = 30;
const STYLE_EVERY = 20; // refresh the style profile after this many new founder messages

const clean = (s, n) => String(s ?? '').replace(/\r/g, '').trim().slice(0, n);
const id = () => crypto.randomBytes(6).toString('base64url');
const hash = s => crypto.createHash('sha256').update(String(s ?? '')).digest('hex').slice(0, 16);

class EchoStore {
  constructor({ dataRoot, projectId, check = () => null }) {
    if (!dataRoot || !projectId) throw new Error('dataRoot and projectId are required');
    if (!/^[A-Za-z0-9_-]+$/.test(projectId)) throw new Error('bad project id');
    this.projectId = projectId;
    this.dir = path.join(path.resolve(dataRoot), 'echo', projectId);
    this.check = check;
  }

  file(name) { return path.join(this.dir, name); }
  readJson(name, fallback) {
    try { return JSON.parse(fs.readFileSync(this.file(name), 'utf8')); }
    catch (e) { if (e.code === 'ENOENT' || e instanceof SyntaxError) return fallback; throw e; }
  }
  writeJson(name, data) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file(name)}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file(name));
  }
  append(name, entry) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(this.file(name), JSON.stringify(entry) + '\n', { mode: 0o600 });
    return entry;
  }
  lines(name) {
    try {
      return fs.readFileSync(this.file(name), 'utf8').split('\n').filter(Boolean)
        .flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
    } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  }
  private(text) { try { return this.check(String(text || '')); } catch { return 'privacy check failed'; } }

  // ------------------------------------------------------------ settings
  settings() {
    const s = this.readJson('settings.json', {});
    return { enabled: s.enabled === true, roles: s.roles || {}, notify: s.notify === true, paused: s.paused === true, seen: Number(s.seen) || 0 };
  }
  updateSettings({ enabled, roles, notify, paused } = {}) {
    const s = this.settings();
    if (enabled === true && this.personalityEmpty()) {
      throw Object.assign(new Error(`Write ${ECHO_NAME}'s personality first: a description or at least one rule.`), { code: 'EMPTY_PERSONALITY' });
    }
    if (enabled !== undefined) s.enabled = Boolean(enabled);
    if (notify !== undefined) s.notify = Boolean(notify);
    if (paused !== undefined) s.paused = Boolean(paused);
    if (roles && typeof roles === 'object') {
      for (const [r, v] of Object.entries(roles)) {
        if (!/^[a-z0-9-]{1,40}$/.test(r)) continue;
        if (v === null) delete s.roles[r]; else s.roles[r] = Boolean(v);
      }
    }
    this.writeJson('settings.json', s);
    return this.settings();
  }
  // Global switch, then the per-role override; legal and security never.
  enabledFor(role) {
    if (FORCED_OFF_ROLES.has(role)) return false;
    const s = this.settings();
    if (!s.enabled) return false;
    return s.roles[role] !== false;
  }

  // ---------------------------------------------------------- personality
  personality() {
    const p = this.readJson('personality.json', {});
    return { description: p.description || '', rules: Array.isArray(p.rules) ? p.rules : [], updated: p.updated || null };
  }
  personalityEmpty() { const p = this.personality(); return !p.description.trim() && !p.rules.length; }

  // Private.md filter on the way in: offending lines/rules are dropped and reported.
  filterPersonality({ description = '', rules = [] }) {
    const dropped = [];
    const desc = clean(description, MAX_DESC).split('\n').filter(l => {
      const why = l.trim() && this.private(l);
      if (why) dropped.push(why);
      return !why;
    }).join('\n').trim();
    const list = (Array.isArray(rules) ? rules : String(rules).split('\n'))
      .map(r => clean(String(r).replace(/^\s*[-*]\s+/, ''), MAX_RULE)).filter(Boolean)
      .filter(r => { const why = this.private(r); if (why) dropped.push(why); return !why; })
      .slice(0, MAX_RULES);
    return { description: desc, rules: [...new Set(list)], dropped };
  }
  savePersonality(input) {
    const { description, rules, dropped } = this.filterPersonality(input);
    this.writeJson('personality.json', { description, rules, updated: new Date().toISOString(), by: 'founder' });
    // An emptied personality switches Echo off: it can't review with nothing.
    if (!description && !rules.length && this.settings().enabled) this.updateSettings({ enabled: false });
    return { ...this.personality(), dropped };
  }
  // A pasted or imported .md: "- " lines are rules, everything else description.
  parseMarkdown(md) {
    const rules = [], desc = [];
    for (const l of String(md || '').replace(/\r/g, '').split('\n')) {
      if (/^\s*([-*]|\d+\.)\s+/.test(l)) rules.push(l.replace(/^\s*([-*]|\d+\.)\s+/, ''));
      else if (!/^\s*#/.test(l)) desc.push(l);
    }
    return this.filterPersonality({ description: desc.join('\n').replace(/\n{3,}/g, '\n\n'), rules });
  }

  // -------------------------------------------------------- style profile
  // Versions are append-only. Undo/redo append markers; the last marker for a
  // version wins. current() skips undone ones.
  styleVersions() {
    const all = this.lines('style.jsonl');
    const undone = new Set();
    for (const m of all) { if (m.undo) undone.add(m.undo); else if (m.redo) undone.delete(m.redo); }
    return all.filter(v => !v.undo && !v.redo).map(v => ({ ...v, undone: undone.has(v.version) }));
  }
  style() { return this.styleVersions().filter(v => !v.undone).at(-1) || null; }
  saveStyle({ profile, basedOn }) {
    const lines = String(profile || '').replace(/\r/g, '').split('\n').map(l => l.trimEnd()).filter(l => l.trim());
    const kept = lines.filter(l => !this.private(l)).slice(0, 40);
    const prev = this.style();
    const before = new Set((prev?.profile || '').split('\n'));
    const after = new Set(kept);
    const changes = {
      added: kept.filter(l => !before.has(l)),
      removed: [...before].filter(l => l && !after.has(l)),
    };
    const version = (this.styleVersions().at(-1)?.version || 0) + 1;
    return this.append('style.jsonl', {
      version, at: new Date().toISOString(), profile: kept.join('\n'), basedOn: Number(basedOn) || 0,
      dropped: lines.length - kept.length, changes, by: 'echo',
    });
  }
  undoStyle(version) {
    const v = this.styleVersions().find(x => x.version === Number(version));
    if (!v) throw new Error('unknown style version');
    if (v.undone) return this.style();
    this.append('style.jsonl', { undo: v.version, at: new Date().toISOString(), by: 'founder' });
    return this.style();
  }
  redoStyle(version) {
    const v = this.styleVersions().find(x => x.version === Number(version));
    if (!v) throw new Error('unknown style version');
    if (!v.undone) return this.style();
    this.append('style.jsonl', { redo: v.version, at: new Date().toISOString(), by: 'founder' });
    return this.style();
  }
  // Counts founder messages; true when a style refresh is due.
  noteFounderMessage() {
    const s = this.readJson('settings.json', {});
    s.seen = (Number(s.seen) || 0) + 1;
    this.writeJson('settings.json', s);
    return s.seen >= STYLE_EVERY;
  }
  resetSeen() { const s = this.readJson('settings.json', {}); s.seen = 0; this.writeJson('settings.json', s); }

  // ------------------------------------------------------- verdicts + log
  // author is always 'echo'; written by the app, never by an agent.
  logVerdict({ role, thread, reply, verdict, reason, rule, forced = false, topic, round = 1, onDemand = false }) {
    const safe = t => { const why = this.private(t); return why ? `[redacted: ${why}]` : clean(t, 500); };
    return this.append('log.jsonl', {
      v: 1, id: id(), at: new Date().toISOString(), project: this.projectId, author: 'echo',
      role: String(role || ''), thread: String(thread || 'main'), outputHash: hash(reply),
      verdict, reason: safe(reason), rule: safe(rule), forced: Boolean(forced), topic: topic || undefined,
      round, onDemand: Boolean(onDemand) || undefined,
    });
  }
  verdicts() { return this.lines('log.jsonl'); }
  verdict(vid) { return this.verdicts().find(v => v.id === vid) || null; }

  needsYou() {
    const done = new Set(this.lines('resolved.jsonl').map(r => r.id));
    return this.verdicts().filter(v => v.verdict === 'escalate' && !v.onDemand && !done.has(v.id)).reverse();
  }
  resolve(vid) {
    if (!this.verdict(vid)) return false;
    this.append('resolved.jsonl', { id: vid, at: new Date().toISOString(), by: 'founder' });
    return true;
  }
  markDisagreed(vid, founderVerdict) { this.append('resolved.jsonl', { id: vid, at: new Date().toISOString(), by: 'founder', disagree: founderVerdict }); }

  // Agreement = verdicts Saba saw minus the ones he disagreed with (spec §5).
  agreement() {
    const total = this.verdicts().filter(v => !v.onDemand).length;
    const disagreed = new Set(this.lines('resolved.jsonl').filter(r => r.disagree).map(r => r.id)).size;
    return { total, agreed: Math.max(0, total - disagreed), show: total >= 30 };
  }
}

module.exports = { EchoStore, STYLE_EVERY };
