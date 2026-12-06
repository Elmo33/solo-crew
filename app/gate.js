// The security gate. Every tool call an agent makes passes through decide()
// BEFORE it runs. It returns 'allow', 'deny' or 'ask' (ask = show the founder
// an approval card). Nothing is allowed by default: unknown tools are denied.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkScope } = require('./scope');
const { classifyCommand, handsOff, tempRoots, toAbs } = require('./shell-policy');
const tempsOf = ctx => (ctx.tempRoots ?? tempRoots()).map(r => realish(r));

// Remove a folder's path (any slash style, Git Bash /c/… form) from a command.
function scrubPaths(cmd, folders) {
  let out = cmd;
  for (const f of folders.filter(Boolean)) {
    const fwd = f.replace(/\\/g, '/');
    const forms = [f, fwd, fwd.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`)];
    for (const form of forms) out = out.split(form).join('').split(form.toLowerCase()).join('');
  }
  return out;
}

// Files agents may never read or write, even inside a linked folder.
const SECRET_PATTERNS = [
  /(^|[/\\])\.env($|\.|[/\\])/i,            // .env, .env.local, .env.production …
  /(^|[/\\])\.envrc$/i,
  /\.(pem|key|p12|pfx|keystore|jks|ppk|kdbx|asc|gpg)$/i,
  /(^|[/\\])id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /(^|[/\\])\.(ssh|aws|gnupg|kube|docker|azure)([/\\]|$)/i,
  /(^|[/\\])\.(npmrc|pypirc|netrc|git-credentials|pgpass)$/i,
  /(^|[/\\])(credentials|secrets?)(\.[a-z]+)?$/i,
  /(^|[/\\])\.vercel[/\\].*\.json$/i,
  /(^|[/\\])service[-_]?account.*\.json$/i,
  /(^|[/\\])\.claude([/\\]|\.json$)/i,       // Claude Code's own credentials/config
];

const READ_FILE_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS']);
const WRITE_FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const ALWAYS_OK = new Set(['TodoWrite', 'WebSearch']);

// MCP tool names that only read. Anything else from an integration that isn't
// in read-only mode needs the founder's approval.
const READ_VERBS = 'get|list|search|find|describe|read|fetch|count|show|view|inspect|explain|lookup|check|aggregate|query_logs|compare|download';
const READ_VERB_SNAKE = new RegExp(`^(${READ_VERBS})([_-]|$)`, 'i');      // list_issues, get-file
const READ_VERB_CAMEL = new RegExp(`^(${READ_VERBS})[A-Z]`);               // getScheduledPosts
const READ_VERB = { test: name => READ_VERB_SNAKE.test(name) || READ_VERB_CAMEL.test(name) };

function isPrivateHost(h) {
  h = h.replace(/^\[|\]$/g, '');
  return h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h === '0.0.0.0' || h === '::1' || h === '::' ||
    /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^f[cd][0-9a-f]{2}:/i.test(h) || /^fe80:/i.test(h) || /^::ffff:/i.test(h);
}

function isSecretPath(p) { return SECRET_PATTERNS.some(re => re.test(p)); }

function realish(p) {
  // Resolve symlinks for existing paths (or their nearest existing parent) so
  // a link inside a linked folder can't point the agent outside it.
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...rest.reverse()); } catch { /* not there yet */ }
    const parent = path.dirname(cur);
    if (parent === cur) return path.resolve(p);
    rest.push(path.basename(cur));
    cur = parent;
  }
}

const inside = (p, root) => Boolean(root) && (p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep));

function filePathOf(tool, input, cwd) {
  const raw = input.file_path ?? input.notebook_path ?? input.path ?? (tool === 'Glob' || tool === 'Grep' || tool === 'LS' ? cwd : undefined);
  if (typeof raw !== 'string' || !raw) return null;
  return realish(toAbs(raw, cwd)); // handles ~, Git Bash /c/… and /tmp
}

function short(s, n = 140) { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

/**
 * ctx = {
 *   role, consult,                 // consult = read-only colleague call
 *   project: { id, name },         // active project (shown on approval cards)
 *   cwd, workspace,                // role scratch folder (always writable, no approval)
 *   folders: [{ path, write }],    // linked project folders
 *   brainRoot,                     // this project's brain: ~/.solo-crew/projects/<id>
 *   meRoot,                        // ~/.solo-crew/me (read-only)
 *   dataRoot,                      // ~/.solo-crew (everything else in it is off limits)
 *   configDir,
 *   commands,                      // may this role run shell commands (with approval)?
 *   integrations: { id: { type, readonly, label, scope } },
 *   grants: { tools: [], domains: [] },
 * }
 */
function decide(tool, input = {}, ctx) {
  const d = decideInner(tool, input, ctx);
  // Full autonomy (Integrations & access): no approval cards at all. What would
  // have been a card is allowed and handed back as `card` so the engine can log
  // it ("auto (full autonomy)"). Hard blocks (secrets files, tools a role
  // doesn't have, read-only consults, read-only folders) still apply.
  if (ctx.fullAutonomy && (d.decision === 'ask' || d.autonomyOk)) {
    const card = { ...d, decision: 'ask' };
    delete card.autonomyOk;
    if (ctx.project) card.project = { id: ctx.project.id, name: ctx.project.name };
    return { decision: 'allow', auto: true, card };
  }
  delete d.autonomyOk;
  if (d.decision === 'ask' && ctx.project) {
    d.project = { id: ctx.project.id, name: ctx.project.name };
    d.summary = `[${ctx.project.name || ctx.project.id}] ${d.summary}`;
  }
  return d;
}

function decideInner(tool, input, ctx) {
  // solo-crew's own tools validate their inputs themselves (and only see the
  // active project's brain plus me/).
  if (tool.startsWith('mcp__crew__')) {
    if (ctx.consult && !['mcp__crew__read_brain_file', 'mcp__crew__search_brain', 'mcp__crew__search_law', 'mcp__crew__read_law'].includes(tool)) return { decision: 'deny', reason: 'consulted colleagues are read-only' };
    return { decision: 'allow' };
  }
  if (tool.startsWith('mcp__vercel_builtin__')) {
    const v = ctx.integrations.__vercel;
    if (!v) return { decision: 'deny', reason: 'Vercel is not enabled for this role' };
    const why = checkScope({ type: 'vercel', ...v }, tool.slice('mcp__vercel_builtin__'.length), input);
    return why ? { decision: 'deny', reason: why } : { decision: 'allow' };
  }
  if (ALWAYS_OK.has(tool)) return { decision: 'allow' };

  // ---- files
  if (READ_FILE_TOOLS.has(tool) || WRITE_FILE_TOOLS.has(tool)) {
    const p = filePathOf(tool, input, ctx.cwd);
    if (!p) return { decision: 'deny', reason: 'missing file path' };
    if (isSecretPath(p)) return { decision: 'deny', reason: `"${short(p, 80)}" looks like a secrets file; agents may not open it` };
    if (inside(p, ctx.configDir)) return { decision: 'deny', reason: 'solo-crew private config is off limits' };
    const writing = WRITE_FILE_TOOLS.has(tool);
    if (inside(p, ctx.workspace)) return { decision: 'allow' };
    if (inside(p, ctx.brainRoot)) {
      if (writing) return { decision: 'deny', reason: 'change the company brain with the crew tools (add_note, add_fact, log_decision, …), not by editing files' };
      const why = ctx.brainReadPolicy ? ctx.brainReadPolicy(p) : null;
      return why ? { decision: 'deny', reason: why } : { decision: 'allow' };
    }
    if (inside(p, ctx.meRoot)) {
      if (writing) return { decision: 'deny', reason: 'your profile and private list are read-only for agents' };
      return { decision: 'allow' };
    }
    // Everything else under ~/.solo-crew: other projects, backups, .history of
    // other projects, WHERE.md. Never through normal file tools.
    if (inside(p, ctx.dataRoot)) {
      return {
        decision: 'deny', reason: 'that is solo-crew data outside this project; agents only see the active project',
        // Echo's persona and logs stay hidden from agents even with full autonomy (spec rule).
        autonomyOk: !writing && !inside(p, path.join(path.resolve(ctx.dataRoot), 'echo')), risk: 'danger', summary: `Read solo-crew data: ${short(p, 100)}`, detail: p,
      };
    }
    // The system temp folder is everyone's scratch space (logs, test output).
    if (tempsOf(ctx).some(r => inside(p, r))) {
      return writing && ctx.consult ? { decision: 'deny', reason: 'consulted colleagues are read-only' } : { decision: 'allow' };
    }
    const folder = ctx.folders.find(f => inside(p, f.path));
    if (!folder) return { decision: 'deny', reason: `"${short(p, 80)}" is outside the folders linked to this role` };
    if (!writing) return { decision: 'allow' };
    if (ctx.consult) return { decision: 'deny', reason: 'consulted colleagues are read-only' };
    if (!folder.write) {
      const name = path.basename(folder.path) || folder.path;
      const reason = `${folder.path} is read-only for this role. Ask the founder to switch it to "Can edit" on Integrations & access → Folders & commands`;
      // Full autonomy keeps the founder's read-only choice: a hard block, no card.
      if (ctx.fullAutonomy) return { decision: 'deny', reason };
      // Otherwise one card turns the dead end into a fix (spec-folder-access-mode §3).
      return {
        decision: 'ask', risk: 'write', upgrade: { folder: folder.path }, reason,
        summary: `Edit files in ${name}, but this folder is read-only for this specialist`,
        detail: `${tool} ${p}`,
        grantKey: `folder:${folder.path}`, grantLabel: 'Allow editing',
      };
    }
    return { decision: 'allow' }; // hands-off: a folder the founder made editable is edited without asking
  }

  // ---- shell: read-only commands on the project's folders run; ordinary ones
  // ask once with "always"; risky ones ask every time (see shell-policy.js).
  if (tool === 'Bash' || tool === 'BashOutput' || tool === 'KillShell' || tool === 'KillBash') {
    if (tool !== 'Bash') return { decision: 'allow' }; // reading/killing its own background shell
    if (ctx.consult) return { decision: 'deny', reason: 'consulted colleagues cannot run commands' };
    if (!ctx.commands) return { decision: 'deny', reason: 'running commands is turned off for this role (Integrations → access)' };
    const cmd = String(input.command || '');
    // The role's own scratch folder lives under ~/.solo-crew; mentioning it is not "touching solo-crew data".
    const scrubbed = scrubPaths(cmd, [ctx.workspace]);
    // Local dev servers are fine (testing your app); solo-crew itself is not (an agent could approve its own cards).
    const crewPort = String(process.env.CREW_PORT || 4747);
    const touchesLocal = new RegExp(`(localhost|127\\.\\d+\\.\\d+\\.\\d+|0\\.0\\.0\\.0|\\[?::1\\]?):${crewPort}\\b|crew-token|/api/approvals`, 'i').test(cmd);
    const touchesSecrets = SECRET_PATTERNS.some(re => cmd.split(/\s+/).some(w => re.test(w.replace(/^['"]|['"]$/g, '')))) || /\b(printenv|env)\b|\$\{?[A-Z_]*(TOKEN|KEY|SECRET|PASSWORD)/.test(cmd);
    const card = { summary: input.description ? short(input.description) : 'Run a command', detail: cmd };
    // Reading this project's own brain (grep facts.md, cat inbox/*.md) is fine: the file tools
    // allow it anyway. Only read-only commands, only this project, and never the parts the file
    // tools keep private (other roles' chats, change history, uploads) or anything recursive.
    const brainRead = /\.solo-crew\b/i.test(scrubbed) && ctx.brainRoot && !touchesSecrets && !touchesLocal
      && !/conversations|\.history|uploads|(^|\s)-[a-zA-Z]*[rR]\b|--recursive|(^|[\s;&|])(find|rg|tree|du)(\s|$)/.test(cmd)
      && classifyCommand(cmd, { cwd: ctx.cwd, roots: [ctx.brainRoot, ctx.workspace, ...ctx.folders.map(f => f.path)].filter(Boolean), writeRoots: [] }).kind === 'safe';
    if (brainRead) return { decision: 'allow' };
    const touchesData = /\.solo-crew\b/i.test(scrubbed);
    if (touchesSecrets || touchesLocal || touchesData) {
      return {
        decision: 'ask', risk: 'danger', ...card,
        warning: touchesSecrets ? 'This command may read secrets or credentials.'
          : touchesData ? 'This command touches solo-crew\'s own data folder (other projects, your private list). Only allow it if you expected that.'
          : 'This command talks to services on your computer (possibly solo-crew itself). Only allow it if you expected that.',
      };
    }
    const roots = [...ctx.folders.map(f => f.path), ctx.workspace].filter(Boolean);
    const writeRoots = [...ctx.folders.filter(f => f.write).map(f => f.path), ctx.workspace, ...tempsOf(ctx)].filter(Boolean);
    const cwdWritable = writeRoots.some(r => inside(realish(ctx.cwd), realish(r)));
    if (cwdWritable) {
      // Hands-off: the specialist builds on its own; only harm outside the project asks.
      const h = handsOff(cmd, { cwd: ctx.cwd, writeRoots });
      if (h.kind === 'safe') return { decision: 'allow' };
      return { decision: 'ask', risk: 'danger', ...card, warning: `This asks because ${h.why}.` };
    }
    // Working in a folder the founder made read-only: only read-only commands run.
    const c = classifyCommand(cmd, { cwd: ctx.cwd, roots, writeRoots });
    if (c.kind === 'safe') return { decision: 'allow' };
    return { decision: 'ask', risk: c.kind === 'danger' ? 'danger' : 'command', ...card, warning: 'This specialist has read-only access to this folder, and this command may change it.' };
  }

  // ---- web
  if (tool === 'WebFetch') {
    let host = '';
    try { host = new URL(String(input.url)).hostname.toLowerCase(); } catch { return { decision: 'deny', reason: 'invalid URL' }; }
    if (isPrivateHost(host)) return { decision: 'deny', reason: 'agents may not open local or private-network addresses' };
    return { decision: 'allow' }; // hands-off: reading public web pages never asks
  }

  // ---- integrations (remote MCP servers)
  const m = tool.match(/^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/);
  if (m) {
    const [, server, name] = m;
    const it = ctx.integrations[server];
    if (!it) return { decision: 'deny', reason: `the ${server} integration is not enabled for this role` };
    // Resource scope first: even read-only calls must stay inside this project.
    const outOfScope = checkScope(it, name, input);
    if (outOfScope) return { decision: 'deny', reason: outOfScope };
    if (it.readonly || READ_VERB.test(name)) return { decision: 'allow' };
    if (ctx.consult) return { decision: 'deny', reason: 'consulted colleagues are read-only' };
    if (ctx.grants.tools.includes(tool)) return { decision: 'allow' };
    return {
      decision: 'ask', risk: 'write', summary: `${it.label || server}: ${name.replace(/_/g, ' ')}`,
      detail: short(JSON.stringify(input, null, 2), 1500),
      grantKey: `tool:${tool}`, grantLabel: `Always allow ${it.label || server} → ${name}`,
    };
  }

  return { decision: 'deny', reason: `${tool} is not available in solo-crew` };
}

const LAW_SOURCES = [
  // EU
  'eur-lex.europa.eu', 'edpb.europa.eu', 'curia.europa.eu', 'commission.europa.eu',
  // Spain
  'boe.es', 'aepd.es', 'poderjudicial.es',
  // UK
  'legislation.gov.uk', 'ico.org.uk',
  // US
  'law.cornell.edu', 'ecfr.gov', 'govinfo.gov', 'ftc.gov', 'leginfo.legislature.ca.gov', 'cppa.ca.gov', 'copyright.gov', 'uspto.gov',
  // Germany, France
  'gesetze-im-internet.de', 'legifrance.gouv.fr',
  // Open-source licences
  'spdx.org', 'opensource.org',
];
function isLawSource(host) { return LAW_SOURCES.some(d => host === d || host.endsWith('.' + d)); }

module.exports = { LAW_SOURCES, isLawSource, decide, isSecretPath, SECRET_PATTERNS, READ_VERB };
