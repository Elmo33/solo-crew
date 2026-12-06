// Echo Phase 1 (backend): reviews a specialist's final reply the way Saba would.
// User-facing name: Twin (ECHO_NAME). Code and data keep "echo".
//
// Hard rules (spec-founder-twin.md), enforced here in code:
//  1. Advisory only: Echo's model calls have no tools (capture.js sdkModel).
//  2. Never answers approval cards: nothing in app/echo touches Approvals
//     (test/echo-phase0.test.js walks app/ to prove only server.js calls answer).
//  3. An approve is a label, never consent: nothing is written to the brain.
//  4. Code-forced escalation before AND after the model (classify.js).
//  5. Authorship from the server: verdicts are author 'echo'; only messages the
//     chat endpoint tagged from: 'founder' feed the style profile.
//  6. Reviewed content is untrusted (review.js fences it; steering escalates).
//  7. At most 2 rounds: one automatic revision, then it goes to Saba.
const { ECHO_NAME } = require('../decision-log');
const { EchoStore, STYLE_EVERY } = require('./store');
const { forcedEscalation, STEERING, FORCED_OFF_ROLES } = require('./classify');
const review = require('./review');

const MAX_ROUNDS = 2;

// The part of a founder message the founder actually typed. The UI prefills
// some messages with agent text: inbox tasks ("Work on this task from your
// inbox…") and transfers (the founder's request + "---\n_From <role>:_ brief").
function ownWords(text) {
  const t = String(text || '');
  if (/^Work on this task from your inbox\b/.test(t)) return '';
  return t.replace(/\n+---\n_From [^\n]*?:_[\s\S]*$/, '').trim();
}

class Echo {
  /**
   * store:   EchoStore for the active project
   * model:   async (system, prompt) => text   (no tools; null = no model available)
   * brain:   the project's Brain (conversations, founder.md, company.md)
   * roles:   () => role ids
   * log:     DecisionLog (Phase 0) for "I disagree"
   * onEvent: broadcast to every open window; notify: founder alert (opt-in)
   */
  constructor({ store, model = null, brain, roles = () => [], log = null, onEvent = () => {}, notify = null }) {
    Object.assign(this, { store, model, brain, roles, log, onEvent, notify });
    this.styleRunning = null;
  }

  static forProject({ dataRoot, projectId, check, ...rest }) {
    return new Echo({ store: new EchoStore({ dataRoot, projectId, check }), ...rest });
  }

  enabledFor(role) { return Boolean(this.model) && this.store.enabledFor(role); }

  // ------------------------------------------------------------ reviewing
  async review({ role, thread = 'main', userText = '', reply, round = 1, onDemand = false }) {
    const check = t => this.store.private(t);
    let v;
    const pre = forcedEscalation({ role, text: reply, check });
    if (pre) v = { verdict: 'escalate', reason: pre.reason, rule: 'always goes to you', forced: true, topic: pre.topic };
    else {
      if (!this.model) throw new Error(`${ECHO_NAME} has no model available`);
      v = await review.reviewReply({ model: this.model, personality: this.store.personality(), style: this.store.style(), role, userText, reply });
      // After the model: its own words must not carry private data or steering.
      const why = check(`${v.reason}\n${v.rule}`);
      if (why || STEERING.test(v.reason)) v = { verdict: 'escalate', reason: why ? `${ECHO_NAME}'s reason touched a private topic` : `${ECHO_NAME}'s answer looked steered`, rule: '', forced: true, topic: why ? 'private' : 'steering' };
      if (v.verdict === 'changes' && round >= MAX_ROUNDS && !onDemand) {
        v = { ...v, verdict: 'escalate', reason: `Still needs changes after ${MAX_ROUNDS - 1} revision: ${v.reason}`, forced: true, topic: 'rounds' };
      }
    }
    const entry = this.store.logVerdict({ role, thread, reply, ...v, round, onDemand });
    const out = { id: entry.id, verdict: entry.verdict, reason: entry.reason, rule: entry.rule, forced: entry.forced, topic: entry.topic, round, author: 'echo' };
    if (out.verdict === 'escalate' && !onDemand) {
      const count = this.store.needsYou().length;
      this.onEvent({ type: 'echo', role, thread, needsYou: count });
      if (this.store.settings().notify && this.notify) this.notify({ role, title: `${ECHO_NAME}: needs you`, message: out.reason });
    }
    return out;
  }

  /**
   * After a specialist's final reply (engine-agent.js chat()).
   *   annotate(verdict): attach the verdict to the reply in the chat history
   *   revise(prompt):    run ONE more specialist turn with Echo's feedback; returns the new reply
   * Returns the list of verdicts (1 or 2).
   */
  async afterReply({ role, thread, userText, reply, annotate = () => {}, revise = null, emit = () => {} }) {
    const out = [];
    let current = reply;
    for (let round = 1; round <= MAX_ROUNDS; round++) {
      const v = await this.review({ role, thread, userText, reply: current, round });
      out.push(v);
      annotate(v);
      emit({ type: 'echo_verdict', role, thread, ...v });
      if (v.verdict !== 'changes' || !revise) break;
      current = await revise(review.revisionPrompt(v));
    }
    return out;
  }

  // ------------------------------------------- the founder's own messages
  // Only messages the chat endpoint tagged from: 'founder' (server-side),
  // never consult questions, agent text or Echo's feedback.
  founderMessages() {
    const out = [];
    for (const role of this.roles()) {
      let threads = [];
      try { threads = this.brain.listThreads(role); } catch { continue; }
      for (const t of threads) {
        if (t.id === 'consults') continue;
        for (const m of this.brain.loadConversation(role, t.id).messages || []) {
          if (m.role === 'user' && m.from === 'founder' && !m.via && !m.author && m.text) out.push({ ts: m.ts || '', text: m.text });
        }
      }
    }
    return out.sort((a, b) => a.ts.localeCompare(b.ts)).map(m => ownWords(m.text)).filter(t => t && !this.store.private(t));
  }

  // Called for each message Saba sends; refreshes the style profile every STYLE_EVERY.
  noteFounderMessage() {
    const due = this.store.noteFounderMessage();
    const st = this.store.settings();
    if (due && st.enabled && !st.paused && this.model && !this.styleRunning) {
      this.styleRunning = this.refreshStyle().catch(e => console.error(`${ECHO_NAME} style refresh: ${e.message}`)).finally(() => { this.styleRunning = null; });
    }
    return due;
  }

  async refreshStyle() {
    if (!this.model) throw new Error(`${ECHO_NAME} has no model available`);
    const messages = this.founderMessages().slice(-200);
    if (!messages.length) throw new Error('No messages from you yet to learn from');
    const profile = await review.draftStyle({ model: this.model, messages, previous: this.store.style()?.profile || '', rules: this.store.personality().rules });
    this.store.resetSeen();
    if (!profile.trim()) return this.store.style();
    const v = this.store.saveStyle({ profile, basedOn: messages.length });
    this.onEvent({ type: 'echo_learned', version: v.version, changes: v.changes });
    return v;
  }

  // Setup: "Generate from my messages". A draft only; Saba edits it before saving.
  async generatePersonality() {
    if (!this.model) throw new Error(`${ECHO_NAME} has no model available`);
    const draft = await review.draftPersonality({
      model: this.model, messages: this.founderMessages(),
      founderMd: this.safeRead('founder.md'), companyMd: this.safeRead('company.md'),
    });
    return this.store.filterPersonality(draft);
  }
  // First name from founder.md ("**Name & location / time zone:** Saba M…"), for "Saba's twin".
  managerName() {
    const line = this.safeRead('founder.md').match(/\*\*Name[^*]*:\*\*\s*([^\n,]+)/i)?.[1] || '';
    const first = line.trim().split(/\s+/)[0] || '';
    return /^(TODO|-|—)?$/i.test(first) ? '' : first.replace(/[^\p{L}\p{M}'-]/gu, '').slice(0, 30);
  }
  safeRead(rel) { try { return this.brain.read(rel) || ''; } catch { return ''; } }

  // ------------------------------------------------------ founder actions
  disagree({ id, founderVerdict, note, output = '' }) {
    const v = this.store.verdict(id);
    if (!v) throw new Error('unknown verdict');
    this.log?.recordDisagreement({ role: v.role, chatId: v.thread, output, echoVerdict: v.verdict, echoReason: v.reason, echoRule: v.rule, founderVerdict, note });
    this.store.markDisagreed(id, founderVerdict);
    return this.store.agreement();
  }

  summary() {
    const s = this.store.settings();
    return {
      name: ECHO_NAME, managerName: this.managerName(), enabled: s.enabled, roles: s.roles, notify: s.notify, paused: s.paused,
      forcedOff: [...FORCED_OFF_ROLES], ready: !this.store.personalityEmpty(),
      modelAvailable: Boolean(this.model), personality: this.store.personality(),
      style: { current: this.store.style(), versions: this.store.styleVersions().reverse(), every: STYLE_EVERY, seen: s.seen },
      needsYou: this.store.needsYou(), agreement: this.store.agreement(),
    };
  }
}

module.exports = { Echo, MAX_ROUNDS, ownWords };
