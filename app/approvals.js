// Pending approval requests: an agent wants to do something that needs the
// founder's OK. The UI receives an event and answers via POST /api/approvals/:id.
// Every outcome is appended to the project's Echo decision log (decision-log.js).
// Only the founder's UI may call answer(); Echo never does (spec hard rule 2).
const crypto = require('crypto');

const TIMEOUT_MS = 10 * 60 * 1000;

class Approvals {
  // log: () => DecisionLog | null, the active project's log at request time
  constructor({ onEvent = () => {}, log = () => null } = {}) {
    this.pending = new Map(); this.onEvent = onEvent; this.log = log;
  }

  // Returns a promise resolving to 'allow' | 'always' | 'deny'.
  request({ role, tool, request, emit, signal, timeoutMs = TIMEOUT_MS, unattended = false }) {
    const id = crypto.randomBytes(9).toString('base64url');
    let log = null;
    try { log = this.log(); } catch { /* logging is best effort */ }
    return new Promise(resolve => {
      const at = new Date().toISOString();
      const finish = (decision, how) => {
        if (!this.pending.has(id)) return;
        clearTimeout(timer);
        this.pending.delete(id);
        try { log?.recordApproval({ at, role, tool, request, decision, how, unattended }); }
        catch (e) { console.error(`approval log: ${e.message}`); }
        emit({ type: 'approval_done', id, decision });
        this.onEvent({ type: 'approval_done', id, decision });
        resolve(decision);
      };
      const timer = setTimeout(() => finish('deny', 'timeout'), timeoutMs);
      signal?.addEventListener('abort', () => finish('deny', 'aborted'), { once: true });
      this.pending.set(id, { id, role, tool, request: { ...request, at, unattended }, finish });
      emit({ type: 'approval_request', id, role, tool, ...request, at, unattended });
      // Also tell every open window (approvals from automations have no chat open).
      this.onEvent({ type: 'approval_request', id, role, tool, ...request, at, unattended });
    });
  }

  // Full autonomy was on, so no card was shown: keep the audit trail anyway.
  // Never resolves a pending card and never counts as the founder's click.
  recordAuto({ role, tool, request, unattended = false }) {
    try { this.log()?.recordApproval({ role, tool, request, decision: 'allow', how: 'auto', unattended }); }
    catch (e) { console.error(`approval log: ${e.message}`); }
  }

  // The founder's click. Called only from the /api/approvals/:id endpoint.
  answer(id, decision) {
    const p = this.pending.get(id);
    if (!p) return false;
    if (!['allow', 'always', 'deny'].includes(decision)) throw new Error('decision must be allow, always or deny');
    if (decision === 'always' && !p.request.grantKey) decision = 'allow';
    p.finish(decision, 'founder');
    return true;
  }

  list() {
    return [...this.pending.values()].map(({ id, role, tool, request }) => ({ id, role, tool, ...request }));
  }
}

module.exports = { Approvals };
