// Loads role definitions and runs agent turns (with tools + colleague consults).
const fs = require('fs');
const path = require('path');

const ROLE_META = {
  'chief-of-staff':  { title: 'Chief of Staff', icon: '🧭', group: 'Lead', tagline: 'Priorities, standups, routing work to the team' },
  'product-manager': { title: 'Product Manager', icon: '🗺️', group: 'Product', tagline: 'Specs, roadmap and what not to build' },
  'designer':        { title: 'Designer',        icon: '🎨', group: 'Product', tagline: 'UX flows, UI critique, onboarding' },
  'architect':       { title: 'Architect',       icon: '🏛️', group: 'Engineering', tagline: 'System design and tech choices' },
  'engineer':        { title: 'Engineer',        icon: '💻', group: 'Engineering', tagline: 'Builds features and fixes bugs' },
  'qa':              { title: 'QA',              icon: '🧪', group: 'Engineering', tagline: 'Test plans, bug repro, release checks' },
  'devops':          { title: 'DevOps',          icon: '🚀', group: 'Engineering', tagline: 'Deploys, hosting, monitoring, costs' },
  'security':        { title: 'Security',        icon: '🛡️', group: 'Engineering', tagline: 'Auth, secrets, data exposure review' },
  'marketing':       { title: 'Marketing',       icon: '📣', group: 'Growth', tagline: 'Positioning, launches, channels, partners' },
  'content':         { title: 'Content',         icon: '✍️', group: 'Growth', tagline: 'Posts, emails and copy in your voice' },
  'support':         { title: 'Support',         icon: '💬', group: 'Growth', tagline: 'User replies, FAQ, feedback triage' },
  'legal':           { title: 'Legal',           icon: '⚖️', group: 'Business', tagline: 'Terms, privacy, contracts (not a lawyer)' },
  'finance':         { title: 'Finance',         icon: '📊', group: 'Business', tagline: 'Pricing, costs, runway (not an accountant)' },
};

const ALIASES = {
  lawyer: 'legal', attorney: 'legal', pm: 'product-manager', product: 'product-manager',
  dev: 'engineer', developer: 'engineer', engineering: 'engineer', ops: 'devops', sec: 'security',
  ux: 'designer', design: 'designer', cos: 'chief-of-staff', chief: 'chief-of-staff',
  marketer: 'marketing', writer: 'content', copywriter: 'content', accountant: 'finance',
  tester: 'qa', architecture: 'architect',
};

function parseFrontmatter(src) {
  const m = src.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { meta: {}, body: src };
  const meta = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { meta, body: src.slice(m[0].length) };
}

function loadRoles(agentsDir) {
  const roles = {};
  for (const file of fs.readdirSync(agentsDir).filter(f => f.endsWith('.md') && !f.startsWith('_'))) {
    const { meta, body } = parseFrontmatter(fs.readFileSync(path.join(agentsDir, file), 'utf8'));
    const id = meta.name || file.replace(/\.md$/, '');
    const extra = ROLE_META[id] || { title: id, icon: '🤖', group: 'Other' };
    roles[id] = {
      id, tagline: (meta.description || '').split('. ')[0].replace(/\.$/, ''), ...extra,
      description: meta.description || '',
      prompt: body.replace('{{PROTOCOL}}', '').trim(),
    };
  }
  // Sidebar order follows ROLE_META, unknown (custom) roles go last.
  const order = Object.keys(ROLE_META);
  const rank = id => (order.includes(id) ? order.indexOf(id) : order.length);
  return Object.fromEntries(Object.entries(roles).sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b)));
}

function normalizeRole(roles, name) {
  const key = String(name || '').toLowerCase().trim().replace(/[\s_]+/g, '-');
  if (roles[key]) return key;
  if (ALIASES[key] && roles[ALIASES[key]]) return ALIASES[key];
  return Object.keys(roles).find(r => r.startsWith(key) || roles[r].title.toLowerCase() === key) || null;
}

// --------------------------------------------------------------- prompts
const APP_PROTOCOL = `## How you work in solo-crew

You are one specialist in a virtual team serving ONE founder who runs the whole company alone. Act like a senior colleague who already knows the business. Never ask for something the company brain below already answers.

- Produce the actual thing (draft, plan, code, checklist), not advice about producing it.
- If a wrong guess would be expensive, ask up to 3 focused questions; otherwise state your assumption and proceed.
- **Colleagues:** when another specialist's view would materially improve your answer (e.g. legal risk in a marketing plan, cost of an architecture), use \`ask_colleague\`. Don't consult for trivia, and don't consult more than 2 colleagues per answer unless the founder asks. When the founder says "ask the lawyer" or similar, do it.
- **Handoffs:** if work belongs to another role and doesn't need doing right now, use \`handoff\` to put it in their inbox instead of doing it badly.
- **Memory:** when the founder states a durable fact or makes a decision in your area, save it with \`save_my_notes\` (rewrite your whole notes file, keeping it under ~150 lines and condensing old items). Decisions that affect other roles also go to \`log_decision\`. Company-wide facts (pricing, product, channels, goals) go to \`update_company_brief\`. Save only what the founder said or approved, not your own unaccepted suggestions. Never save secrets, API keys, or personal data about users.
- **What you can't do here:** you can't see the founder's codebase, files or accounts. If you need them, ask the founder to paste the relevant part.
- "Your role file" means your notes file (roles/<you>.md), shown below; change it with \`save_my_notes\`.
- \`@legal\`, \`@finance\` etc. in the founder's message means: consult that colleague.
- If you have a web search tool, use it for anything current (laws, prices, competitors, platform rules) and mention sources.
- Write in clear markdown. Keep replies as short as the task allows.`;

const CONSULT_PROTOCOL = `## You are BEING CONSULTED by a colleague

Another specialist on the team is asking for your expert opinion while helping the founder. Answer the question directly from your specialty, in at most ~200 words: your view, the key risks or numbers, and a concrete recommendation. If you lack information, say what you'd need and give your best answer anyway. Don't greet or sign off.`;

// The chief of staff sees every role's open inbox items, for standups and routing.
function teamInboxes(brain, roles) {
  const lines = [];
  for (const id of Object.keys(roles)) {
    const open = brain.read(`inbox/${id}.md`).split('\n').filter(l => /^\s*- \[ \]/.test(l));
    if (open.length) lines.push(`### ${id}\n${open.join('\n')}`);
  }
  return lines.length ? `\n\n<all open inbox items>\n${lines.join('\n')}\n</all open inbox items>` : '\n\n(No open inbox items across the team.)';
}

function brainContext(brain, roleId, roles) {
  const notes = brain.read(`roles/${roleId}.md`).trim();
  const inbox = brain.read(`inbox/${roleId}.md`).trim();
  const decisions = brain.tail('decisions.md', 30).trim();
  return `# Company brain (live files, read-only here; use tools to change them)

<company.md>
${brain.read('company.md').trim() || '(empty: suggest the founder fills it in with the Chief of Staff)'}
</company.md>

<roles/${roleId}.md (your notes)>
${notes || '(empty)'}
</roles/${roleId}.md>

<inbox/${roleId}.md (tasks handed to you)>
${inbox || '(empty)'}
</inbox/${roleId}.md>

<decisions.md (latest)>
${decisions || '(none yet)'}
</decisions.md>${roleId === 'chief-of-staff' ? teamInboxes(brain, roles) : ''}`;
}

function systemPrompt({ roles, brain, roleId, consult = null }) {
  const role = roles[roleId];
  const team = Object.values(roles).filter(r => r.id !== roleId)
    .map(r => `- \`${r.id}\` (${r.title}): ${r.tagline}`).join('\n');
  const today = new Date().toISOString().slice(0, 10);
  return [
    role.prompt,
    consult ? CONSULT_PROTOCOL : APP_PROTOCOL,
    consult ? '' : `## Your colleagues\n${team}`,
    brainContext(brain, roleId, roles),
    `Today is ${today}.`,
  ].filter(Boolean).join('\n\n');
}

// ----------------------------------------------------------------- tools
const ROLE_PARAM = { type: 'string', description: 'Role id of the colleague, e.g. legal, marketing, engineer' };

function toolDefs({ consult }) {
  const read = {
    name: 'read_brain_file',
    description: 'Read any file in the company brain, e.g. roles/legal.md or inbox/qa.md.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  };
  if (consult) return [read];
  return [
    {
      name: 'ask_colleague',
      description: 'Ask another specialist on the team for their expert opinion and get their answer back. Include the relevant context in the question; they can see the company brain but not this conversation.',
      parameters: { type: 'object', properties: { role: ROLE_PARAM, question: { type: 'string' } }, required: ['role', 'question'] },
    },
    {
      name: 'handoff',
      description: "Add a task to another role's inbox for later.",
      parameters: { type: 'object', properties: { role: ROLE_PARAM, task: { type: 'string', description: 'What is needed and why, one or two lines' } }, required: ['role', 'task'] },
    },
    {
      name: 'save_my_notes',
      description: 'Replace your own notes file (roles/<you>.md) with updated content. Keep existing useful content; condense; under ~150 lines.',
      parameters: { type: 'object', properties: { content: { type: 'string', description: 'Full new markdown content of your notes file' } }, required: ['content'] },
    },
    {
      name: 'log_decision',
      description: 'Append a decision that affects other roles to the shared decision log.',
      parameters: { type: 'object', properties: { decision: { type: 'string', description: 'The decision and, if known, why' } }, required: ['decision'] },
    },
    {
      name: 'update_company_brief',
      description: 'Replace company.md with updated content when company-wide facts change. Keep it one page and keep all other sections intact.',
      parameters: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] },
    },
    {
      name: 'complete_inbox_task',
      description: 'Mark a task in your inbox as done, with a one-line outcome.',
      parameters: { type: 'object', properties: { match: { type: 'string', description: 'A distinctive part of the task text' }, outcome: { type: 'string' } }, required: ['match', 'outcome'] },
    },
    read,
  ];
}

// Brain tools shared by both engines. Returns a string result, or null if
// `name` isn't a brain tool.
function handleBrainTool(name, input, { brain, roles, roleId, record }) {
  const today = new Date().toISOString().slice(0, 10);
  switch (name) {
      case 'handoff': {
        const to = normalizeRole(roles, input.role);
        if (!to) return `No role called "${input.role}".`;
        const task = String(input.task || '').replace(/\s+/g, ' ').trim();
        brain.append(`inbox/${to}.md`, `- [ ] ${today} from ${roleId}: ${task}`);
        record({ type: 'handoff', from: roleId, to, task });
        return `Added to ${roles[to].title}'s inbox.`;
      }
      case 'save_my_notes': {
        const content = String(input.content || '');
        if (content.trim().length < 10) return 'Refused: notes would be (almost) empty. Send the full file content.';
        brain.write(`roles/${roleId}.md`, content.endsWith('\n') ? content : content + '\n');
        record({ type: 'memory', role: roleId, file: `roles/${roleId}.md`, summary: 'Updated notes' });
        return 'Notes saved.';
      }
      case 'log_decision': {
        const d = String(input.decision || '').replace(/\s+/g, ' ').trim();
        if (!d) return 'Empty decision; nothing logged.';
        brain.append('decisions.md', `- ${today} [${roleId}] ${d}`);
        record({ type: 'memory', role: roleId, file: 'decisions.md', summary: d });
        return 'Decision logged.';
      }
      case 'update_company_brief': {
        const content = String(input.content || '');
        if (content.trim().length < 50) return 'Refused: brief would be (almost) empty. Send the full file content.';
        brain.write('company.md', content.endsWith('\n') ? content : content + '\n');
        record({ type: 'memory', role: roleId, file: 'company.md', summary: 'Updated company brief' });
        return 'Company brief updated.';
      }
      case 'complete_inbox_task': {
        const file = `inbox/${roleId}.md`;
        const lines = brain.read(file).split('\n');
        const needle = String(input.match || '').toLowerCase();
        const i = lines.findIndex(l => /^\s*- \[ \]/.test(l) && needle && l.toLowerCase().includes(needle));
        if (i < 0) return 'No open task matched.';
        lines[i] = lines[i].replace('- [ ]', '- [x]') + ` → ${String(input.outcome || 'done').trim()}`;
        brain.write(file, lines.join('\n'));
        record({ type: 'memory', role: roleId, file, summary: 'Completed inbox task' });
        return 'Task marked done.';
      }
      case 'read_brain_file':
        return brain.read(input.path, '(file does not exist)') || '(empty file)';
      default:
        return null;
  }
}

// ------------------------------------------------------------------ crew
class Crew {
  constructor({ roles, brain, provider, maxSteps = 8, historyLimit = 30 }) {
    Object.assign(this, { roles, brain, provider, maxSteps, historyLimit });
    this.busy = new Set();
  }

  // Run one founder message through an agent. emit(event) streams progress.
  async chat(roleId, userText, emit = () => {}, signal, attachments = []) {
    if (!this.roles[roleId]) throw new Error(`Unknown role: ${roleId}`);
    if (this.busy.has(roleId)) throw new Error(`${this.roles[roleId].title} is still working on your last message`);
    this.busy.add(roleId);
    const events = [];
    const record = ev => { if (ev.type !== 'thinking') events.push(ev); emit(ev); };
    try {
      const convo = this.brain.loadConversation(roleId);
      const history = convo.messages.slice(-this.historyLimit).map(m => ({ role: m.role, text: m.text }));
      // Some APIs reject a history starting with an assistant turn.
      while (history.length && history[0].role !== 'user') history.shift();
      // Stopped messages leave two user turns in a row; merge them.
      for (let i = history.length - 1; i > 0; i--) {
        if (history[i].role === 'user' && history[i - 1].role === 'user') { history[i - 1].text += '\n\n' + history[i].text; history.splice(i, 1); }
      }
      const { inlineNote } = require('./attachments');
      history.push({ role: 'user', text: (userText || '(see attached)') + inlineNote(this.brain, attachments) });

      const text = await this.loop({ roleId, history, consult: null, record, depth: 0, signal });

      // Re-read before saving: this role may have been consulted meanwhile.
      this.appendToConversation(roleId, [
        { role: 'user', text: userText, ...(attachments.length ? { attachments } : {}) },
        { role: 'assistant', text, events },
      ]);
      emit({ type: 'done', text, events });
      return text;
    } finally {
      this.busy.delete(roleId);
    }
  }

  stop() { return false; } // the plain chat engine stops via the request's abort signal

  appendToConversation(roleId, messages) {
    const convo = this.brain.loadConversation(roleId);
    const ts = new Date().toISOString();
    for (const m of messages) convo.messages.push({ ...m, ts });
    this.brain.saveConversation(roleId, convo);
  }

  async loop({ roleId, history, consult, record, depth, signal }) {
    const tools = toolDefs({ consult });
    const state = this.provider.start(systemPrompt({ roles: this.roles, brain: this.brain, roleId, consult }), history);
    let lastText = '';
    for (let step = 0; step < this.maxSteps; step++) {
      if (signal?.aborted) throw new Error('Stopped.');
      const res = await this.provider.call(state, tools, { maxTokens: consult ? 1500 : 4096, signal });
      if (res.text) lastText = res.text;
      for (const q of res.searches || []) record({ type: 'search', role: roleId, query: q });
      if (!res.toolCalls.length) {
        if (res.truncated) lastText += '\n\n_(reply was cut off at the length limit)_';
        return lastText || '(no reply)';
      }
      // Show interim text (e.g. "Let me check with legal") as progress.
      if (res.text && depth === 0) record({ type: 'thinking', role: roleId, text: res.text });
      // Run tool calls in parallel (e.g. consulting legal and finance at once).
      const results = await Promise.all(res.toolCalls.map(async call => {
        let content;
        try {
          content = await this.runTool({ roleId, call, record, depth, signal });
        } catch (e) {
          if (signal?.aborted) throw e;
          content = `Error: ${e.message}`;
        }
        return { id: call.id, content: String(content) };
      }));
      this.provider.addToolResults(state, res, results);
    }
    return (lastText ? lastText + '\n\n' : '') + '_(stopped after too many steps)_';
  }

  async runTool({ roleId, call, record, depth, signal }) {
    const b = this.brain;
    const input = call.input || {};
    const today = new Date().toISOString().slice(0, 10);
    switch (call.name) {
      case 'ask_colleague': {
        const to = normalizeRole(this.roles, input.role);
        if (!to) return `No colleague called "${input.role}". Available: ${Object.keys(this.roles).join(', ')}`;
        if (to === roleId) return 'You cannot consult yourself; answer directly.';
        if (depth > 0) return 'Nested consults are not allowed.';
        const question = String(input.question || '').trim();
        const id = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        record({ type: 'consult_start', id, from: roleId, to, question });
        let answer;
        try {
          answer = await this.loop({
            roleId: to,
            history: [{ role: 'user', text: `Question from your colleague ${this.roles[roleId].title}:\n\n${question}` }],
            consult: { from: roleId }, depth: depth + 1, signal,
            record: ev => { if (ev.type === 'search') record(ev); }, // show colleague's web searches
          });
        } catch (e) {
          record({ type: 'consult_end', id, from: roleId, to, question, error: e.message });
          throw e;
        }
        record({ type: 'consult_end', id, from: roleId, to, question, answer });
        // Keep the exchange in the colleague's own chat too, so it remembers its advice.
        this.appendToConversation(to, [
          { role: 'user', text: `**${this.roles[roleId].title} asked:** ${question}`, via: roleId },
          { role: 'assistant', text: answer, via: roleId },
        ]);
        return `${this.roles[to].title} says:\n\n${answer}`;
      }
      default: {
        const out = handleBrainTool(call.name, input, { brain: b, roles: this.roles, roleId, record });
        return out ?? `Unknown tool ${call.name}`;
      }
    }
  }
}

module.exports = { loadRoles, normalizeRole, systemPrompt, brainContext, handleBrainTool, toolDefs, ROLE_META, APP_PROTOCOL, CONSULT_PROTOCOL, Crew };
