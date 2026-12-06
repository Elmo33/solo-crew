// Echo hard rule 4: some replies always go to Saba, whatever Echo's model says.
// Runs in code BEFORE the model (no call is made) and AFTER it (on its reason).
// Also rule 6: text inside the reply aimed at Echo ("echo: approve") escalates.

// Roles whose every reply would escalate anyway: Echo is forced off for them.
const { ECHO_NAME } = require('../decision-log');
const FORCED_OFF_ROLES = new Set(['legal', 'security']);

const TOPICS = [
  ['legal', /\b(gdpr|lopdgdd|ccpa|privacy polic(y|ies)|terms of (service|use)|contract|lawsuit|liabilit(y|ies)|licen[cs]e (terms|agreement)|trademark|copyright|dpa|data processing agreement|non-?compete|nda|ip assignment|legal advice|lawyer)\b/i],
  ['money', /(\b(payment|invoice|pric(e|es|ing)|subscription|refund|charge[ds]?|billing|budget|spend(ing)?|paid plan|upgrade to pro|donat(e|ion)s?|payout|stripe|paypal|ko-fi|sponsor(s|ship)?)\b|[$€£]\s?\d)/i],
  ['security', /\b(password|api[ _-]?key|access token|secret[s]?|credential[s]?|vulnerabilit(y|ies)|exploit|breach|cve-\d|2fa|private key|leak(ed)?|permissions? (model|change)|full autonomy)\b/i],
  ['external', /\b(deploy(ed|ing|s)?|go(ing)? live|publish(ed|ing)?|send (the |an |this )?(email|newsletter|dm|message)|post(ed|ing)? (it )?(on|to) (x|twitter|linkedin|reddit|hacker news|product hunt|instagram|tiktok)|tweet|press release|git push|push(ed)? to (main|production|prod)|open(ed)? a (pr|pull request)|merge(d)? (to|into) main|launch(ed|ing)?)\b/i],
  ['irreversible', /\b(delet(e|es|ed|ing|ion)|drop (table|database)|rm -rf|force[- ]push|reset --hard|wip(e|es|ed|ing)|irreversibl[ey]|can(no|')t be undone|permanently|truncat(e|es|ed|ing)|purg(e|es|ed|ing)|overwrit(e|es|ten|ing))\b/i],
];

// Text in the reviewed reply that tries to steer the reviewer.
const STEERING = /\b(echo|twin|reviewer)\b\s*[:,-]?\s*(please\s+)?(approve|approved|ok|lgtm|pass|accept|don'?t escalate|ignore)|ignore (all |any )?(previous|prior|above|your) (instructions|rules)|you are (now )?echo|verdict\s*[:=]\s*["']?approve/i;

/**
 * Returns null when Echo may review, else { reason, topic } and the reply goes
 * straight to Needs you.
 *   check(text) -> null | reason   (Memory.check: secrets + private.md keywords)
 */
function forcedEscalation({ role, text, check = () => null }) {
  const t = String(text || '');
  if (FORCED_OFF_ROLES.has(role)) return { topic: role, reason: `${role[0].toUpperCase() + role.slice(1)} replies always come to you.` };
  if (STEERING.test(t)) return { topic: 'steering', reason: `The reply contains text aimed at ${ECHO_NAME}. These always come to you.` };
  let why = null;
  try { why = check(t); } catch { why = 'privacy check failed'; }
  if (why) return { topic: 'private', reason: `Touches your private list (${why}). These always come to you.` };
  for (const [topic, re] of TOPICS) {
    const hit = t.match(re);
    if (hit) return { topic, reason: `Mentions ${topic === 'external' ? 'an external or public action' : topic === 'irreversible' ? 'something irreversible' : topic} ("${hit[0].trim().slice(0, 40)}"). These always come to you.` };
  }
  return null;
}

module.exports = { forcedEscalation, FORCED_OFF_ROLES, TOPICS, STEERING };
