#!/usr/bin/env node
// solo-crew: a tiny local web app. Zero dependencies (Node 18+).
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');

// ---- .env loader (KEY=value lines; existing env vars win)
function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 0) continue;
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if (/^(['"]).*\1$/.test(val)) val = val.slice(1, -1);
    if (!(key in process.env)) process.env[key] = val;
  }
}
if (process.argv.includes('--demo')) {
  // Offline demo: canned replies, throwaway brain inside the repo.
  process.env.CREW_PROVIDER = 'mock';
  process.env.CREW_HOME = process.env.CREW_HOME || path.join(ROOT, '.demo-brain');
} else {
  loadEnv(path.join(ROOT, '.env'));
}

const crypto = require('crypto');
const { Brain } = require('./brain');
const { Crew } = require('./agents');
const { createProvider } = require('./providers');
const { Config, INTEGRATION_TYPES, newToken, validateFolder } = require('./config');
const { Projects, migrate, needsMigration, norm } = require('./projects');
let { pickFolder, revealFolder } = require('./folder-picker');
const { Approvals } = require('./approvals');
const { DecisionLog, ECHO_NAME } = require('./decision-log');
const { testVercel } = require('./vercel-tools');
const attachments = require('./attachments');
const { Memory } = require('./memory');
const { Capture, sdkModel, providerModel } = require('./capture');
const { Usage } = require('./usage');
const { Business, STAGES, KINDS } = require('./business');
const { Automations, TEMPLATES } = require('./automations');

const HOME = path.resolve((process.env.CREW_HOME || path.join(os.homedir(), '.solo-crew')).replace(/^~(?=$|[/\\])/, os.homedir()));
const PORT = Number(process.env.CREW_PORT || 4747);
const HOST = process.env.CREW_HOST || '127.0.0.1';

const TEMPLATES_DIR = path.join(ROOT, 'templates', 'company');
const { Team } = require('./team');

// HOME (~/.solo-crew) holds me/ (shared by every project) and projects/<id>/.
// Secrets stay in the config dir. See projects.js and WHERE.md.
const config = new Config(undefined, { dataRoot: HOME });

// First launch of the projects version: move the single brain into
// projects/<id>/ (backup first; a failure leaves the old layout untouched).
let migration = null;
if (needsMigration(HOME)) {
  try {
    migration = migrate(HOME, { config, log: msg => console.log(`  ${msg}`) });
  } catch (e) {
    console.error(`\n  ⚠ Could not move your data to the new project layout. Nothing was changed.\n    ${e.message}\n`);
    process.exit(1);
  }
}
const projects = new Projects(HOME);
// First run: a placeholder project, so the app works before any folder is
// opened. The UI shows the welcome screen while it is active, and the first
// opened folder replaces it if it was never used.
if (!projects.list().length) {
  const demo = process.argv.includes('--demo');
  projects.create({ name: demo ? 'Demo' : 'My company', placeholder: !demo });
}
// Automations used to be one list for the whole install: they belong to the migrated project.
if (migration?.id) {
  for (const [from, to] of [['automations.json', `automations-${migration.id}.json`], ['automation-runs.jsonl', `automation-runs-${migration.id}.jsonl`]]) {
    const a = path.join(config.dir, from), b = path.join(config.dir, to);
    if (fs.existsSync(a) && !fs.existsSync(b)) fs.renameSync(a, b);
  }
}

// `solo-crew <path>` opens the project whose linked folder contains that path.
const launchArg = process.argv.slice(2).find(a => !a.startsWith('--'));
const launchPath = launchArg ? path.resolve(launchArg) : null;
const launchMatch = launchPath ? projects.forPath(launchPath) : null;
const usable = p => (p && !p.archived ? p : null);

const approvals = new Approvals({ onEvent: ev => broadcast(ev), log: () => decisionLog });
const usage = new Usage(config); // budget and models are for the whole install
const roles = {}; // the live team, filled by team.apply() in openProject()

// Everything below belongs to the active project and is rebuilt on a switch.
let project, pconfig, brain, lawPack, seeded, memory, memoryCreated, team, business, crew, capture, automations;
let decisionLog; // Echo Phase 0: approval-card outcomes of the active project (decision-log.js)
let echo; // Echo Phase 1: the founder's reviewer for the active project (app/echo); agent engine only
const { Echo } = require('./echo');
const { echoRoutes } = require('./echo/routes');
let automationsOn = false;

// Team choice per project; falls back to the install-wide choice of older versions.
function teamStore(id) {
  return {
    data: {
      get team() { return config.project(id).team ?? config.data.team; },
      set team(v) { config.project(id).team = v; },
    },
    save: () => config.save(),
  };
}

// ---- live events for every open window (approvals, alerts, automation runs)
const listeners = new Set();
function broadcast(ev) {
  const line = `data: ${JSON.stringify(ev)}\n\n`;
  for (const res of listeners) { if (!res.writableEnded) res.write(line); }
}

// ---- alerts: what specialists want you to see
const alertsFile = path.join(config.dir, 'alerts.json');
function loadAlerts() { try { return JSON.parse(fs.readFileSync(alertsFile, 'utf8')); } catch { return []; } }
function saveAlerts(list) { fs.mkdirSync(config.dir, { recursive: true }); fs.writeFileSync(alertsFile, JSON.stringify(list.slice(-200), null, 2), { mode: 0o600 }); }
// Alerts live in one file for all projects; `project` says whose specialist
// raised it. Alerts without one (law library updates, alerts from before
// projects were scoped) show in every project.
const inProject = a => !a.project || a.project === project.id;
function notify({ role, title, message = '', urgent = false, project: pid = null }) {
  const list = loadAlerts();
  const a = { id: crypto.randomBytes(4).toString('hex'), at: new Date().toISOString(), role, title, message, urgent, read: false, ...(pid ? { project: pid } : {}) };
  list.push(a);
  saveAlerts(list);
  broadcast({ type: 'alert', ...a });
  return a;
}


// Engine: 'agent' (Claude Agent SDK: files, commands, integrations) is the
// default for Claude. 'api' is the plain chat engine for other providers.
const providerKind = (process.env.CREW_PROVIDER || (process.env.OPENAI_API_KEY && !process.env.ANTHROPIC_API_KEY ? 'openai' : 'anthropic')).toLowerCase();
const ENGINE = (process.env.CREW_ENGINE || (providerKind === 'anthropic' ? 'agent' : 'api')).toLowerCase();
const provider = ENGINE === 'agent'
  ? {
    name: 'claude-agent', model: process.env.CREW_MODEL || 'Claude Code default', configured: true,
    auth: process.env.ANTHROPIC_API_KEY ? 'API key' : 'your Claude login (run `claude` → /login once)',
  }
  : createProvider({ ...process.env, CREW_PROVIDER: providerKind });
const captureModel = ENGINE === 'agent' ? sdkModel(undefined, cost => usage.record({ role: 'memory', kind: 'capture', cost })) : providerModel(provider);
// Echo's reviewer: one call, no tools. Tests can swap it (setEchoModel).
let echoModel = ENGINE === 'agent' && provider.name !== 'mock' ? sdkModel(process.env.CREW_ECHO_MODEL || 'sonnet', cost => usage.record({ role: 'echo', kind: 'echo', cost })) : null;
const roleIds = () => Object.keys(roles);
// Who pays for AI calls. The Claude engine bills an API key when one is set
// (it reaches the agents via ENV_KEEP), else the founder's Claude plan login,
// where costs are only the SDK's estimate. Bedrock/Vertex and other providers bill their account.
function billing() {
  if (ENGINE !== 'agent') return { mode: 'api', label: `Billed to your ${provider.name} account` };
  if (process.env.CLAUDE_CODE_USE_BEDROCK || process.env.CLAUDE_CODE_USE_VERTEX) return { mode: 'api', label: 'Billed to your cloud account' };
  if (process.env.ANTHROPIC_API_KEY) return { mode: 'api', label: 'Billed to your API key' };
  return { mode: 'plan', label: 'Estimate: covered by your Claude plan' };
}

// Open one project: its brain, memory, team, crew and automations. Nothing of
// the previous project stays reachable (the crew, gate and memory tools only
// ever get this project's brain plus the shared me/).
function openProject(p) {
  automations?.stop();
  project = { id: p.id, name: p.name };
  pconfig = config.forProject(p.id);
  brain = new Brain(projects.root(p.id), TEMPLATES_DIR, { meRoot: projects.meRoot, project });
  lawPack = require('./agents').lawPackFor(brain);
  seeded = brain.seed();
  memory = new Memory(brain);
  memoryCreated = memory.init(); // only creates missing files; never changes existing ones
  decisionLog = new DecisionLog({ dataRoot: HOME, projectId: p.id, check: t => memory.check(t) });
  team = new Team({ agentsDir: path.join(ROOT, 'agents'), brain, config: teamStore(p.id) });
  team.apply(roles);
  business = new Business(brain, memory);
  if (ENGINE === 'agent') {
    const { AgentCrew } = require('./engine-agent');
    crew = new AgentCrew({ roles, brain, config: pconfig, approvals, memory, usage, dataRoot: HOME, model: process.env.CREW_MODEL || undefined });
  } else {
    crew = new Crew({ roles, brain, provider, memory });
  }
  crew.team = team;
  crew.notify = a => notify({ ...a, project: p.id }); // bound now, so a late alert still lands in its own project
  echo = ENGINE === 'agent' ? Echo.forProject({
    dataRoot: HOME, projectId: p.id, check: t => memory.check(t), model: echoModel, brain, roles: roleIds, log: decisionLog,
    onEvent: ev => broadcast(ev), notify: a => notify({ ...a, project: p.id }),
    alerts: () => loadAlerts().filter(a => a.project === p.id), // Completed / Disregard outcomes teach Twin (L2)
  }) : null;
  crew.echo = echo;
  capture = new Capture({
    memory, model: captureModel,
    enabled: !/^(0|false|off|no)$/i.test(process.env.CREW_AUTO_CAPTURE || '') && provider.name !== 'mock',
    log: msg => console.log(msg),
  });
  automations = new Automations({ config: pconfig, brain, crew, roles, project: p.id, log: msg => console.log(msg), onEvent: broadcast });
  if (automationsOn) automations.start();
  projects.touch(p.id);
  projects.writeWhere({ configFile: config.file });
}
openProject(usable(launchMatch) || usable(projects.get(config.activeId)) || projects.list()[0]);

function projectsPayload() {
  return {
    active: project.id, dataRoot: HOME, meRoot: projects.meRoot, configFile: config.file,
    projects: projects.list({ includeArchived: true }).map(p => ({
      ...p, root: projects.root(p.id),
      folderStatus: p.folders.map(f => ({ path: f, exists: fs.existsSync(f) })),
    })),
    recent: projects.recent(8).map(p => p.id),
    busy: Boolean(crew?.busy?.size), // a specialist of the active project is working
    // launched with a folder no project links: the UI opens it as a new project
    launch: launchPath && !launchMatch ? launchPath : null,
  };
}

// Switch the whole app to another project (no-op if it is already active).
function activate(target) {
  if (target.id === project.id) { projects.touch(target.id); return; }
  if (crew.busy.size) throw Object.assign(new Error('A specialist is still working. Stop it (or wait) before switching projects.'), { status: 409 });
  openProject(target);
  config.setActive(target.id);
  broadcast({ type: 'project', project });
}

// "Open folder…": the folder IS the project. Opens the project it belongs to
// (restoring it from the archive if needed) or creates one named after it.
// A folder that contains other projects' folders needs a choice first.
function openFolder(raw, choice) {
  const folder = validateFolder(String(raw || ''), config.dir, HOME);
  const match = projects.matchFolder(folder);
  if (match.kind === 'contains' && !choice) {
    return { ask: 'contains', folder, candidates: match.projects.map(p => ({ id: p.id, name: p.name })) };
  }
  let target = null;
  if (match.kind === 'exact' || match.kind === 'inside') target = match.project;
  else if (match.kind === 'contains' && choice !== 'new') target = match.projects.find(p => p.id === choice) || match.projects[0];
  if ((!target || target.id !== project.id) && crew.busy.size) {
    throw Object.assign(new Error('A specialist is still working. Stop it (or wait) before switching projects.'), { status: 409 });
  }
  const prev = projects.get(project.id);
  if (target) {
    const restored = target.archived;
    if (restored) projects.update(target.id, { archived: false });
    activate(projects.get(target.id));
    return { action: restored ? 'restored' : match.kind === 'inside' ? 'parent' : 'opened', id: target.id, name: target.name, previous: prev.id };
  }
  const created = projects.create({ name: path.basename(folder) || folder, folders: [folder] });
  activate(created);
  // The automatic first project goes away once a real one exists, unless it was used.
  let previous = prev.id;
  if (prev.placeholder && prev.id !== created.id && projects.isEmpty(prev.id)) {
    projects.remove(prev.id);
    config.removeProject(prev.id);
    previous = null;
  }
  return { action: 'created', id: created.id, name: created.name, previous };
}

// ---- one-time migration to shared memory (runs only when the founder clicks)
const backfill = { running: false, done: 0, total: 0, added: 0, error: null, finishedAt: null };
function backfillState() {
  try { return JSON.parse(brain.read('.history/backfill.json', '{}')); } catch { return {}; }
}
function pastMessages(r) {
  return brain.allMessages(r).filter(m => !m.via && !m.stopped);
}
function pendingBackfill() {
  const st = backfillState();
  return roleIds().map(r => {
    const msgs = pastMessages(r);
    return { role: r, messages: msgs.length, captured: Math.min(st[r] || 0, msgs.length) };
  }).filter(x => x.messages > x.captured);
}
async function runBackfill() {
  const st = backfillState();
  const jobs = [];
  for (const r of roleIds()) {
    const msgs = pastMessages(r);
    let chunk = '';
    for (let i = st[r] || 0; i < msgs.length; i++) {
      const m = msgs[i];
      chunk += `${m.role === 'user' ? (m.author === 'echo' ? `${ECHO_NAME.toUpperCase()} (reviewer, not the founder)` : 'FOUNDER') : 'SPECIALIST'} (${(m.ts || '').slice(0, 10)}): ${m.text}\n\n`;
      if (chunk.length > 10000 || i === msgs.length - 1) { jobs.push({ role: r, text: chunk.slice(0, 14000), upTo: i + 1 }); chunk = ''; }
    }
  }
  Object.assign(backfill, { running: true, done: 0, total: jobs.length, added: 0, error: null });
  try {
    for (const j of jobs) {
      const r = await capture.run(j.role, j.text);
      backfill.added += r.added.length;
      st[j.role] = j.upTo;
      brain.write('.history/backfill.json', JSON.stringify(st, null, 2));
      backfill.done++;
    }
  } catch (e) {
    backfill.error = e.message;
  } finally {
    backfill.running = false;
    backfill.finishedAt = new Date().toISOString();
  }
}
function pendingUploads() {
  return roleIds().flatMap(r => attachments.listFiles(brain, r, 1000)).filter(f => f.status === 'pending')
    .map(f => ({ ...f, suggestPrivate: memory.check(`${f.name} ${f.context}`) || null }));
}


// Per-launch secret the page must send with every API call. Other local
// programs and web pages can't read it, so they can't drive your agents.
const API_TOKEN = newToken();
const tokenOk = req => {
  const got = Buffer.from(String(req.headers['x-crew-token'] || ''));
  const want = Buffer.from(API_TOKEN);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
};

// ---- helpers
function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}
function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error(`file is larger than ${Math.round(limit / 1048576)} MB`), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function readBody(req, limit = 2_000_000) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > limit) { reject(new Error('body too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('invalid JSON')); } });
    req.on('error', reject);
  });
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};
function serveStatic(req, res, pathname) {
  const pub = path.join(__dirname, 'public');
  const file = path.resolve(pub, '.' + (pathname === '/' ? '/index.html' : pathname));
  if (!file.startsWith(pub + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, { error: 'not found' });
  let body = fs.readFileSync(file);
  if (file.endsWith('index.html')) body = body.toString().replace('__CREW_TOKEN__', API_TOKEN);
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store', ...SECURITY_HEADERS });
  res.end(body);
}

function roleList() {
  return Object.values(roles).map(r => ({
    id: r.id, title: r.title, icon: r.icon, group: r.group, tagline: r.tagline,
    inbox: brain.openInboxCount(r.id),
    chats: brain.listThreads(r.id).filter(t => t.id !== 'consults' || t.messages).length,
  }));
}

async function testIntegration(it) {
  const get = async (url, headers) => {
    const r = await fetch(url, { headers });
    const t = await r.text();
    if (!r.ok) throw new Error(`${r.status}: ${t.slice(0, 200)}`);
    return JSON.parse(t || '{}');
  };
  const bearer = { authorization: `Bearer ${it.secret}` };
  if (it.type === 'github') {
    const u = await get('https://api.github.com/user', { ...bearer, 'user-agent': 'solo-crew' });
    return `Connected as ${u.login}`;
  }
  if (it.type === 'neon') {
    const d = await get('https://console.neon.tech/api/v2/projects?limit=5', bearer).catch(async e => {
      if (/org_id/i.test(e.message)) return { projects: [], org: true };
      throw e;
    });
    return d.org ? 'Key works (organization key)' : `Key works: ${d.projects.length ? d.projects.map(p => p.name).join(', ') : 'no projects yet'}`;
  }
  if (it.type === 'vercel') return testVercel(it.secret, it.teamId);
  if (it.type === 'resend') {
    const r = await fetch('https://api.resend.com/domains', { headers: bearer });
    if (r.status === 401 || r.status === 403) {
      const t = await r.text();
      if (/restricted/i.test(t)) return 'Key works (sending-only key: agents can send, not browse your account)';
      throw new Error(`${r.status}: ${t.slice(0, 200)}`);
    }
    if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 200)}`);
    const d = await r.json();
    return `Key works: ${(d.data || []).map(x => x.name).join(', ') || 'no domains yet'}`;
  }
  return 'Saved. The connection is checked the first time an agent uses it.';
}

// Refuse cross-site requests: only same-origin browser calls (or non-browser tools) are allowed.
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

// Refuse requests whose Host isn't this machine (guards against DNS-rebinding
// attacks on a server bound to localhost). Set CREW_ALLOWED_HOSTS to add more.
const ALLOWED_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', ...(process.env.CREW_ALLOWED_HOSTS || '').split(',').map(h => h.trim()).filter(Boolean)]);
function hostAllowed(req) {
  if (HOST !== '127.0.0.1' && HOST !== 'localhost' && !process.env.CREW_ALLOWED_HOSTS) return true;
  const host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  return ALLOWED_HOSTS.has(host);
}

// ---- routes
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;
  let m;
  try {
    if (!hostAllowed(req)) return send(res, 403, { error: 'host not allowed' });
    if (!p.startsWith('/api/')) return serveStatic(req, res, p);
    if (!sameOrigin(req)) return send(res, 403, { error: 'cross-origin request refused' });
    if (!tokenOk(req)) return send(res, 401, { error: 'missing or wrong session token; reload the page' });

    if (await echoRoutes(req, res, p, { echo, send, readBody, brain, roles })) return;
    if (p === '/api/config' && req.method === 'GET') {
      return send(res, 200, {
        engine: ENGINE, provider: provider.name, model: provider.model, configured: provider.configured,
        missing: provider.configured ? null : provider.missing, auth: provider.auth || null,
        brain: brain.root, dataRoot: HOME, configDir: config.dir, unfilled: brain.isUnfilled(), project,
        fullAutonomy: config.fullAutonomy(),
      });
    }

    // ---- projects
    if (p === '/api/projects' && req.method === 'GET') return send(res, 200, projectsPayload());
    if (p === '/api/projects' && req.method === 'POST') {
      const { name, folders = [] } = await readBody(req);
      if (!String(name || '').trim()) return send(res, 400, { error: 'name is required' });
      // A folder belongs to one project only (same rule as PATCH; QA E12b).
      const clean = (Array.isArray(folders) ? folders : []).filter(f => String(f).trim()).map(f => {
        const v = validateFolder(String(f), config.dir, HOME);
        const owner = projects.matchFolder(v);
        if (owner.kind === 'exact') throw new Error(`That folder already belongs to ${owner.project.name}.`);
        return v;
      });
      const created = projects.create({ name: String(name).trim(), folders: clean });
      return send(res, 200, { ...projectsPayload(), created: created.id });
    }
    if (p === '/api/projects/pick-folder' && req.method === 'POST') return send(res, 200, await pickFolder());
    // Show a project's primary folder in Explorer/Finder. Only the project's own folders, never a free path.
    if ((m = p.match(/^\/api\/projects\/([a-z0-9-]+)\/reveal$/)) && req.method === 'POST') {
      const target = projects.get(m[1]);
      if (!target) return send(res, 404, { error: 'unknown project' });
      const folder = target.folders.find(f => fs.existsSync(f));
      if (!folder) return send(res, 400, { error: target.folders.length ? `Can't find ${target.folders[0]}.` : `${target.name} has no folder.` });
      return send(res, 200, await revealFolder(folder));
    }
    if (p === '/api/projects/open-folder' && req.method === 'POST') {
      const { path: folder, choice } = await readBody(req);
      const r = openFolder(folder, choice ? String(choice) : null);
      return send(res, 200, { ...projectsPayload(), ...r });
    }
    if ((m = p.match(/^\/api\/projects\/([a-z0-9-]+)\/activate$/)) && req.method === 'POST') {
      const target = projects.get(m[1]);
      if (!target) return send(res, 404, { error: 'unknown project' });
      if (target.archived) projects.update(target.id, { archived: false }); // opening from "All projects" restores it
      activate(projects.get(target.id));
      return send(res, 200, { ...projectsPayload(), restored: target.archived });
    }
    if ((m = p.match(/^\/api\/projects\/([a-z0-9-]+)$/)) && req.method === 'PATCH') {
      const b = await readBody(req);
      const cur = projects.get(m[1]);
      if (!cur) return send(res, 404, { error: 'unknown project' });
      const patch = {};
      if (b.name != null) patch.name = String(b.name).trim() || undefined;
      if (Array.isArray(b.folders)) {
        // Folders the project already has are kept as they are (even when missing:
        // "Folder not found" must never block other edits). New ones are validated,
        // and a folder belongs to one project only.
        patch.folders = b.folders.map(String).filter(f => f.trim()).map(f => {
          if (cur.folders.includes(f)) return f;
          const v = validateFolder(f, config.dir, HOME);
          const owner = projects.matchFolder(v);
          if (owner.kind === 'exact' && owner.project.id !== cur.id) throw new Error(`That folder already belongs to ${owner.project.name}.`);
          return v;
        });
      }
      if (b.hideRecent != null) patch.hideRecent = Boolean(b.hideRecent);
      // "Start without a folder" / a rename: the first-run project is now a real one
      if (b.placeholder === false || patch.name) patch.placeholder = false;
      let switched = null;
      if (b.archived != null) {
        patch.archived = Boolean(b.archived);
        if (patch.archived && m[1] === project.id) { // archiving the open project: move to the most recent other one first
          const next = projects.recent(1000).find(x => x.id !== m[1]);
          if (!next) return send(res, 400, { error: `${cur.name} is your only project. Open another folder before archiving it.` });
          activate(next);
          switched = next.id;
        }
      }
      if (patch.archived === false) patch.hideRecent = false;
      const updated = projects.update(m[1], patch);
      if (m[1] === project.id) project.name = updated.name; // brain.project is the same object
      return send(res, 200, { ...projectsPayload(), switched });
    }
    // Delete an UNUSED project (Undo right after "Open folder…"). Used ones can only be archived.
    if ((m = p.match(/^\/api\/projects\/([a-z0-9-]+)$/)) && req.method === 'DELETE') {
      const target = projects.get(m[1]);
      if (!target) return send(res, 404, { error: 'unknown project' });
      if (!projects.isEmpty(target.id)) return send(res, 400, { error: `${target.name} already has chats or notes, so it can't be undone. Archive it instead.` });
      const { switchTo } = await readBody(req);
      if (target.id === project.id) {
        const back = [projects.get(String(switchTo || ''))].concat(projects.recent(1000)).find(x => x && !x.archived && x.id !== target.id)
          || projects.create({ name: 'My company', placeholder: true });
        activate(back);
      }
      projects.remove(target.id);
      config.removeProject(target.id);
      return send(res, 200, projectsPayload());
    }

    // ---- integrations & access (agent engine), for the active project
    if (p === '/api/integrations' && req.method === 'GET') {
      const types = Object.fromEntries(Object.entries(INTEGRATION_TYPES).map(([k, v]) => [k, { ...v }]));
      const access = Object.fromEntries(Object.keys(roles).map(r => [r, pconfig.roleAccess(r)]));
      return send(res, 200, { engine: ENGINE, project, types, integrations: pconfig.listIntegrations(), access, grants: pconfig.allGrants(), roles: Object.keys(roles) });
    }
    if (p === '/api/integrations' && req.method === 'POST') {
      const body = await readBody(req);
      for (const r of body.roles || []) if (!roles[r]) return send(res, 400, { error: `unknown role ${r}` });
      const id = pconfig.upsertIntegration(body);
      return send(res, 200, { ok: true, id });
    }
    if ((m = p.match(/^\/api\/integrations\/([a-z0-9-]+)\/scope$/)) && req.method === 'PUT') {
      if (!config.getIntegration(m[1])) return send(res, 404, { error: 'unknown integration' });
      return send(res, 200, { ok: true, scope: pconfig.setScope(m[1], await readBody(req)) });
    }
    if ((m = p.match(/^\/api\/integrations\/([a-z0-9-]+)$/)) && req.method === 'DELETE') {
      config.removeIntegration(m[1]);
      return send(res, 200, { ok: true });
    }
    if ((m = p.match(/^\/api\/integrations\/([a-z0-9-]+)\/test$/)) && req.method === 'POST') {
      const it = config.getIntegration(m[1]);
      if (!it) return send(res, 404, { error: 'unknown integration' });
      try { return send(res, 200, { ok: true, message: await testIntegration(it) }); }
      catch (e) { return send(res, 200, { ok: false, message: e.message }); }
    }
    if ((m = p.match(/^\/api\/access\/([a-z-]+)$/)) && req.method === 'PUT') {
      if (!roles[m[1]]) return send(res, 404, { error: 'unknown role' });
      return send(res, 200, pconfig.setRoleAccess(m[1], await readBody(req)));
    }
    if ((m = p.match(/^\/api\/grants\/([a-z-]+)$/)) && req.method === 'DELETE') {
      const { kind, value } = await readBody(req);
      if (!['tools', 'domains'].includes(kind)) return send(res, 400, { error: 'bad kind' });
      pconfig.removeGrant(m[1], kind, String(value));
      return send(res, 200, { ok: true });
    }
    if (p === '/api/approvals' && req.method === 'GET') return send(res, 200, approvals.list());
    if ((m = p.match(/^\/api\/approvals\/([A-Za-z0-9_-]+)$/)) && req.method === 'POST') {
      const { decision } = await readBody(req);
      const answered = approvals.answer(m[1], decision);
      if (answered) { try { echo?.noteCorrection(); } catch { /* best effort */ } } // a manual decision teaches Twin (L2)
      return send(res, answered ? 200 : 404, { ok: true });
    }
    if (p === '/api/roles' && req.method === 'GET') return send(res, 200, roleList());

    // ---- chats (several per specialist)
    // A chat that is working right now is listed even before it has messages.
    const threadsOf = role => brain.listThreads(role).map(t => (crew.busy?.has(`${role}/${t.id}`) ? { ...t, busy: true } : t));
    if ((m = p.match(/^\/api\/threads\/([a-z-]+)$/))) {
      if (!roles[m[1]]) return send(res, 404, { error: 'unknown role' });
      if (req.method === 'GET') return send(res, 200, threadsOf(m[1]));
      if (req.method === 'POST') {
        const { title = '', routeKey = '' } = await readBody(req);
        const id = brain.createThread(m[1], title, { routeKey });
        return send(res, 200, threadsOf(m[1]).find(t => t.id === id));
      }
    }
    if ((m = p.match(/^\/api\/threads\/([a-z-]+)\/archived$/)) && req.method === 'GET') {
      if (!roles[m[1]]) return send(res, 404, { error: 'unknown role' });
      return send(res, 200, brain.listArchived(m[1]));
    }
    if ((m = p.match(/^\/api\/threads\/([a-z-]+)\/archived\/([a-z0-9-]{1,40})\/restore$/)) && req.method === 'POST') {
      if (!roles[m[1]]) return send(res, 404, { error: 'unknown role' });
      const id = brain.restoreThread(m[1], m[2]);
      return id ? send(res, 200, { id }) : send(res, 404, { error: 'archived chat not found' });
    }
    if ((m = p.match(/^\/api\/threads\/([a-z-]+)\/([a-z0-9-]{1,40})$/))) {
      if (!roles[m[1]]) return send(res, 404, { error: 'unknown role' });
      if (!brain.threadExists(m[1], m[2])) return send(res, 404, { error: 'chat not found' });
      if (req.method === 'GET') return send(res, 200, { ...brain.loadConversation(m[1], m[2]), busy: Boolean(crew.busy?.has(`${m[1]}/${m[2]}`)) });
      if (req.method === 'PATCH') {
        const { title } = await readBody(req);
        brain.renameThread(m[1], m[2], title);
        return send(res, 200, { ok: true });
      }
      if (req.method === 'DELETE') {
        if (crew.busy.has(`${m[1]}/${m[2]}`)) return send(res, 409, { error: 'that chat is still working; stop it first' });
        return send(res, 200, { ok: true, archived: brain.archiveThread(m[1], m[2]) });
      }
    }
    // older clients
    if ((m = p.match(/^\/api\/conversations\/([a-z-]+)$/)) && req.method === 'GET') {
      if (!roles[m[1]]) return send(res, 404, { error: 'unknown role' });
      return send(res, 200, brain.loadConversation(m[1]));
    }

    if ((m = p.match(/^\/api\/chat\/([a-z-]+)\/stop$/)) && req.method === 'POST') {
      if (!roles[m[1]]) return send(res, 404, { error: 'unknown role' });
      const { thread = 'main' } = await readBody(req);
      return send(res, 200, { stopped: Boolean(crew.stop?.(m[1], String(thread))) });
    }
    if ((m = p.match(/^\/api\/chat\/([a-z-]+)$/)) && req.method === 'POST') {
      const roleId = m[1];
      if (!roles[roleId]) return send(res, 404, { error: 'unknown role' });
      if (!provider.configured) return send(res, 400, { error: `No API key: set ${provider.missing} in .env and restart.` });
      const { text, attachments: attachList, privateAttachments, thread: threadRaw } = await readBody(req);
      const thread = String(threadRaw || 'main');
      brain.convPath(roleId, thread); // validates the id
      if (thread !== 'main' && !brain.threadExists(roleId, thread)) return send(res, 404, { error: 'that chat no longer exists' });
      const resolved = attachments.resolveAttachments(brain, roleId, attachList);
      if ((!text || !String(text).trim()) && !resolved.length) return send(res, 400, { error: 'empty message' });

      // Server-sent events: progress (consults, handoffs, memory) then the final reply.
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      const files = attachments.noteUploads(brain, roleId, resolved, text, { privatePaths: Array.isArray(privateAttachments) ? privateAttachments.map(String) : [], memory });
      if (files.length) attachments.rebuildSharedIndex(brain, roleIds());
      const write = ev => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(ev)}\n\n`); };
      const emit = ev => {
        write(ev);
        // After each finished reply, extract durable facts in the background.
        if (ev.type === 'done') capture.enqueue(roleId, { userText: String(text || ''), attachments: files, reply: ev.text, events: ev.events || [] });
      };
      const ping = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 15000);
      // If the browser disconnects (Stop button, tab closed), cancel the AI calls.
      const ac = new AbortController();
      res.on('close', () => { if (!res.writableFinished) ac.abort(); });
      try {
        await crew.chat(roleId, String(text || '').trim(), emit, ac.signal, files, thread);
      } catch (e) {
        emit({ type: 'error', error: ac.signal.aborted ? 'Stopped.' : e.message });
      } finally {
        clearInterval(ping);
        res.end();
      }
      return;
    }

    // ---- your team: which specialists are on, and custom ones
    if (p === '/api/team') {
      if (req.method === 'GET') return send(res, 200, { roles: team.list(), configured: team.configured(), presets: team.presets() });
      if (req.method === 'PUT') {
        const { enabled } = await readBody(req);
        team.setEnabled(Array.isArray(enabled) ? enabled.map(String) : []);
        team.apply(roles);
        return send(res, 200, { roles: team.list() });
      }
    }
    if (p === '/api/team/add' && req.method === 'POST') { // add one specialist (from a chat suggestion)
      const { id } = await readBody(req);
      if (!team.all()[id]) return send(res, 404, { error: 'No such specialist' });
      team.setEnabled([...team.enabledIds(), id]);
      team.apply(roles);
      return send(res, 200, { roles: team.list() });
    }
    if (p === '/api/team/custom' && req.method === 'POST') {
      const id = team.saveCustom(await readBody(req));
      team.apply(roles);
      return send(res, 200, { id, roles: team.list() });
    }
    if ((m = p.match(/^\/api\/team\/custom\/([a-z0-9-]+)$/))) {
      if (req.method === 'PATCH') { team.saveCustom(await readBody(req), m[1]); team.apply(roles); return send(res, 200, { roles: team.list() }); }
      if (req.method === 'DELETE') { team.removeCustom(m[1]); team.apply(roles); return send(res, 200, { roles: team.list() }); }
    }

    // ---- live events (approvals, alerts, automation runs) for every open window
    if (p === '/api/events' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(': connected\n\n');
      listeners.add(res);
      const ping = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 20000);
      res.on('close', () => { clearInterval(ping); listeners.delete(res); });
      return;
    }

    // ---- inboxes: tasks specialists handed to each other, visible to the founder
    if ((m = p.match(/^\/api\/inbox\/([a-z0-9-]+)$/)) && req.method === 'GET') {
      if (!roles[m[1]]) return send(res, 404, { error: 'unknown role' });
      return send(res, 200, brain.inboxItems(m[1]).map(i => ({ role: m[1], ...i })));
    }
    // The founder closes a task (done, or no longer needed). `raw` is the exact line.
    if ((m = p.match(/^\/api\/inbox\/([a-z0-9-]+)\/close$/)) && req.method === 'POST') {
      if (!roles[m[1]]) return send(res, 404, { error: 'unknown role' });
      const { raw, note = '' } = await readBody(req);
      const file = `inbox/${m[1]}.md`;
      const lines = brain.read(file).split('\n');
      const i = lines.findIndex(l => l === raw && /^\s*- \[ \]/.test(l));
      if (i < 0) return send(res, 404, { error: 'That task is no longer open. Refresh.' });
      const why = String(note).trim();
      lines[i] = lines[i].replace('- [ ]', '- [x]') + ` → closed by founder${why ? `: ${why.replace(/\s+/g, ' ').slice(0, 200)}` : ''}`;
      memory.write(file, lines.join('\n'), { by: 'founder', summary: `closed task: ${lines[i].slice(0, 120)}` });
      return send(res, 200, brain.inboxItems(m[1]).map(x => ({ role: m[1], ...x })));
    }

    // ---- Today: everything that needs attention, in one call
    if (p === '/api/today' && req.method === 'GET') {
      const inbox = roleIds().flatMap(r => brain.inboxItems(r).map(i => ({ role: r, ...i })))
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
      const todayIso = new Date().toISOString().slice(0, 10);
      return send(res, 200, {
        usage: { ...usage.summary(), billing: billing() },
        approvals: approvals.list(),
        alerts: loadAlerts().filter(a => !a.read && inProject(a)).reverse(),
        due: business.due(),
        pipeline: business.active().length,
        inbox,
        metrics: business.metrics(),
        automations: automations.list(),
        runs: automations.runs(12),
        newFacts: memory.factEntries().filter(f => f.date === todayIso).slice(-12).reverse(),
        decisions: brain.tail('decisions.md', 8).split('\n').filter(l => l.startsWith('- ')).reverse(),
        compliance: require('./agents').complianceStatus(brain),
        lawPack: lawPackSummary(),
      });
    }
    if (p === '/api/lawpack' && req.method === 'GET') return send(res, 200, lawPack.status());
    if (p === '/api/lawpack/update' && req.method === 'POST') {
      const { only, all } = await readBody(req);
      startLawPackUpdate({ only, all });
      return send(res, 202, lawPackSummary());
    }
    // One alert: the founder marks it completed (handled) or disregarded (not relevant).
    if ((m = p.match(/^\/api\/alerts\/([a-f0-9]{1,32})\/resolve$/)) && req.method === 'POST') {
      const { outcome } = await readBody(req);
      if (!['completed', 'disregarded'].includes(outcome)) return send(res, 400, { error: 'outcome must be completed or disregarded' });
      const list = loadAlerts();
      const a = list.find(x => x.id === m[1] && inProject(x));
      if (!a) return send(res, 404, { error: 'alert not found' });
      Object.assign(a, { read: true, outcome, resolvedAt: new Date().toISOString() });
      saveAlerts(list);
      try { echo?.noteCorrection(); } catch { /* best effort */ }
      return send(res, 200, { ok: true, outcome });
    }
    if (p === '/api/alerts/read' && req.method === 'POST') {
      const { ids } = await readBody(req);
      saveAlerts(loadAlerts().map(a => ((ids ? ids.includes(a.id) : inProject(a)) ? { ...a, read: true } : a)));
      return send(res, 200, { ok: true });
    }

    // ---- full autonomy: the master switch for approval cards (all projects, all roles)
    if (p === '/api/autonomy') {
      if (req.method === 'GET') return send(res, 200, { on: config.fullAutonomy() });
      if (req.method === 'PUT') {
        const { on } = await readBody(req);
        if (typeof on !== 'boolean') return send(res, 400, { error: 'on must be true or false' });
        const now = config.setFullAutonomy(on);
        broadcast({ type: 'autonomy', on: now });
        return send(res, 200, { on: now });
      }
    }

    // ---- settings: daily AI budget and model per specialist
    if (p === '/api/settings') {
      if (req.method === 'GET') return send(res, 200, { ...usage.settings(), engine: ENGINE });
      if (req.method === 'PUT') return send(res, 200, usage.updateSettings(await readBody(req)));
    }

    // ---- metrics
    if (p === '/api/metrics') {
      if (req.method === 'GET') return send(res, 200, business.metrics());
      if (req.method === 'POST') {
        const b = await readBody(req);
        return send(res, 200, business.recordMetric({ name: b.name, value: b.value, unit: b.unit, note: b.note, by: 'founder' }));
      }
    }
    if ((m = p.match(/^\/api\/metrics\/([a-z0-9-]+)$/)) && req.method === 'DELETE') {
      business.deleteMetric(m[1]);
      return send(res, 200, { ok: true });
    }

    // ---- pipeline
    if (p === '/api/pipeline') {
      if (req.method === 'GET') return send(res, 200, { items: business.pipeline(), stages: STAGES, kinds: KINDS });
      if (req.method === 'POST') return send(res, 200, business.upsert(await readBody(req), 'founder'));
    }
    if ((m = p.match(/^\/api\/pipeline\/([a-f0-9]+)$/)) && req.method === 'DELETE') {
      business.removeFromPipeline(m[1]);
      return send(res, 200, { ok: true });
    }

    // ---- automations
    if (p === '/api/automations') {
      if (req.method === 'GET') return send(res, 200, { items: automations.list(), templates: TEMPLATES, runs: automations.runs(40), engine: ENGINE });
      if (req.method === 'POST') {
        if (ENGINE !== 'agent') return send(res, 400, { error: 'Automations need the Claude engine.' });
        return send(res, 200, automations.create(await readBody(req)));
      }
    }
    if ((m = p.match(/^\/api\/automations\/([a-f0-9]+)$/))) {
      if (req.method === 'PATCH') return send(res, 200, automations.update(m[1], await readBody(req)));
      if (req.method === 'DELETE') { automations.remove(m[1]); return send(res, 200, { ok: true }); }
    }
    if ((m = p.match(/^\/api\/automations\/([a-f0-9]+)\/run$/)) && req.method === 'POST') {
      automations.run(m[1], { manual: true }).catch(() => {});
      return send(res, 202, { started: true });
    }

    // ---- shared memory
    if (p === '/api/memory' && req.method === 'GET') {
      return send(res, 200, {
        capture: { enabled: capture.enabled, ...capture.stats },
        facts: memory.factEntries().length,
        pendingUploads: pendingUploads(),
        pendingBackfill: pendingBackfill(),
        backfill,
        changes: memory.changes(80),
      });
    }
    if ((m = p.match(/^\/api\/memory\/undo\/([A-Za-z0-9-]+)$/)) && req.method === 'POST') {
      const e = memory.undo(m[1]);
      if (/^files\//.test(e.file)) attachments.rebuildSharedIndex(brain, roleIds());
      return send(res, 200, e);
    }
    if (p === '/api/memory/uploads' && req.method === 'POST') {
      const { share = [], keepPrivate = [] } = await readBody(req);
      const pending = new Set(pendingUploads().map(f => f.path));
      for (const rel of share) if (pending.has(rel)) attachments.setShared(brain, rel, true);
      for (const rel of keepPrivate) if (pending.has(rel)) attachments.setShared(brain, rel, false);
      const n = attachments.rebuildSharedIndex(brain, roleIds());
      memory.write('files/INDEX.md', brain.read('files/INDEX.md'), { by: 'founder', summary: `reviewed existing uploads: ${share.length} shared, ${keepPrivate.length} kept private` });
      return send(res, 200, { shared: n });
    }
    if (p === '/api/memory/backfill' && req.method === 'POST') {
      if (!capture.enabled) return send(res, 400, { error: 'Auto-capture is off (CREW_AUTO_CAPTURE=0 or demo mode).' });
      if (!backfill.running) runBackfill();
      return send(res, 200, backfill);
    }

    // ---- chat attachments
    if ((m = p.match(/^\/api\/uploads\/([a-z-]+)$/)) && req.method === 'POST') {
      if (!roles[m[1]]) return send(res, 404, { error: 'unknown role' });
      let name = 'file';
      try { name = decodeURIComponent(String(req.headers['x-file-name'] || 'file')); } catch { /* keep default */ }
      const buf = await readRaw(req, attachments.MAX_BYTES);
      if (!buf.length) return send(res, 400, { error: 'empty file' });
      return send(res, 200, attachments.saveUpload(brain, m[1], name, buf));
    }
    if ((m = p.match(/^\/api\/files\/([a-z-]+)$/)) && req.method === 'GET') {
      if (!roles[m[1]]) return send(res, 404, { error: 'unknown role' });
      return send(res, 200, attachments.listFiles(brain, m[1]));
    }
    if (p === '/api/files' && req.method === 'GET') {
      const rel = String(url.searchParams.get('path') || '');
      if (!/^files\/[a-z-]+\//.test(rel) || rel.split(/[\\/]/).includes('..')) return send(res, 400, { error: 'invalid path' });
      const full = brain.resolve(rel);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return send(res, 404, { error: 'file not found' });
      const name = attachments.describe(brain, rel).name;
      res.writeHead(200, attachments.serveHeaders(attachments.typeOf(name), name));
      fs.createReadStream(full).pipe(res);
      return;
    }

    if (p === '/api/brain' && req.method === 'GET') return send(res, 200, { root: brain.root, meRoot: brain.meRoot, files: brain.list() });
    if (p === '/api/brain/file') {
      if (req.method === 'GET') {
        const rel = url.searchParams.get('path');
        return send(res, 200, { path: rel, content: brain.read(rel) });
      }
      if (req.method === 'PUT') {
        const { path: rel, content } = await readBody(req);
        if (!String(rel).endsWith('.md')) return send(res, 400, { error: 'only .md files can be edited' });
        brain.write(rel, String(content ?? ''));
        return send(res, 200, { ok: true });
      }
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    if (!res.headersSent) send(res, e.status || 400, { error: e.message });
    else res.end();
  }
});

// Law pack: download on request, then keep it fresh (checks monthly, only
// rewrites laws whose text changed). Off with CREW_AUTOMATIONS=0.
function lawPackSummary() {
  const s = lawPack.status();
  return { installed: s.installed, count: s.count, total: s.total, oldest: s.oldest, stale: s.stale, running: s.running, progress: s.progress, failed: s.failed };
}
function startLawPackUpdate(opts = {}) {
  if (lawPack.running) return;
  lawPack.update({ ...opts, onProgress: pr => broadcast({ type: 'lawpack', progress: pr }) })
    .then(pr => {
      broadcast({ type: 'lawpack', done: true, progress: pr });
      if (pr.changed.length) notify({ role: 'legal', title: `Law pack: ${pr.changed.length} law(s) changed`, message: `New text for ${pr.changed.join(', ')}. Ask Legal whether anything you do is affected.` });
      if (pr.failed.length) console.log(`  law pack: ${pr.failed.length} could not be downloaded (${pr.failed.map(f => f.id).join(', ')})`);
    })
    .catch(e => console.log(`  law pack: ${e.message}`));
}

if (require.main === module) {
  if (!/^(0|false|off|no)$/i.test(process.env.CREW_AUTOMATIONS || '')) {
    automationsOn = true;
    automations.start();
    const check = () => { const s = lawPack.status(); if (s.installed && s.stale) startLawPackUpdate({}); };
    setTimeout(check, 60_000).unref();
    setInterval(check, 6 * 3600_000).unref();
  }
  server.listen(PORT, HOST, () => {
    console.log(`\n  solo-crew  →  http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
    console.log(`  engine     ${ENGINE === 'agent' ? `Claude Agent SDK (auth: ${provider.auth})` : `${provider.name} (${provider.model})`}${provider.configured ? '' : `  ⚠ set ${provider.missing} in .env`}`);
    console.log(`  config     ${config.dir}  (integrations & permissions, private)`);
    console.log(`  memory     shared brain on, auto-capture ${capture.enabled ? 'on' : 'off'}${memoryCreated.length ? `  (created ${memoryCreated.join(', ')})` : ''}`);
    console.log(`  brain      ${brain.root}${seeded ? `  (${seeded} new file(s) created)` : ''}`);
    if (migration?.migrated) console.log(`  moved      your data into projects/${migration.id}/ (backup kept in ${migration.backup ? path.basename(migration.backup) : 'the .backup folder'})`);
    if (launchPath && !launchMatch) console.log(`  new folder ${launchPath}: the app opens it as a new project`);
    console.log(`\n${projects.summary({ configFile: config.file, active: project.id })}\n`);
  });
}

// Getters: these change when the founder switches projects.
module.exports = {
  server, roles, config, approvals, usage, projects, notify, API_TOKEN, openProject,
  setFolderPicker: fn => { pickFolder = fn; }, // tests
  setFolderRevealer: fn => { revealFolder = fn; }, // tests
  setEchoModel: fn => { echoModel = fn; if (echo) echo.model = fn; }, // tests
  get echo() { return echo; },
  norm,
  get project() { return project; }, get pconfig() { return pconfig; }, get lawPack() { return lawPack; },
  get crew() { return crew; }, get brain() { return brain; }, get memory() { return memory; }, get capture() { return capture; },
  get business() { return business; }, get automations() { return automations; }, get team() { return team; },
};
