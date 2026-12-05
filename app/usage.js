// AI spend tracking and the daily budget. Costs are the SDK's estimates
// (total_cost_usd); on a Claude plan they show what the same usage would cost
// on the API, which is still the best signal of how heavy a chat is.
const fs = require('fs');
const path = require('path');

const dayKey = d => {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};

class Usage {
  constructor(config) {
    this.config = config;
    this.file = path.join(config.dir, 'usage.jsonl');
    this.cache = null;
  }

  entries() {
    if (this.cache) return this.cache;
    try {
      this.cache = fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    } catch { this.cache = []; }
    return this.cache;
  }

  // kind: chat | consult | automation | capture
  record({ role, thread = null, kind = 'chat', cost = 0, model = null }) {
    const c = Number(cost) || 0;
    if (c <= 0) return;
    const e = { at: new Date().toISOString(), role, thread, kind, cost: Math.round(c * 1e6) / 1e6, model };
    const list = this.entries(); // load before appending so the new line isn't counted twice
    fs.mkdirSync(this.config.dir, { recursive: true });
    fs.appendFileSync(this.file, JSON.stringify(e) + '\n', { mode: 0o600 });
    list.push(e);
  }

  settings() {
    const s = this.config.data.settings || {};
    return { dailyBudgetUsd: s.dailyBudgetUsd ?? null, models: s.models || {} };
  }
  updateSettings({ dailyBudgetUsd, models }) {
    const s = (this.config.data.settings ||= {});
    if (dailyBudgetUsd !== undefined) {
      const v = dailyBudgetUsd === null || dailyBudgetUsd === '' ? null : Number(dailyBudgetUsd);
      if (v !== null && !(v > 0 && v < 10000)) throw new Error('Daily budget must be a positive number of dollars, or empty for no limit');
      s.dailyBudgetUsd = v;
    }
    if (models) {
      const allowed = new Set(['', 'haiku', 'sonnet', 'opus', 'fable']);
      for (const [role, m] of Object.entries(models)) {
        if (!allowed.has(m)) throw new Error(`Unknown model "${m}"`);
        s.models = s.models || {};
        if (m) s.models[role] = m; else delete s.models[role];
      }
    }
    this.config.save();
    return this.settings();
  }
  modelFor(role, fallback) { return this.settings().models[role] || fallback || undefined; }

  spent({ since, role, kind } = {}) {
    const from = since ? new Date(since).getTime() : 0;
    return this.entries().filter(e => new Date(e.at).getTime() >= from && (!role || e.role === role) && (!kind || e.kind === kind))
      .reduce((n, e) => n + e.cost, 0);
  }
  todayStart() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }
  spentToday() { return this.spent({ since: this.todayStart() }); }

  // Remaining budget today, or Infinity when there's no limit.
  remainingToday() {
    const b = this.settings().dailyBudgetUsd;
    return b ? Math.max(0, b - this.spentToday()) : Infinity;
  }
  assertBudget() {
    const b = this.settings().dailyBudgetUsd;
    if (b && this.remainingToday() <= 0.001) {
      throw new Error(`Daily AI budget reached ($${this.spentToday().toFixed(2)} of $${b.toFixed(2)}). Raise it on the Today page or wait until tomorrow.`);
    }
  }

  summary() {
    const today = this.todayStart();
    const month = new Date(today.getFullYear(), today.getMonth(), 1);
    const last30 = new Date(today.getTime() - 29 * 86400000);
    const byDay = {};
    for (let i = 0; i < 30; i++) byDay[dayKey(last30.getTime() + i * 86400000)] = 0;
    const byRole = {};
    const byKind = {};
    for (const e of this.entries()) {
      const t = new Date(e.at);
      if (t >= last30) byDay[dayKey(t)] = (byDay[dayKey(t)] || 0) + e.cost;
      if (t >= month) {
        byRole[e.role] = (byRole[e.role] || 0) + e.cost;
        byKind[e.kind] = (byKind[e.kind] || 0) + e.cost;
      }
    }
    return {
      today: this.spentToday(), month: this.spent({ since: month }), budget: this.settings().dailyBudgetUsd,
      days: Object.entries(byDay).map(([day, cost]) => ({ day, cost })), byRole, byKind,
    };
  }
}

module.exports = { Usage, dayKey };
