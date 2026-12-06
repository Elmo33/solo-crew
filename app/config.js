// Private configuration: integration credentials (global), and per project:
// which roles may use each integration, folder links, shell on/off, "always
// allow" grants and resource scope. Lives OUTSIDE the data folder (which may
// be backed up or synced) in %APPDATA%\solo-crew\config.json or
// ~/.config/solo-crew/config.json with 0600 permissions.
//
// Shape:
// {
//   integrations: { <id>: { type, name, secret, readonly, url, teamId, headerName } },
//   activeProject: '<id>',
//   projects: { <id>: {
//     integrations: { <integrationId>: { roles: [] } },
//     access: { <role>: { folders: [{ path, write }], commands } },
//     grants: { <role>: { tools: [], domains: [] } },
//     scope:  { <integrationId>: { repos } | { projectId } },
//   } }
// }
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

function defaultConfigDir() {
  if (process.env.CREW_CONFIG_DIR) return path.resolve(process.env.CREW_CONFIG_DIR.replace(/^~(?=$|[/\\])/, os.homedir()));
  if (process.platform === 'win32' && process.env.APPDATA) return path.join(process.env.APPDATA, 'solo-crew');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'solo-crew');
}

// Built-in integration types. `secretLabel` is what the UI asks for.
const INTEGRATION_TYPES = {
  github: {
    label: 'GitHub', icon: '🐙', secretLabel: 'Personal access token',
    help: 'Create a fine-grained token at github.com/settings/personal-access-tokens limited to the repos you want. Read-only permissions are safest.',
    supportsReadonly: true, scope: 'repos',
  },
  neon: {
    label: 'Neon', icon: '🟢', secretLabel: 'Neon API key',
    help: 'Create one in Neon Console → Account settings → API keys. An organization key limits access to that org.',
    supportsReadonly: true, scope: 'projectId',
  },
  vercel: {
    label: 'Vercel', icon: '▲', secretLabel: 'Vercel access token',
    help: "Create one at vercel.com/account/tokens, scoped to your team. solo-crew uses it read-only (projects, deployments, build logs). Vercel's own MCP server only works with approved apps, so this uses Vercel's REST API directly.",
    fields: [{ key: 'teamId', label: 'Team ID (optional)' }],
    supportsReadonly: false, alwaysReadonly: true, scope: 'projectId',
  },
  metricool: {
    label: 'Metricool', icon: '📅', secretLabel: 'Metricool API key',
    help: 'Social media: analytics, scheduling posts, competitors. Find the key in Metricool → Account settings → API. Key access requires Metricool\'s Advanced plan. Scheduling or publishing a post always asks you first.',
    supportsReadonly: false, scope: null,
  },
  resend: {
    label: 'Resend', icon: '✉️', secretLabel: 'Resend API key (re_…)',
    help: 'Email: domains, contacts, broadcasts, sent emails. Create a key at resend.com/api-keys. A "Sending access" key limited to your domain is safest. Sending any email always asks you first.',
    supportsReadonly: false, scope: null,
  },
  mcp: {
    label: 'Custom MCP server', icon: '🔌', secretLabel: 'Bearer token (optional)',
    help: 'Any remote MCP server over HTTPS. The token is sent as "Authorization: Bearer …".',
    fields: [{ key: 'url', label: 'Server URL (https://…)' }, { key: 'headerName', label: 'Auth header name (optional, default: Authorization: Bearer)' }],
    supportsReadonly: false, scope: null,
  },
};

const RESERVED = new Set(['crew', 'vercel-builtin', 'vercel_builtin']);
const LEGACY = '_legacy';
const emptyProject = () => ({ integrations: {}, access: {}, grants: {}, scope: {} });

// Lift an old single-project config into projects._legacy (in memory only;
// the file is rewritten by the migration, after a backup).
function normalize(raw) {
  const data = { integrations: {}, projects: {}, ...raw };
  const hasLegacy = raw.access || raw.grants || Object.values(raw.integrations || {}).some(it => Array.isArray(it.roles));
  if (hasLegacy && !raw.projects) {
    const p = emptyProject();
    p.access = raw.access || {};
    p.grants = raw.grants || {};
    for (const [id, it] of Object.entries(data.integrations)) p.integrations[id] = { roles: it.roles || [] };
    data.projects = { [LEGACY]: p };
    data.activeProject = LEGACY;
  }
  for (const it of Object.values(data.integrations)) delete it.roles;
  delete data.access;
  delete data.grants;
  return data;
}

class Config {
  constructor(dir = defaultConfigDir(), { dataRoot } = {}) {
    this.dir = dir;
    this.file = path.join(dir, 'config.json');
    this.dataRoot = dataRoot || null; // ~/.solo-crew; linking it is refused
    this.data = this.load();
  }

  load() {
    try {
      return normalize(JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch (e) {
      if (e.code !== 'ENOENT') console.warn(`  ⚠ could not read ${this.file}: ${e.message}`);
      return normalize({});
    }
  }

  save() {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(this.dir, 0o700); } catch { /* best effort (Windows) */ }
    const tmp = `${this.file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    try { fs.chmodSync(this.file, 0o600); } catch { /* best effort */ }
  }

  // ---------------------------------------------------------- full autonomy
  // One master switch for every project and specialist: no approval cards at
  // all (gate.js turns every "ask" into allow; engine-agent logs it to Echo's
  // approvals.jsonl). On unless the founder switched it off (Saba, 2026-12-06:
  // "approval cards defeat the purpose of the product"). Read on every tool
  // call, so flipping it reaches chats that are already running.
  fullAutonomy() { return this.data.settings?.fullAutonomy !== false; }
  setFullAutonomy(on) {
    (this.data.settings ||= {}).fullAutonomy = Boolean(on);
    this.save();
    return this.fullAutonomy();
  }

  // -------------------------------------------------------------- projects
  get activeId() { return this.data.activeProject || 'default'; }
  setActive(id) { this.data.activeProject = id; this.project(id); this.save(); }
  project(id = this.activeId) {
    const p = (this.data.projects[id] ||= emptyProject());
    p.integrations ||= {}; p.access ||= {}; p.grants ||= {}; p.scope ||= {};
    return p;
  }
  forProject(id) { return new ProjectConfig(this, id); }
  removeProject(id) { delete this.data.projects[id]; if (this.data.activeProject === id) delete this.data.activeProject; this.save(); }

  // Integration-level scope for the active project.
  scope(integrationId, id = this.activeId) { return this.project(id).scope[integrationId] || null; }
  setScope(integrationId, scope, id = this.activeId) {
    const it = this.data.integrations[integrationId];
    if (!it) throw new Error('unknown integration');
    const kind = INTEGRATION_TYPES[it.type]?.scope;
    if (!kind) throw new Error(`${it.type} has no resource scope in this version`);
    let clean;
    if (kind === 'repos') {
      const repos = (scope.repos || []).map(r => String(r).trim()).filter(Boolean);
      for (const r of repos) if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(r)) throw new Error(`"${r}" is not owner/repo`);
      clean = { repos: [...new Set(repos)], confirmed: true };
    } else {
      const pid = String(scope.projectId || '').trim();
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(pid)) throw new Error('project id is required');
      clean = { projectId: pid };
    }
    this.project(id).scope[integrationId] = clean;
    this.save();
    return clean;
  }

  // ---------------------------------------------------------- integrations
  listIntegrations(id = this.activeId) {
    // Never return secrets: only a masked hint.
    const p = this.project(id);
    return Object.entries(this.data.integrations).map(([iid, it]) => ({
      id: iid, type: it.type, name: it.name, readonly: Boolean(it.readonly),
      url: it.url, teamId: it.teamId, headerName: it.headerName, roles: p.integrations[iid]?.roles || [],
      scope: p.scope[iid] || null, scopeKind: INTEGRATION_TYPES[it.type]?.scope ?? null,
      secretHint: it.secret ? `••••${String(it.secret).slice(-4)}` : null,
      icon: INTEGRATION_TYPES[it.type]?.icon || '🔌',
      label: INTEGRATION_TYPES[it.type]?.label || it.type,
    }));
  }

  getIntegration(id) { return this.data.integrations[id] || null; }

  upsertIntegration(input, projectId = this.activeId) {
    const type = String(input.type || '');
    const def = INTEGRATION_TYPES[type];
    if (!def) throw new Error('unknown integration type');
    let id = input.id && this.data.integrations[input.id] ? input.id : null;
    const existing = id ? this.data.integrations[id] : null;
    if (!id) {
      let base = slug(input.name || type) || type;
      if (RESERVED.has(base)) base = `${base}-1`;
      id = base;
      for (let i = 2; this.data.integrations[id]; i++) id = `${base}-${i}`;
    }
    const it = { ...(existing || {}), type, name: String(input.name || def.label).slice(0, 60) };
    if (typeof input.secret === 'string' && input.secret.trim()) it.secret = input.secret.trim();
    if (!it.secret && type !== 'mcp') throw new Error(`${def.secretLabel} is required`);
    it.readonly = def.alwaysReadonly ? true : Boolean(input.readonly);
    if (type === 'mcp') {
      const url = String(input.url || it.url || '');
      let u;
      try { u = new URL(url); } catch { throw new Error('Server URL is not a valid URL'); }
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
      if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new Error('Server URL must use https:// (http:// only for localhost)');
      it.url = u.toString();
      const hn = String(input.headerName ?? it.headerName ?? '').trim();
      if (hn && !/^[A-Za-z0-9-]{1,64}$/.test(hn)) throw new Error('Header name may only contain letters, digits and dashes');
      it.headerName = hn || undefined;
    }
    if (type === 'vercel') it.teamId = String(input.teamId ?? it.teamId ?? '').trim() || undefined;
    delete it.roles;
    this.data.integrations[id] = it;
    const p = this.project(projectId);
    if (Array.isArray(input.roles)) p.integrations[id] = { roles: input.roles.map(String) };
    else p.integrations[id] ||= { roles: [] };
    this.save();
    return id;
  }

  removeIntegration(id) {
    delete this.data.integrations[id];
    for (const p of Object.values(this.data.projects)) {
      delete p.integrations?.[id];
      delete p.scope?.[id];
      for (const g of Object.values(p.grants || {})) g.tools = (g.tools || []).filter(t => !t.startsWith(`mcp__${id}__`));
    }
    this.save();
  }

  // Each entry carries its scope so the gate can enforce it.
  integrationsForRole(roleId, projectId = this.activeId) {
    const p = this.project(projectId);
    return Object.entries(this.data.integrations)
      .filter(([iid]) => (p.integrations[iid]?.roles || []).includes(roleId))
      .map(([iid, it]) => ({ id: iid, ...it, roles: p.integrations[iid].roles, scope: p.scope[iid] || null }));
  }

  // ---------------------------------------------------------------- access
  // access[role] = { folders: [{ path, write }], commands: bool }
  roleAccess(roleId, projectId = this.activeId) {
    const a = this.project(projectId).access[roleId] || {};
    return { folders: (a.folders || []).map(f => ({ path: f.path, write: Boolean(f.write) })), commands: Boolean(a.commands) };
  }

  setRoleAccess(roleId, { folders, commands }, projectId = this.activeId) {
    const clean = [];
    for (const f of folders || []) {
      const p = validateFolder(f.path, this.dir, this.dataRoot);
      if (!clean.some(c => c.path === p)) clean.push({ path: p, write: Boolean(f.write) });
    }
    this.project(projectId).access[roleId] = { folders: clean, commands: Boolean(commands) };
    this.save();
    return this.roleAccess(roleId, projectId);
  }

  // ---------------------------------------------------------------- grants
  // "Always allow" decisions, per project and role.
  grants(roleId, projectId = this.activeId) {
    const g = this.project(projectId).grants[roleId] || {};
    return { tools: g.tools || [], domains: g.domains || [] };
  }
  addGrant(roleId, kind, value, projectId = this.activeId) {
    const g = (this.project(projectId).grants[roleId] ||= { tools: [], domains: [] });
    (g[kind] ||= []);
    if (!g[kind].includes(value)) g[kind].push(value);
    this.save();
  }
  removeGrant(roleId, kind, value, projectId = this.activeId) {
    const g = this.project(projectId).grants[roleId];
    if (!g || !g[kind]) return;
    g[kind] = g[kind].filter(v => v !== value);
    this.save();
  }
  allGrants(projectId = this.activeId) { return this.project(projectId).grants; }
}

// Same API as Config, pinned to one project. Pass this to anything that runs
// for a given project (crew engine, automations) so nothing can reach another
// project's access or grants by forgetting an argument.
class ProjectConfig {
  constructor(config, id) { this.config = config; this.id = id; this.dir = config.dir; this.file = config.file; }
  get data() { return this.config.data; }
  fullAutonomy() { return this.config.fullAutonomy(); }
  setFullAutonomy(on) { return this.config.setFullAutonomy(on); }
  listIntegrations() { return this.config.listIntegrations(this.id); }
  getIntegration(id) { return this.config.getIntegration(id); }
  upsertIntegration(input) { return this.config.upsertIntegration(input, this.id); }
  integrationsForRole(r) { return this.config.integrationsForRole(r, this.id); }
  roleAccess(r) { return this.config.roleAccess(r, this.id); }
  setRoleAccess(r, a) { return this.config.setRoleAccess(r, a, this.id); }
  grants(r) { return this.config.grants(r, this.id); }
  addGrant(r, k, v) { return this.config.addGrant(r, k, v, this.id); }
  removeGrant(r, k, v) { return this.config.removeGrant(r, k, v, this.id); }
  allGrants() { return this.config.allGrants(this.id); }
  scope(i) { return this.config.scope(i, this.id); }
  setScope(i, s) { return this.config.setScope(i, s, this.id); }
}

function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30); }

const within = (a, b) => {
  const f = p => (process.platform === 'win32' ? p.toLowerCase() : p);
  a = f(a); b = f(b);
  return a === b || a.startsWith(b + path.sep);
};
const realOr = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

// A linked folder must be an existing directory and must not be something
// so broad (/, your home folder) or sensitive that it defeats the sandbox.
// It also must not be solo-crew's own data folder (~/.solo-crew) or anything
// in or around it: linking it would let a role edit the brain directly and
// skip the private-list filter, changelog and undo.
function validateFolder(p, configDir, dataRoot) {
  if (typeof p !== 'string' || !p.trim()) throw new Error('folder path is required');
  const expanded = p.trim().replace(/^~(?=$|[/\\])/, os.homedir());
  if (!path.isAbsolute(expanded)) throw new Error(`"${p}" must be an absolute path`);
  let real;
  try { real = fs.realpathSync(expanded); } catch { throw new Error(`"${p}" does not exist`); }
  if (!fs.statSync(real).isDirectory()) throw new Error(`"${p}" is not a folder`);
  const home = fs.realpathSync(os.homedir());
  if (real === path.parse(real).root) throw new Error('Linking the whole disk is not allowed; pick a project folder');
  if (real === home) throw new Error('Linking your whole home folder is not allowed; pick a project folder');
  const sensitive = ['.ssh', '.aws', '.gnupg', '.config', '.kube', '.docker', 'Library/Keychains'].map(d => path.join(home, d));
  if (sensitive.some(s => within(real, s))) throw new Error('That folder holds credentials and cannot be linked');
  if (configDir) {
    const cd = realOr(configDir);
    if (within(real, cd) || within(cd, real)) throw new Error('That folder contains solo-crew\'s private config and cannot be linked');
  }
  const data = realOr(dataRoot || path.join(home, '.solo-crew'));
  if (within(real, data) || within(data, real)) throw new Error('That folder is solo-crew\'s own data (your brain and chats) and cannot be linked');
  return real;
}

const newToken = () => crypto.randomBytes(24).toString('base64url');

module.exports = { Config, ProjectConfig, INTEGRATION_TYPES, defaultConfigDir, validateFolder, newToken, LEGACY };
