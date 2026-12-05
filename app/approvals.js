// Pending approval requests: an agent wants to do something that needs the
// founder's OK. The UI receives an event and answers via POST /api/approvals/:id.
const crypto = require('crypto');

const TIMEOUT_MS = 10 * 60 * 1000;

class Approvals {
  constructor() { this.pending = new Map(); }

  // Returns a promise resolving to 'allow' | 'always' | 'deny'.
  request({ role, tool, request, emit, signal }) {
    const id = crypto.randomBytes(9).toString('base64url');
    return new Promise(resolve => {
      const finish = decision => {
        if (!this.pending.has(id)) return;
        clearTimeout(timer);
        this.pending.delete(id);
        emit({ type: 'approval_done', id, decision });
        resolve(decision);
      };
      const timer = setTimeout(() => finish('deny'), TIMEOUT_MS);
      signal?.addEventListener('abort', () => finish('deny'), { once: true });
      this.pending.set(id, { id, role, tool, request, finish });
      emit({ type: 'approval_request', id, role, tool, ...request });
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
