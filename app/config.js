// Private configuration: integration credentials, per-role access, and
// standing approvals. Lives OUTSIDE the company brain (which may be synced or
// shared) in ~/.config/solo-crew/config.json with 0600 permissions.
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
    supportsReadonly: true,
  },
  neon: {
    label: 'Neon', icon: '🟢', secretLabel: 'Neon API key',
    help: 'Create one in Neon Console → Account settings → API keys. An organization key limits access to that org.',
    supportsReadonly: true,
  },
  vercel: {
    label: 'Vercel', icon: '▲', secretLabel: 'Vercel access token',
    help: "Create one at vercel.com/account/tokens, scoped to your team. solo-crew uses it read-only (projects, deployments, build logs). Vercel's own MCP server only works with approved apps, so this uses Vercel's REST API directly.",
    fields: [{ key: 'teamId', label: 'Team ID (optional)' }],
    supportsReadonly: false, alwaysReadonly: true,
  },
  metricool: {
    label: 'Metricool', icon: '📅', secretLabel: 'Metricool API key',
    help: 'Social media: analytics, scheduling posts, competitors. Find the key in Metricool → Account settings → API. Key access requires Metricool\'s Advanced plan. Scheduling or publishing a post always asks you first.',
    supportsReadonly: false,
  },
  resend: {
    label: 'Resend', icon: '✉️', secretLabel: 'Resend API key (re_…)',
    help: 'Email: domains, contacts, broadcasts, sent emails. Create a key at resend.com/api-keys. A "Sending access" key limited to your domain is safest. Sending any email always asks you first.',
    supportsReadonly: false,
  },
  mcp: {
    label: 'Custom MCP server', icon: '🔌', secretLabel: 'Bearer token (optional)',
    help: 'Any remote MCP server over HTTPS. The token is sent as "Authorization: Bearer …".',
    fields: [{ key: 'url', label: 'Server URL (https://…)' }, { key: 'headerName', label: 'Auth header name (optional, default: Authorization: Bearer)' }],
    supportsReadonly: false,
  },
};

const RESERVED = new Set(['crew', 'vercel-builtin', 'vercel_builtin']);
const EMPTY = { integrations: {}, access: {}, grants: {} };

class Config {
  constructor(dir = defaultConfigDir()) {
    this.dir = dir;
    this.file = path.join(dir, 'config.json');
    this.data = this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return { ...structuredClone(EMPTY), ...raw };
    } catch (e) {
      if (e.code !== 'ENOENT') console.warn(`  ⚠ could not read ${this.file}: ${e.message}`);
      return structuredClone(EMPTY);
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

  // ---------------------------------------------------------- integrations
  listIntegrations() {
    // Never return secrets: only a masked hint.
    return Object.entries(this.data.integrations).map(([id, it]) => ({
      id, type: it.type, name: it.name, readonly: Boolean(it.readonly),
      url: it.url, teamId: it.teamId, headerName: it.headerName, roles: it.roles || [],
      secretHint: it.secret ? `••••${String(it.secret).slice(-4)}` : null,
      icon: INTEGRATION_TYPES[it.type]?.icon || '🔌',
      label: INTEGRATION_TYPES[it.type]?.label || it.type,
    }));
  }

  getIntegration(id) { return this.data.integrations[id] || null; }

  upsertIntegration(input) {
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
    if (Array.isArray(input.roles)) it.roles = input.roles.map(String);
    else it.roles = it.roles || [];
    this.data.integrations[id] = it;
    this.save();
    return id;
  }

  removeIntegration(id) {
    delete this.data.integrations[id];
    for (const g of Object.values(this.data.grants)) g.tools = (g.tools || []).filter(t => !t.startsWith(`mcp__${id}__`));
    this.save();
  }

  integrationsForRole(roleId) {
    return Object.entries(this.data.integrations)
      .filter(([, it]) => (it.roles || []).includes(roleId))
      .map(([id, it]) => ({ id, ...it }));
  }

  // ---------------------------------------------------------------- access
  // access[role] = { folders: [{ path, write }], commands: bool }
  roleAccess(roleId) {
    const a = this.data.access[roleId] || {};
    return { folders: (a.folders || []).map(f => ({ path: f.path, write: Boolean(f.write) })), commands: Boolean(a.commands) };
  }

  setRoleAccess(roleId, { folders, commands }) {
    const clean = [];
    for (const f of folders || []) {
      const p = validateFolder(f.path, this.dir);
      if (!clean.some(c => c.path === p)) clean.push({ path: p, write: Boolean(f.write) });
    }
    this.data.access[roleId] = { folders: clean, commands: Boolean(commands) };
    this.save();
    return this.roleAccess(roleId);
  }

  // ---------------------------------------------------------------- grants
  // "Always allow" decisions, per role.
  grants(roleId) {
    const g = this.data.grants[roleId] || {};
    return { tools: g.tools || [], domains: g.domains || [] };
  }
  addGrant(roleId, kind, value) {
    const g = (this.data.grants[roleId] ||= { tools: [], domains: [] });
    (g[kind] ||= []);
    if (!g[kind].includes(value)) g[kind].push(value);
    this.save();
  }
  removeGrant(roleId, kind, value) {
    const g = this.data.grants[roleId];
    if (!g || !g[kind]) return;
    g[kind] = g[kind].filter(v => v !== value);
    this.save();
  }
  allGrants() { return this.data.grants; }
}

function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30); }

// A linked folder must be an existing directory and must not be something
// so broad (/, your home folder) or sensitive that it defeats the sandbox.
function validateFolder(p, configDir) {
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
  if (sensitive.some(s => real === s || real.startsWith(s + path.sep))) throw new Error('That folder holds credentials and cannot be linked');
  if (configDir && (real === configDir || real.startsWith(configDir + path.sep) || configDir.startsWith(real + path.sep))) {
    throw new Error('That folder contains solo-crew\'s private config and cannot be linked');
  }
  return real;
}

const newToken = () => crypto.randomBytes(24).toString('base64url');

module.exports = { Config, INTEGRATION_TYPES, defaultConfigDir, validateFolder, newToken };
