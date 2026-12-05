// Pending approval requests: an agent wants to do something that needs the
// founder's OK. The UI receives an event and answers via POST /api/approvals/:id.
const crypto = require('crypto');

const TIMEOUT_MS = 10 * 60 * 1000;

class Approvals {
  constructor({ onEvent = () => {} } = {}) { this.pending = new Map(); this.onEvent = onEvent; }

  // Returns a promise resolving to 'allow' | 'always' | 'deny'.
  request({ role, tool, request, emit, signal, timeoutMs = TIMEOUT_MS, unattended = false }) {
    const id = crypto.randomBytes(9).toString('base64url');
    return new Promise(resolve => {
      const finish = decision => {
        if (!this.pending.has(id)) return;
        clearTimeout(timer);
        this.pending.delete(id);
        emit({ type: 'approval_done', id, decision });
        this.onEvent({ type: 'approval_done', id, decision });
        resolve(decision);
      };
      const timer = setTimeout(() => finish('deny'), timeoutMs);
      signal?.addEventListener('abort', () => finish('deny'), { once: true });
      const at = new Date().toISOString();
      this.pending.set(id, { id, role, tool, request: { ...request, at, unattended }, finish });
      emit({ type: 'approval_request', id, role, tool, ...request, at, unattended });
      // Also tell every open window (approvals from automations have no chat open).
      this.onEvent({ type: 'approval_request', id, role, tool, ...request, at, unattended });
    });
  }

  answer(id, decision) {
    const p = this.pending.get(id);
    if (!p) return false;
    if (!['allow', 'always', 'deny'].includes(decision)) throw new Error('decision must be allow, always or deny');
    if (decision === 'always' && !p.request.grantKey) decision = 'allow';
    p.finish(decision);
    return true;
  }

  list() {
    return [...this.pending.values()].map(({ id, role, tool, request }) => ({ id, role, tool, ...request }));
  }
}

module.exports = { Approvals };
