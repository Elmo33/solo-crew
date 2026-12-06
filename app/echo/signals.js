// Twin learning, L2 (design-twin-learning.md §2, §4.3): the manager's
// corrections, grouped and COUNTED BY CODE. The model only words them.
//
//   disagree.jsonl   "I disagree" and "Not needed" on Twin's verdicts
//   alerts           Needs-you alerts marked Completed / Disregard
//   approvals.jsonl  cards the manager answered BY HAND (how: founder) only.
//                    Rows with outcome "auto…" (Full autonomy) are no decision
//                    at all and are ignored, or Twin would learn "approves everything".
const MAX_GROUPS = 25;
const EXAMPLES = 3;
const clip = (s, n = 120) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// Approvals that are a real decision by the manager.
const manual = a => a.how === 'founder' && !String(a.outcome || '').startsWith('auto') && ['allow', 'always', 'deny'].includes(a.decision);

/**
 * log:    DecisionLog (approvals(), disagreements())
 * alerts: [{ role, title, outcome, resolvedAt }]
 * since:  ISO time of the last learned version ('' = never)
 * check:  text -> null | reason (private.md + secrets)
 * -> [{ n, key, label, count, fresh, examples }] biggest first
 */
function collectSignals({ log = null, alerts = [], since = '', check = () => null }) {
  const groups = new Map();
  const add = (key, label, at, example) => {
    const g = groups.get(key) || { key, label, count: 0, fresh: 0, examples: [], last: '' };
    g.count++;
    if (!since || String(at || '') > since) g.fresh++;
    const ex = clip(example);
    let why = null;
    try { why = ex && check(ex); } catch { why = 'check failed'; }
    if (ex && !why && !/^\[redacted/.test(ex) && !g.examples.includes(ex)) g.examples.unshift(ex);
    g.examples = g.examples.slice(0, EXAMPLES);
    if (String(at || '') > g.last) g.last = String(at || '');
    groups.set(key, g);
  };
  const safe = fn => { try { return fn() || []; } catch { return []; } };

  for (const d of safe(() => log?.disagreements())) {
    if (d.by !== 'founder') continue;
    const role = d.role || 'someone';
    if (d.note === 'Not needed' && d.echoVerdict === 'escalate') add(`notneeded:${role}`, `"Not needed" on things Twin sent you from ${role}`, d.at, d.echoReason);
    else add(`disagree:${role}:${d.echoVerdict}>${d.founderVerdict}`, `Overruled Twin on ${role}: Twin said ${d.echoVerdict}, you said ${d.founderVerdict}`, d.at, d.note || d.echoReason);
  }
  for (const a of alerts) {
    if (!['completed', 'disregarded'].includes(a.outcome)) continue;
    add(`alert:${a.role || 'someone'}:${a.outcome}`, `${a.outcome === 'completed' ? 'Handled' : 'Disregarded'} an alert from ${a.role || 'someone'}`, a.resolvedAt, a.title);
  }
  for (const a of safe(() => log?.approvals()).filter(manual)) {
    add(`approval:${a.role}:${a.decision === 'deny' ? 'deny' : 'allow'}`, `${a.decision === 'deny' ? 'Denied' : 'Allowed'} a ${a.role} action by hand`, a.decidedAt || a.at, a.summary);
  }
  return [...groups.values()]
    .sort((x, y) => y.count - x.count || y.last.localeCompare(x.last))
    .slice(0, MAX_GROUPS)
    .map(({ last, ...g }, i) => ({ n: i + 1, ...g }));
}

module.exports = { collectSignals, manual };
