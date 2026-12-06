// Echo Phase 0: signal capture. Append-only logs of what the founder decided,
// so Echo (the founder twin) can later learn "how Saba reviews".
//
//   <dataRoot>/echo/<projectId>/approvals.jsonl   every approval-card outcome
//   <dataRoot>/echo/<projectId>/disagree.jsonl    every "I disagree" with Echo
//
// Lives OUTSIDE the project brain (<dataRoot>/projects/<id>), so agents can't
// read or write it through brain tools; the gate already blocks ~/.solo-crew.
//
// Hard rule: this module only records. Nothing here (or anything named Echo)
// may call Approvals.answer; only the founder's UI does (server.js).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// User-facing name: Twin (renamed from Echo 2026-12-06). Code, data paths
// (app/echo, ~/.solo-crew/echo) and CREW_ECHO_MODEL keep "echo": no migration.
const ECHO_NAME = 'Twin'; // product name of the founder twin; use this in all copy
const FOUNDER_DECISIONS = ['allow', 'always', 'deny'];
const ECHO_VERDICTS = ['approve', 'changes', 'escalate'];
const MAX_TEXT = 500;

const clip = (s, n = MAX_TEXT) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};
const hash = s => crypto.createHash('sha256').update(String(s ?? '')).digest('hex').slice(0, 16);

class DecisionLog {
  // check(text) -> null if shareable, else a reason (Memory.check: secrets + private.md keywords)
  constructor({ dataRoot, projectId, check = () => null }) {
    if (!dataRoot || !projectId) throw new Error('dataRoot and projectId are required');
    if (!/^[A-Za-z0-9_-]+$/.test(projectId)) throw new Error('bad project id');
    this.projectId = projectId;
    this.dir = path.join(path.resolve(dataRoot), 'echo', projectId);
    this.check = check;
  }

  get approvalsFile() { return path.join(this.dir, 'approvals.jsonl'); }
  get disagreeFile() { return path.join(this.dir, 'disagree.jsonl'); }

  // Text that hits a secret or a private.md keyword is replaced, never stored.
  safe(text) {
    const t = clip(text);
    if (!t) return '';
    let why = null;
    try { why = this.check(t); } catch { why = 'privacy check failed'; }
    return why ? `[redacted: ${why}]` : t;
  }

  append(file, entry) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, JSON.stringify(entry) + '\n', { mode: 0o600 });
    return entry;
  }

  // One approval card, as the founder (or a timeout/abort) resolved it.
  // how: 'founder' (clicked in the UI) | 'timeout' | 'aborted'
  //    | 'auto' (full autonomy was on: no card was shown, outcome "auto (full autonomy)")
  recordApproval({ at, role, tool, request = {}, decision, how, unattended = false }) {
    if (!FOUNDER_DECISIONS.includes(decision)) throw new Error('bad decision');
    if (!['founder', 'timeout', 'aborted', 'auto'].includes(how)) throw new Error('bad how');
    return this.append(this.approvalsFile, {
      v: 1,
      at: at || new Date().toISOString(),
      decidedAt: new Date().toISOString(),
      project: this.projectId,
      role: String(role || ''),
      tool: String(tool || ''),
      risk: request.risk ? String(request.risk) : undefined,
      summary: this.safe(request.summary),
      detail: this.safe(request.detail),
      grant: request.grantKey ? this.safe(request.grantLabel || request.grantKey) : undefined,
      unattended: Boolean(unattended),
      decision,
      how,
      outcome: how === 'auto' ? 'auto (full autonomy)' : undefined,
      by: how === 'founder' ? 'founder' : 'system',
    });
  }

  // Format for Phase 1: the founder overrides an Echo verdict. Written only
  // from a real founder UI action (by is always 'founder').
  recordDisagreement({ role, chatId, output, echoVerdict, echoReason, echoRule, founderVerdict, note }) {
    if (!ECHO_VERDICTS.includes(echoVerdict)) throw new Error('bad echoVerdict');
    if (!ECHO_VERDICTS.includes(founderVerdict)) throw new Error('bad founderVerdict');
    return this.append(this.disagreeFile, {
      v: 1,
      at: new Date().toISOString(),
      project: this.projectId,
      role: String(role || ''),
      chatId: chatId ? String(chatId) : undefined,
      outputHash: hash(output), // the reply itself stays in the chat history
      echoVerdict,
      echoReason: this.safe(echoReason),
      echoRule: this.safe(echoRule),
      founderVerdict,
      note: this.safe(note),
      by: 'founder',
    });
  }

  read(file) {
    try {
      return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(l => {
        try { return [JSON.parse(l)]; } catch { return []; } // skip a torn last line
      });
    } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  }
  approvals() { return this.read(this.approvalsFile); }
  disagreements() { return this.read(this.disagreeFile); }
}

module.exports = { DecisionLog, ECHO_NAME, ECHO_VERDICTS, FOUNDER_DECISIONS };
