// Auto-capture: after every reply, a small model reads the exchange and pulls
// out durable facts, decisions and open questions (plus a one-line summary)
// into the shared brain. Runs in the background; never blocks a reply.
const { agentEnv } = require('./engine-agent');

const MAX_EXCHANGE = 14000;

function buildPrompt({ role, exchange, recentFacts, privateRules }) {
  return `You maintain the shared memory of a one-person company's AI team. Read one exchange between the founder and the "${role}" specialist and extract what is DURABLE and worth every other specialist knowing.

Return ONLY JSON, no prose:
{"summary": "<one line, max 25 words: what this exchange was about and its outcome>",
 "items": [{"kind": "fact" | "decision" | "question", "text": "<one self-contained sentence>"}]}

Rules:
- Durable = still true and useful in a month: who/what/where, constraints, commitments, deadlines, preferences, decisions the founder made or approved, open questions that need the founder.
- Only what the FOUNDER stated, decided or confirmed. Not the specialist's suggestions unless the founder accepted them. No speculation.
- Write in third person ("Saba is employed through Deel"), concrete, with dates/names when given. Max 8 items; usually 0-4. Return an empty list if nothing durable.
- Skip anything already in the known facts below (even if worded differently).
- NEVER include anything covered by "Never share" in the private rules below, not even paraphrased or hinted (no amounts, no terms). Things under "OK to share" are fine. Never include secrets, passwords, keys, ID numbers, addresses or bank details.

<private rules>
${privateRules}
</private rules>

<known facts (recent)>
${recentFacts || '(none)'}
</known facts>

<exchange>
${exchange}
</exchange>`;
}

function parseJson(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('no JSON in capture output');
  const data = JSON.parse(t.slice(start, end + 1));
  return { summary: String(data.summary || ''), items: Array.isArray(data.items) ? data.items.slice(0, 8) : [] };
}

// A "model" is async (system, prompt) -> text.
function sdkModel(model = process.env.CREW_CAPTURE_MODEL || 'haiku', onCost = () => {}) {
  return async (system, prompt) => {
    const sdk = await import('@anthropic-ai/claude-agent-sdk');
    let out = '';
    for await (const m of sdk.query({
      prompt,
      options: {
        systemPrompt: { type: 'custom', prompt: system, snapshot: false },
        tools: [], mcpServers: {}, settingSources: [], strictMcpConfig: true,
        permissionMode: 'default', canUseTool: async () => ({ behavior: 'deny', message: 'no tools' }),
        maxTurns: 1, model, env: agentEnv(), persistSession: false,
      },
    })) {
      if (m.type === 'result') {
        onCost(Number(m.total_cost_usd) || 0);
        if (m.subtype !== 'success') throw new Error(m.subtype);
        out = m.result;
      }
    }
    return out;
  };
}

function providerModel(provider) {
  return async (system, prompt) => {
    const state = provider.start(system, [{ role: 'user', text: prompt }]);
    const res = await provider.call(state, [], { maxTokens: 1200 });
    return res.text;
  };
}

class Capture {
  constructor({ memory, model, enabled = true, log = () => {} }) {
    Object.assign(this, { memory, model, enabled, log });
    this.queues = new Map(); // role -> promise chain (one capture at a time per role)
    this.stats = { runs: 0, added: 0, privateBlocked: 0, errors: 0, last: null };
  }

  exchangeText({ userText, attachments = [], reply, events = [] }) {
    const consults = events.filter(e => e.type === 'consult_end' && e.answer)
      .map(e => `(${e.to} was consulted: "${e.question}" → ${e.answer})`).join('\n');
    const files = attachments.length ? `\n[Founder attached: ${attachments.map(a => a.name).join(', ')}]` : '';
    const t = `FOUNDER: ${userText || '(sent files)'}${files}\n\nSPECIALIST: ${reply}${consults ? `\n\n${consults}` : ''}`;
    return t.length > MAX_EXCHANGE ? t.slice(0, MAX_EXCHANGE / 2) + '\n…\n' + t.slice(-MAX_EXCHANGE / 2) : t;
  }

  // Extract and store. Returns { added, skipped, summary }.
  async run(role, exchange) {
    const recentFacts = this.memory.factEntries().slice(-80).map(e => `- ${e.text}`).join('\n');
    const privateRules = this.memory.brain.read('private.md').split('\n').filter(l => !/^\s*>/.test(l)).join('\n');
    const raw = await this.model('You extract durable memory as strict JSON.', buildPrompt({ role, exchange, recentFacts, privateRules }));
    const { summary, items } = parseJson(raw);
    const result = this.memory.addFacts(items, { role, via: 'capture' });
    if (summary) this.memory.addSummary(role, summary);
    await this.memory.compactFacts(entries => this.summariseOld(entries));
    this.stats.runs++;
    this.stats.added += result.added.length;
    this.stats.privateBlocked += result.skipped.private.length;
    this.stats.last = new Date().toISOString();
    return { ...result, summary };
  }

  async summariseOld(entries) {
    const list = entries.map(e => `- ${e.date} [${e.role}] (${e.kind}) ${e.text}`).join('\n');
    const raw = await this.model('You condense logs faithfully.',
      `Condense these facts into at most 15 bullet points ("- ..."), keeping every still-relevant constraint, decision and open question; merge duplicates; drop nothing important. Output only the bullets.\n\n${list}`);
    return String(raw || '').split('\n').filter(l => /^\s*[-*] /.test(l)).map(l => l.replace(/^\s*[*]/, '-').trim()).join('\n');
  }

  // Fire-and-forget after a reply. Errors are logged, never thrown.
  enqueue(role, payload) {
    if (!this.enabled) return Promise.resolve(null);
    const prev = this.queues.get(role) || Promise.resolve();
    const next = prev.then(() => this.run(role, this.exchangeText(payload)))
      .then(r => { if (r.added.length) this.log(`  🧠 ${role}: captured ${r.added.length} fact(s)`); return r; })
      .catch(e => { this.stats.errors++; this.log(`  ⚠ auto-capture (${role}) failed: ${e.message}`); return null; });
    this.queues.set(role, next);
    return next;
  }

  idle() { return Promise.all([...this.queues.values()]); }
}

module.exports = { Capture, sdkModel, providerModel, parseJson, buildPrompt };
