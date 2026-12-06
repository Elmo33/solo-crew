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
  'legal':           { title: 'Legal',           icon: '⚖️', group: 'Business', tagline: 'Terms, privacy, contracts, works from the law itself' },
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
  src = src.replace(/\r\n/g, '\n'); // Windows checkouts (core.autocrlf) use CRLF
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
    // Built-ins get their look from ROLE_META; custom specialists from their own frontmatter.
    const extra = ROLE_META[id] || {
      title: meta.title || id, icon: meta.icon || '🤖', group: meta.group || 'Other',
      ...(meta.tagline ? { tagline: meta.tagline } : {}),
    };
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

// The writers add "YYYY-MM-DD from <role>:" / "YYYY-MM-DD [role]" themselves.
// Models copy the format they see in inboxes and logs, so strip any prefix they
// typed (repeatedly): a date with a role marker, or a bare date equal to today.
function stripPrefix(text, today) {
  let t = String(text || '').replace(/\s+/g, ' ').trim();
  for (let prev = null; t !== prev;) {
    prev = t;
    t = t.replace(/^-\s*\[[ xX]\]\s*/, '')
      .replace(/^\d{4}-\d{2}-\d{2}\s*(?:from\s+[a-z][a-z-]*\s*:|\[[a-z][a-z-]*\])\s*/i, '').trim();
    if (t === prev && today && t.startsWith(`${today} `)) t = t.slice(today.length + 1).trim();
  }
  return t;
}

// Open inbox lines another role sent, matching `match` (case-insensitive).
const OPEN_FROM = (from) => new RegExp(`^\\s*- \\[ \\] \\d{4}-\\d{2}-\\d{2} from ${from}:`);
function closeHandoff({ brain, memory, from, to, match, reason }) {
  const file = `inbox/${to}.md`;
  const lines = brain.read(file).split('\n');
  const needle = String(match || '').toLowerCase().trim();
  if (!needle) return { closed: 0, error: 'Say which task to close (match).' };
  const hits = lines.map((l, i) => (OPEN_FROM(from).test(l) && l.toLowerCase().includes(needle) ? i : -1)).filter(i => i >= 0);
  if (!hits.length) return { closed: 0, error: `No open task from ${from} in ${to}'s inbox matched "${match}".` };
  if (hits.length > 1) return { closed: 0, error: `${hits.length} open tasks from ${from} matched "${match}". Use a more distinctive part of the text.` };
  const i = hits[0];
  lines[i] = lines[i].replace('- [ ]', '- [x]') + ` → withdrawn by ${from}${reason ? `: ${reason}` : ''}`;
  memory.write(file, lines.join('\n'), { by: from, summary: `withdrew task for ${to}: ${lines[i].slice(0, 120)}` });
  return { closed: 1 };
}

function normalizeRole(roles, name) {
  const key = String(name || '').toLowerCase().trim().replace(/[\s_]+/g, '-');
  if (roles[key]) return key;
  if (ALIASES[key] && roles[ALIASES[key]]) return ALIASES[key];
  return Object.keys(roles).find(r => r.startsWith(key) || roles[r].title.toLowerCase() === key) || null;
}

// --------------------------------------------------------------- prompts
// How every role treats shared memory (both engines use this).
const MEMORY_RULES = `- **Shared memory: the founder wants maximum disclosure across roles.** Whenever you learn a durable fact, decision or constraint (about the founder, the company, projects, people, deadlines, preferences), write it to the shared brain immediately with \`add_fact\`; don't wait to be asked. Decisions that change how others work also go to \`log_decision\`; company-wide facts (product, pricing, channels, goals) to \`update_company_brief\`; things only your specialty needs to \`add_note\`. These writes are automatic (no approval) and the founder can review and undo them. Save what the founder said or approved, not your own unaccepted ideas.
- **Before asking the founder anything, search the shared brain** with \`search_brain\`: facts, decisions, every role's notes, conversation summaries and shared files. Only ask if it's genuinely not there.
- **Private list:** never write anything covered by "Never share" in private.md (shown below) to the shared brain, not even paraphrased. Keep it in this chat only. Things under "OK to share" are fine. Never write secrets, passwords, API keys, ID numbers or users' personal data anywhere.
- Your notes file is roles/<you>.md: prefer \`add_note\` (adds a line); use \`save_my_notes\` only to reorganise the whole file.
- **Compliance:** when anything touches personal data, users' consent, a privacy policy or terms change, a new vendor, a contributor or ownership of code/brand/accounts, update the matching compliance/ file with \`update_compliance_doc\` (Legal owns them; anyone may record facts there). Never let a policy change happen without a new row in compliance/policies.md saying which users and data it applies to.
- **Numbers and people:** whenever you see or are told a number the company tracks (signups, users per hour, donations, costs, conversion…), record it with \`record_metric\`. Whenever a partner, journalist, sponsor, investor or contributor comes up, or a deal moves, update \`update_pipeline\` (stage, next step, follow-up date). Use \`notify_founder\` only for things that need attention soon.`;

const APP_PROTOCOL = `## How you work in solo-crew

You are one specialist in a virtual team serving ONE founder who runs the whole company alone. Act like a senior colleague who already knows the business. Never ask for something the company brain below already answers.

- Produce the actual thing (draft, plan, code, checklist), not advice about producing it.
- If a wrong guess would be expensive, ask up to 3 focused questions; otherwise state your assumption and proceed.
- **Colleagues:** when another specialist's view would materially improve your answer (e.g. legal risk in a marketing plan, cost of an architecture), use \`ask_colleague\`. Don't consult for trivia, and don't consult more than 2 colleagues per answer unless the founder asks. When the founder says "ask the lawyer" or similar, do it.
- **Right person for the job:** if a request is mainly another specialist's job, do the part that's yours and use \`route\`: \`transfer\` to offer handing it over, \`opinions\` when their view would improve your answer, \`discussion\` when several specialists genuinely disagree or a decision cuts across them. If the right specialist isn't on the team, still name them: the founder is offered to add them. Skip it for trivia, and never route back something the founder asked you to do yourself.
- **Handoffs:** if work belongs to another role and doesn't need doing right now, use \`handoff\` to put it in their inbox instead of doing it badly.
${MEMORY_RULES}
- **What you can't do here:** you can't see the founder's codebase, files or accounts. If you need them, ask the founder to paste the relevant part.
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

// Other roles' notes, condensed: template boilerplate removed, long notes cut
// (the full file is always readable with read_brain_file / search_brain).
function notesDigest(brain, roleId, roles, budget = 9000) {
  const parts = [];
  let used = 0;
  for (const id of Object.keys(roles)) {
    if (id === roleId) continue;
    const lines = brain.read(`roles/${id}.md`).split('\n')
      .filter(l => l.trim() && !/^\s*>/.test(l) && !/^\s*<!--.*-->\s*$/.test(l) && !/^#\s/.test(l));
    // drop headings with nothing under them
    const kept = lines.filter((l, i) => !/^##/.test(l) || (lines[i + 1] && !/^##/.test(lines[i + 1])));
    if (!kept.some(l => !/^##/.test(l))) continue;
    let text = kept.join('\n');
    const cap = 900;
    if (text.length > cap) text = text.slice(0, cap).replace(/\n[^\n]*$/, '') + `\n…(more in roles/${id}.md)`;
    if (used + text.length > budget) { parts.push(`### ${id}\n(see roles/${id}.md)`); continue; }
    used += text.length;
    parts.push(`### ${id}\n${text}`);
  }
  return parts.join('\n\n');
}

function factsForContext(brain, maxEntries = 120) {
  const t = brain.read('facts.md');
  if (!t) return '';
  const summary = (t.match(/## Earlier \(summary\)\n([\s\S]*?)\n## Log/) || [])[1] || '';
  const entries = t.split('\n').filter(l => /^- \d{4}-\d\d-\d\d \[/.test(l));
  const shown = entries.slice(-maxEntries);
  return [
    summary.trim() && !summary.includes('nothing archived yet') ? `Earlier (summarised):\n${summary.trim()}` : '',
    entries.length > shown.length ? `(${entries.length - shown.length} older entries above these are in facts.md; search_brain finds them)` : '',
    shown.join('\n'),
  ].filter(Boolean).join('\n\n');
}

function businessContext(brain) {
  const { Business } = require('./business');
  const { Memory } = require('./memory');
  try { return new Business(brain, new Memory(brain)).contextSection(); } catch { return ''; }
}

const COMPLIANCE_DOCS = ['data-map', 'processors', 'policies', 'consents', 'ip-register', 'incidents', 'due-diligence'];
function complianceStatus(brain) {
  const docs = COMPLIANCE_DOCS.map(d => {
    const t = brain.read(`compliance/${d}.md`);
    return { doc: d, exists: Boolean(t), todo: (t.match(/TODO/g) || []).length };
  });
  const dd = brain.read('compliance/due-diligence.md');
  return { docs, checked: (dd.match(/- \[x\]/gi) || []).length, total: (dd.match(/- \[[ x]\]/gi) || []).length };
}
function complianceContext(brain, roleId) {
  const st = complianceStatus(brain);
  if (!st.docs.some(d => d.exists)) return '';
  const open = st.docs.filter(d => d.exists && d.todo).map(d => d.doc);
  let out = `<compliance kit (compliance/*.md)>\nDue-diligence checklist: ${st.checked}/${st.total} done. Files still containing TODOs: ${open.join(', ') || 'none'}.`;
  if (['legal', 'chief-of-staff', 'security'].includes(roleId)) {
    for (const d of ['policies', 'data-map', 'processors']) {
      const t = brain.read(`compliance/${d}.md`).split('\n').filter(l => !/^\s*>/.test(l)).join('\n').trim();
      if (t) out += `\n\n--- compliance/${d}.md ---\n${t.slice(0, 3000)}`;
    }
  }
  if (roleId === 'legal') {
    const lib = brain.read('legal/library.md').split('\n').filter(l => !/^\s*>/.test(l)).join('\n').trim();
    if (lib) out += `\n\n--- legal/library.md (your sources) ---\n${lib.slice(0, 4000)}`;
  }
  return `${out}\n</compliance kit>`;
}

const _packs = new WeakMap();
function lawPackFor(brain) {
  if (!_packs.has(brain)) { const { LawPack } = require('./lawpack'); _packs.set(brain, new LawPack({ brain })); }
  return _packs.get(brain);
}

function brainContext(brain, roleId, roles) {
  const { sharedFiles } = require('./attachments');
  const notes = brain.read(`roles/${roleId}.md`).trim();
  const inbox = brain.read(`inbox/${roleId}.md`).trim();
  const decisions = brain.tail('decisions.md', 40).trim();
  const privateRules = brain.read('private.md').split('\n').filter(l => !/^\s*>/.test(l)).join('\n').trim();
  const others = sharedFiles(brain, Object.keys(roles)).filter(f => f.role !== roleId).slice(0, 15);
  // founder.md lives in the shared me/ folder: the same founder in every project.
  const founder = brain.meRoot ? brain.read('founder.md').split('\n').filter(l => !/^\s*>/.test(l)).join('\n').trim() : '';
  return `# Company brain (live, shared by the whole team)

<company.md>
${brain.read('company.md').trim() || '(empty: suggest the founder fills it in with the Chief of Staff)'}
</company.md>
${founder ? `\n<founder.md (the founder, same in every project)>\n${founder}\n</founder.md>\n` : ''}
<private.md (what must NOT be written to shared memory)>
${privateRules || '(no private topics listed)'}
</private.md>

<decisions.md (latest)>
${decisions || '(none yet)'}
</decisions.md>

<facts.md (shared facts from every role, newest last)>
${factsForContext(brain) || '(none yet)'}
</facts.md>

<roles/${roleId}.md (your notes)>
${notes || '(empty)'}
</roles/${roleId}.md>

<inbox/${roleId}.md (tasks handed to you)>
${inbox || '(empty)'}
</inbox/${roleId}.md>

<other roles' notes (digest)>
${notesDigest(brain, roleId, roles) || '(nothing yet)'}
</other roles' notes>
${businessContext(brain)}
${complianceContext(brain, roleId)}
${others.length ? `\n<files shared by other roles (newest first; open with Read, path under the brain folder ${brain.root})>\n${others.map(f => `- ${f.modified.slice(0, 10)} [${f.role}] ${f.name}${f.context ? `: "${f.context}"` : ''} (${f.path})`).join('\n')}\n</files shared by other roles>` : ''}${roleId === 'chief-of-staff' ? teamInboxes(brain, roles) : ''}`;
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
  const search = {
    name: 'search_brain',
    description: 'Search everything the team knows: facts, decisions, company brief, every role\'s notes, conversation summaries and shared files.',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  };
  const searchLaw = {
    name: 'search_law',
    description: 'Search the official text of the laws in the law pack (EU, Spain, UK, US) and get the matching articles with links. Spanish laws are in Spanish.',
    parameters: { type: 'object', properties: { query: { type: 'string' }, jurisdiction: { type: 'string', enum: ['eu', 'es', 'uk', 'us'] } }, required: ['query'] },
  };
  const readLaw = {
    name: 'read_law',
    description: 'Read one article or section of a law in the law pack, e.g. law "gdpr", article "6".',
    parameters: { type: 'object', properties: { law: { type: 'string' }, article: { type: 'string' } }, required: ['law', 'article'] },
  };
  if (consult) return [read, search, searchLaw, readLaw];
 return [searchLaw, readLaw, {
      name: 'route',
      description: 'Decide who should handle the founder\'s request. transfer: one specialist should do it (from the Chief of Staff this moves the conversation; from anyone else it offers a handover). opinions: offer to get one or more specialists\' views. discussion: offer a discussion between several specialists. Specialists not on the team are offered to the founder to add.',
      parameters: { type: 'object', properties: { action: { type: 'string', enum: ['transfer', 'opinions', 'discussion'] }, roles: { type: 'array', items: { type: 'string' } }, brief: { type: 'string', description: 'What the specialist needs to know: the request, relevant context, what done looks like' }, reason: { type: 'string', description: 'One line: why them' } }, required: ['action', 'roles', 'brief'] },
    }, 
    {
      name: 'ask_colleague',
      description: 'Ask another specialist on the team for their expert opinion and get their answer back. Include the relevant context in the question; they can see the company brain but not this conversation.',
      parameters: { type: 'object', properties: { role: ROLE_PARAM, question: { type: 'string' } }, required: ['role', 'question'] },
    },
    {
      name: 'handoff',
      description: "Add a task to another role's inbox for later.",
      parameters: { type: 'object', properties: { role: ROLE_PARAM, task: { type: 'string', description: 'What is needed and why, one or two lines. No date or role prefix: it is added for you.' }, supersedes: { type: 'string', description: 'Optional: a distinctive part of an older task YOU sent this role that this one replaces; the old one is closed.' } }, required: ['role', 'task'] },
    },
    {
      name: 'close_handoff',
      description: "Close a task you handed to another role that is no longer needed (outdated, replaced, or done some other way). Only works on tasks you sent.",
      parameters: { type: 'object', properties: { role: ROLE_PARAM, match: { type: 'string', description: 'A distinctive part of the task text' }, reason: { type: 'string' } }, required: ['role', 'match'] },
    },
    {
      name: 'add_fact',
      description: 'Add a durable fact, decision or open question to the shared facts log (every role sees it). Use it immediately when you learn something durable. One item per call; write it so it makes sense on its own.',
      parameters: { type: 'object', properties: { kind: { type: 'string', enum: ['fact', 'decision', 'question'] }, text: { type: 'string' } }, required: ['kind', 'text'] },
    },
    {
      name: 'add_note',
      description: 'Add a line to your own notes file (roles/<you>.md), under a section (default "Notes"). Use for things mainly your specialty needs.',
      parameters: { type: 'object', properties: { text: { type: 'string' }, section: { type: 'string' } }, required: ['text'] },
    },
    {
      name: 'search_brain',
      description: 'Search everything the team knows: facts, decisions, company brief, every role\'s notes and inbox, conversation summaries and shared files. Use before asking the founder.',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    },
    {
      name: 'record_metric',
      description: 'Record a number the company tracks (signups, users per hour, donations, hosting cost, matches…). Keeps history for trends on the dashboard. Use a stable, human name.',
      parameters: { type: 'object', properties: { name: { type: 'string' }, value: { type: 'number' }, unit: { type: 'string' }, note: { type: 'string' } }, required: ['name', 'value'] },
    },
    {
      name: 'update_pipeline',
      description: 'Create or update a contact/deal (partner, press, sponsor, investor, customer, contributor, vendor): stage, next step, follow-up date (YYYY-MM-DD), notes. Matched by name.',
      parameters: { type: 'object', properties: { name: { type: 'string' }, org: { type: 'string' }, kind: { type: 'string', enum: ['partner', 'press', 'sponsor', 'investor', 'customer', 'contributor', 'vendor', 'other'] }, stage: { type: 'string', enum: ['lead', 'contacted', 'talking', 'negotiating', 'won', 'lost', 'paused'] }, next_step: { type: 'string' }, follow_up: { type: 'string' }, notes: { type: 'string' } }, required: ['name'] },
    },
    {
      name: 'update_compliance_doc',
      description: 'Replace one file of the trust & compliance kit (data-map, processors, policies, consents, ip-register, incidents, due-diligence) with its full updated content. Keep the table format; record what changed in summary.',
      parameters: { type: 'object', properties: { doc: { type: 'string', enum: ['data-map', 'processors', 'policies', 'consents', 'ip-register', 'incidents', 'due-diligence'] }, content: { type: 'string' }, summary: { type: 'string' } }, required: ['doc', 'content'] },
    },
    {
      name: 'notify_founder',
      description: 'Send the founder a notification (shown on the Today page and as a desktop notification). Only for things that need attention soon: something broke, a deadline, an opportunity. Not for routine updates.',
      parameters: { type: 'object', properties: { title: { type: 'string' }, message: { type: 'string' }, urgent: { type: 'boolean' } }, required: ['title'] },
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
// Lines in `next` that weren't in `prev` (privacy is checked on what's new).
function addedLines(prev, next) {
  const before = new Set(String(prev || '').split('\n').map(l => l.trim()));
  return String(next).split('\n').filter(l => l.trim() && !before.has(l.trim())).join('\n');
}

// Brain tools shared by both engines. Returns a string result, or null if
// `name` isn't a brain tool. Every write goes through memory (privacy check,
// changelog, undo).
function handleBrainTool(name, input, { brain, memory, roles, roleId, record, notify, team }) {
  const today = new Date().toISOString().slice(0, 10);
  const { brainReadPolicy, sharedFiles } = require('./attachments');
  const blocked = text => memory.check(text);
  const refuse = why => `Not saved: ${why} (per private.md / secrets rules). Keep it in this chat only.`;
  switch (name) {
    case 'route': {
      const action = ['transfer', 'opinions', 'discussion'].includes(input.action) ? input.action : 'opinions';
      const wanted = (Array.isArray(input.roles) ? input.roles : [input.roles]).map(String).filter(Boolean).slice(0, 5);
      if (!wanted.length) return 'Name at least one specialist in roles.';
      const all = team ? team.all() : roles;
      const on = [], missing = [], unknown = [];
      for (const w of wanted) {
        const id = normalizeRole(roles, w);
        if (id) { if (id !== roleId && !on.includes(id)) on.push(id); continue; }
        const off = normalizeRole(all, w);
        if (off) { if (!missing.some(m => m.id === off)) missing.push({ id: off, title: all[off].title, icon: all[off].icon }); }
        else unknown.push(w);
      }
      if (unknown.length && !on.length && !missing.length) return `No specialist called ${unknown.map(u => `"${u}"`).join(', ')}. Specialists that exist: ${Object.keys(all).join(', ')}. The founder can also create a custom one on the Team page; suggest it if none fits.`;
      if (!on.length && !missing.length) return 'That is you. Answer it yourself.';
      if (action === 'transfer' && on.length + missing.length > 1) return 'A transfer goes to one specialist. For several, use opinions or discussion.';
      const brief = String(input.brief || '').trim().slice(0, 2000);
      const reason = String(input.reason || '').replace(/\s+/g, ' ').trim().slice(0, 200);
      const why = blocked(brief); if (why) return refuse(why);
      const auto = action === 'transfer' && roleId === 'chief-of-staff' && !missing.length;
      record({ type: 'route', action, from: roleId, roles: [...on, ...missing.map(m => m.id)], missing, brief, reason, auto });
      if (missing.length) return `${missing.map(m => m.title).join(' and ')} ${missing.length > 1 ? 'are' : 'is'} not on the founder's team yet. They now see a button to add ${missing.length > 1 ? 'them' : 'it'} and continue. Say so in one short line; meanwhile help with what you can, but don't pretend to be that specialist.`;
      if (auto) return `Transferring: the founder's screen is switching to ${roles[on[0]].title}'s chat with their request and your brief. Reply with one short line (who is taking it and why). Don't answer the request yourself.`;
      if (action === 'transfer') return `Offered: the founder sees buttons to hand this over to ${roles[on[0]].title} or to get their opinion here. Do the parts that are yours; don't do their specialty for them.`;
      if (action === 'opinions') return `Offered: the founder sees a button to get ${on.map(id => roles[id].title).join(' and ')}'s opinion. If their input is essential right now, use ask_colleague instead of waiting.`;
      return `Offered: the founder sees a button to open a discussion between ${on.map(id => roles[id].title).join(', ')}. Keep your reply short.`;
    }
    case 'handoff': {
      const to = normalizeRole(roles, input.role);
      if (!to) return `No role called "${input.role}".`;
      const task = stripPrefix(input.task, today);
      if (!task) return 'Empty task; nothing handed off.';
      const why = blocked(task); if (why) return refuse(why);
      let replaced = '';
      if (input.supersedes && String(input.supersedes).trim()) {
        const r = closeHandoff({ brain, memory, from: roleId, to, match: input.supersedes, reason: 'replaced by a newer task' });
        replaced = r.closed ? ' The older task it replaces was closed.' : ` (Older task not closed: ${r.error})`;
      }
      memory.appendLine(`inbox/${to}.md`, `- [ ] ${today} from ${roleId}: ${task}`, { by: roleId, summary: `task for ${to}: ${task}` });
      record({ type: 'handoff', from: roleId, to, task });
      return `Added to ${roles[to].title}'s inbox.${replaced}`;
    }
    case 'close_handoff': {
      const to = normalizeRole(roles, input.role);
      if (!to) return `No role called "${input.role}".`;
      const reason = String(input.reason || '').replace(/\s+/g, ' ').trim().slice(0, 200);
      const why = blocked(reason); if (why) return refuse(why);
      const r = closeHandoff({ brain, memory, from: roleId, to, match: input.match, reason });
      if (!r.closed) return r.error;
      record({ type: 'memory', role: roleId, file: `inbox/${to}.md`, summary: `Closed a task for ${roles[to].title}` });
      return `Closed in ${roles[to].title}'s inbox.`;
    }
    case 'add_fact': {
      const { added, skipped } = memory.addFacts([{ kind: input.kind, text: input.text }], { role: roleId, via: 'agent' });
      if (skipped.private.length) return refuse(skipped.private[0]);
      if (!added.length) return skipped.duplicate ? 'Already in the shared facts; nothing to add.' : 'Nothing saved (too short).';
      record({ type: 'memory', role: roleId, file: 'facts.md', summary: added[0].text });
      return 'Saved to the shared facts.';
    }
    case 'add_note': {
      const text = stripPrefix(input.text, today);
      if (text.length < 3) return 'Empty note; nothing saved.';
      const why = blocked(text); if (why) return refuse(why);
      const section = String(input.section || 'Notes').replace(/[#\n]/g, '').trim() || 'Notes';
      const rel = `roles/${roleId}.md`;
      const lines = brain.read(rel).split('\n');
      const line = `- ${today} ${text}`;
      const h = lines.findIndex(l => l.trim().toLowerCase() === `## ${section.toLowerCase()}`);
      if (h < 0) { if (lines.length && lines[lines.length - 1].trim()) lines.push(''); lines.push(`## ${section}`, line); }
      else {
        let end = h + 1;
        while (end < lines.length && !/^##\s/.test(lines[end])) end++;
        while (end > h + 1 && !lines[end - 1].trim()) end--;
        lines.splice(end, 0, line);
      }
      memory.write(rel, lines.join('\n').replace(/\n*$/, '\n'), { by: roleId, summary: `note (${section}): ${text}` });
      record({ type: 'memory', role: roleId, file: rel, summary: text });
      return 'Note added.';
    }
    case 'search_law': return lawPackFor(brain).searchTool(input);
    case 'read_law': return lawPackFor(brain).readTool(input);
    case 'search_brain': {
      const hits = memory.search(String(input.query || ''), { role: roleId, sharedFiles: sharedFiles(brain, Object.keys(roles)) });
      if (!hits.length) return 'No matches in the shared brain. If you need this, ask the founder (and save the answer with add_fact).';
      return hits.map(h => `[${h.source}:${h.line}]\n${h.text}`).join('\n\n');
    }
    case 'save_my_notes': {
      const content = String(input.content || '');
      if (content.trim().length < 10) return 'Refused: notes would be (almost) empty. Send the full file content.';
      const rel = `roles/${roleId}.md`;
      const why = blocked(addedLines(brain.read(rel), content)); if (why) return refuse(why);
      memory.write(rel, content.endsWith('\n') ? content : content + '\n', { by: roleId, summary: 'rewrote notes' });
      record({ type: 'memory', role: roleId, file: rel, summary: 'Updated notes' });
      return 'Notes saved.';
    }
    case 'log_decision': {
      const d = stripPrefix(input.decision, today);
      if (!d) return 'Empty decision; nothing logged.';
      const why = blocked(d); if (why) return refuse(why);
      memory.appendLine('decisions.md', `- ${today} [${roleId}] ${d}`, { by: roleId, summary: `decision: ${d}` });
      record({ type: 'memory', role: roleId, file: 'decisions.md', summary: d });
      return 'Decision logged.';
    }
    case 'update_company_brief': {
      const content = String(input.content || '');
      if (content.trim().length < 50) return 'Refused: brief would be (almost) empty. Send the full file content.';
      const why = blocked(addedLines(brain.read('company.md'), content)); if (why) return refuse(why);
      memory.write('company.md', content.endsWith('\n') ? content : content + '\n', { by: roleId, summary: 'updated company brief' });
      record({ type: 'memory', role: roleId, file: 'company.md', summary: 'Updated company brief' });
      return 'Company brief updated.';
    }
    case 'complete_inbox_task': {
      const file = `inbox/${roleId}.md`;
      const lines = brain.read(file).split('\n');
      const needle = String(input.match || '').toLowerCase();
      const i = lines.findIndex(l => /^\s*- \[ \]/.test(l) && needle && l.toLowerCase().includes(needle));
      if (i < 0) return 'No open task matched.';
      const outcome = String(input.outcome || 'done').trim();
      const why = blocked(outcome); if (why) return refuse(why);
      lines[i] = lines[i].replace('- [ ]', '- [x]') + ` → ${outcome}`;
      memory.write(file, lines.join('\n'), { by: roleId, summary: `completed task: ${lines[i].slice(0, 120)}` });
      record({ type: 'memory', role: roleId, file, summary: 'Completed inbox task' });
      return 'Task marked done.';
    }
    case 'record_metric': {
      const { Business, fmt } = require('./business');
      try {
        const m = new Business(brain, memory).recordMetric({ name: input.name, value: input.value, unit: input.unit, note: input.note, by: roleId });
        record({ type: 'memory', role: roleId, file: 'metrics.json', summary: `${m.name} = ${fmt(m.latest, m.unit)}` });
        return `Recorded ${m.name} = ${fmt(m.latest, m.unit)}${m.change !== null ? ` (${m.change >= 0 ? '+' : ''}${fmt(m.change, m.unit)} ${m.changeLabel})` : ''}.`;
      } catch (e) { return `Not recorded: ${e.message}`; }
    }
    case 'update_pipeline': {
      const { Business } = require('./business');
      try {
        const item = new Business(brain, memory).upsert({
          name: input.name, org: input.org, kind: input.kind, stage: input.stage, next: input.next_step,
          followUp: input.follow_up, notes: input.notes, contact: input.contact, link: input.link,
        }, roleId);
        record({ type: 'memory', role: roleId, file: 'pipeline.json', summary: `${item.name}: ${item.stage}${item.next ? `, next: ${item.next}` : ''}` });
        return `Pipeline updated: ${item.name} (${item.kind}, ${item.stage})${item.followUp ? `, follow up ${item.followUp}` : ''}.`;
      } catch (e) { return `Not saved: ${e.message}`; }
    }
    case 'update_compliance_doc': {
      const doc = String(input.doc || '').replace(/\.md$/, '');
      if (!COMPLIANCE_DOCS.includes(doc) && doc !== 'README') return `Unknown compliance file. Use one of: ${COMPLIANCE_DOCS.join(', ')}.`;
      const rel = `compliance/${doc}.md`;
      const content = String(input.content || '');
      if (content.trim().length < 30) return 'Refused: send the full file content.';
      const why = blocked(addedLines(brain.read(rel), content)); if (why) return refuse(why);
      memory.write(rel, content.endsWith('\n') ? content : content + '\n', { by: roleId, summary: `compliance: updated ${doc}${input.summary ? `: ${String(input.summary).slice(0, 100)}` : ''}` });
      record({ type: 'memory', role: roleId, file: rel, summary: input.summary || `updated ${doc}` });
      return `Updated ${rel}.`;
    }
    case 'notify_founder': {
      const title = String(input.title || '').slice(0, 80).trim();
      const message = String(input.message || '').slice(0, 600).trim();
      if (!title) return 'A title is required.';
      const why = blocked(`${title} ${message}`); if (why) return refuse(why);
      if (!notify) return 'Notifications are not available here; mention it in your reply instead.';
      notify({ role: roleId, title, message, urgent: Boolean(input.urgent) });
      record({ type: 'memory', role: roleId, file: 'alerts', summary: `notified founder: ${title}` });
      return 'The founder has been notified.';
    }
    case 'read_brain_file': {
      let full;
      try { full = brain.resolve(String(input.path || '')); } catch (e) { return `Error: ${e.message}`; }
      const why = brainReadPolicy(brain, roleId, full);
      if (why) return `Not readable: ${why}.`;
      return brain.read(input.path, '(file does not exist)') || '(empty file)';
    }
    default:
      return null;
  }
}

// ------------------------------------------------------------------ crew
class Crew {
  constructor({ roles, brain, provider, memory, maxSteps = 8, historyLimit = 30 }) {
    const { Memory } = require('./memory');
    Object.assign(this, { roles, brain, provider, maxSteps, historyLimit, memory: memory || new Memory(brain) });
    this.busy = new Set();
  }

  // Run one founder message through an agent. emit(event) streams progress.
  async chat(roleId, userText, emit = () => {}, signal, attachments = [], threadId = 'main', opts = {}) { // eslint-disable-line no-unused-vars
    if (!this.roles[roleId]) throw new Error(`Unknown role: ${roleId}`);
    const key = `${roleId}/${threadId}`;
    if (this.busy.has(key)) throw new Error(`${this.roles[roleId].title} is still working on your last message in this chat`);
    this.busy.add(key);
    const events = [];
    const record = ev => { if (ev.type === 'route') ev = { ...ev, request: String(userText || '').slice(0, 4000) }; if (ev.type !== 'thinking') events.push(ev); emit(ev); };
    const userMsg = { text: userText, ...(attachments.length ? { attachments } : {}) };
    let userMsgId = null;
    try {
      const convo = this.brain.loadConversation(roleId, threadId);
      // Saved now so the chat is never empty (and hidden) while it works.
      userMsgId = this.brain.startTurn(roleId, threadId, userMsg);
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

      // finishTurn re-reads before saving: this role may have been consulted meanwhile.
      this.brain.finishTurn(roleId, threadId, userMsgId, { fallbackUser: userMsg, add: [{ role: 'assistant', text, events }] });
      emit({ type: 'done', text, events });
      return text;
    } catch (e) {
      const userPatch = signal?.aborted ? { stopped: true } : { stopped: true, error: String(e.message || e).slice(0, 300) };
      try { this.brain.finishTurn(roleId, threadId, userMsgId, { userPatch, fallbackUser: userMsg }); } catch { /* the chat may have been archived */ }
      throw e;
    } finally {
      this.busy.delete(key);
    }
  }

  stop() { return false; } // the plain chat engine stops via the request's abort signal

  appendToConversation(roleId, messages, threadId = 'main') {
    const convo = this.brain.loadConversation(roleId, threadId);
    const ts = new Date().toISOString();
    for (const m of messages) convo.messages.push({ ...m, ts });
    convo.updated = ts;
    if (threadId === 'consults' && !convo.title) convo.title = 'Questions from colleagues';
    this.brain.saveConversation(roleId, convo, threadId);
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
        ], 'consults');
        return `${this.roles[to].title} says:\n\n${answer}`;
      }
      default: {
        const out = handleBrainTool(call.name, input, { brain: b, memory: this.memory, roles: this.roles, roleId, record, notify: this.notify, team: this.team });
        return out ?? `Unknown tool ${call.name}`;
      }
    }
  }
}

module.exports = { stripPrefix, lawPackFor, complianceStatus, COMPLIANCE_DOCS, loadRoles, normalizeRole, systemPrompt, brainContext, handleBrainTool, toolDefs, ROLE_META, APP_PROTOCOL, CONSULT_PROTOCOL, MEMORY_RULES, Crew };
