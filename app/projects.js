// Projects: one solo-crew data root holds several projects plus a shared me/.
//
//   <dataRoot>/            (default ~/.solo-crew)
//     WHERE.md             generated map, plain English
//     me/founder.md        shared by every project (read-only for agents)
//     me/private.md        never-share list, enforced in every project
//     projects/<id>/       project.json + the brain for that project
//     .backup-YYYYMMDD/    copy of the old single-brain layout (migration)
//
// Nothing here ever lives inside a project repo (see SECURITY.md).
const fs = require('fs');
const os = require('os');
const path = require('path');

const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ME_FILES = ['founder.md', 'private.md'];
// Entries at the data root that are NOT part of a legacy brain.
const ROOT_RESERVED = new Set(['projects', 'me', 'WHERE.md']);

function defaultDataRoot() {
  const env = process.env.CREW_HOME || process.env.CREW_BRAIN_DIR;
  if (env) return path.resolve(env.replace(/^~(?=$|[/\\])/, os.homedir()));
  return path.join(os.homedir(), '.solo-crew');
}

function slug(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'project';
}

const inside = (p, root) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
const norm = p => {
  const r = path.resolve(p);
  try { return fs.realpathSync(r); } catch { return r; }
};
const caseFold = p => (process.platform === 'win32' ? p.toLowerCase() : p);

class Projects {
  constructor(dataRoot = defaultDataRoot()) {
    this.dataRoot = path.resolve(dataRoot);
    this.projectsDir = path.join(this.dataRoot, 'projects');
    this.meRoot = path.join(this.dataRoot, 'me');
  }

  root(id) {
    if (!ID_RE.test(String(id))) throw new Error('invalid project id');
    return path.join(this.projectsDir, id);
  }

  list({ includeArchived = false } = {}) {
    if (!fs.existsSync(this.projectsDir)) return [];
    const out = [];
    for (const e of fs.readdirSync(this.projectsDir, { withFileTypes: true })) {
      if (!e.isDirectory() || !ID_RE.test(e.name)) continue;
      const p = this.get(e.name);
      if (p && (includeArchived || !p.archived)) out.push(p);
    }
    return out.sort((a, b) => String(a.created).localeCompare(String(b.created)));
  }

  get(id) {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(this.root(id), 'project.json'), 'utf8'));
      return {
        id, name: meta.name || id, folders: meta.folders || [], color: meta.color || colorFor(id), created: meta.created || null, archived: Boolean(meta.archived),
        opened: meta.opened || null, hideRecent: Boolean(meta.hideRecent), placeholder: Boolean(meta.placeholder),
      };
    } catch { return null; }
  }

  save(p) {
    const file = path.join(this.root(p.id), 'project.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    const meta = { id: p.id, name: p.name, folders: p.folders || [], color: p.color, created: p.created, archived: Boolean(p.archived) };
    if (p.opened) meta.opened = p.opened;
    if (p.hideRecent) meta.hideRecent = true;
    if (p.placeholder) meta.placeholder = true;
    fs.writeFileSync(tmp, JSON.stringify(meta, null, 2));
    fs.renameSync(tmp, file);
  }

  // folders must already be validated (Config.validateFolder) by the caller.
  // placeholder = the automatic first project, replaced by the first folder opened.
  create({ name, id, folders = [], placeholder = false }) {
    const base = id && ID_RE.test(id) ? id : slug(name);
    let pid = base;
    for (let i = 2; fs.existsSync(path.join(this.projectsDir, pid)); i++) pid = `${base}-${i}`;
    const p = { id: pid, name: String(name || pid).slice(0, 60), folders: [...new Set(folders.map(norm))], color: colorFor(pid), created: new Date().toISOString(), archived: false, placeholder };
    this.save(p);
    this.writeWhere();
    return p;
  }

  update(id, patch) {
    const p = this.get(id);
    if (!p) throw new Error('unknown project');
    if (patch.name != null) p.name = String(patch.name).slice(0, 60);
    if (Array.isArray(patch.folders)) p.folders = [...new Set(patch.folders.map(norm))];
    if (patch.archived != null) p.archived = Boolean(patch.archived);
    if (patch.hideRecent != null) p.hideRecent = Boolean(patch.hideRecent);
    if (patch.placeholder != null) p.placeholder = Boolean(patch.placeholder);
    this.save(p);
    this.writeWhere();
    return p;
  }

  // Opening a project puts it back on top of Recent.
  touch(id) {
    const p = this.get(id);
    if (!p) return null;
    p.opened = new Date().toISOString();
    p.hideRecent = false;
    this.save(p);
    return p;
  }

  // Up to n projects, most recently opened first (archived and removed ones excluded).
  recent(n = 8) {
    return this.list().filter(p => !p.hideRecent)
      .sort((a, b) => String(b.opened || b.created).localeCompare(String(a.opened || a.created)))
      .slice(0, n);
  }

  // Which project a folder belongs to (archived ones included):
  //   exact    the folder is a project folder
  //   inside   the folder sits inside a project folder (deepest wins)
  //   contains the folder holds one or more project folders
  matchFolder(folder) {
    const target = caseFold(norm(folder));
    let exact = null, parent = null;
    const contains = [];
    for (const p of this.list({ includeArchived: true })) {
      for (const f of p.folders) {
        const root = caseFold(norm(f));
        if (root === target) exact = exact || p;
        else if (inside(target, root)) { if (!parent || root.length > parent.len) parent = { project: p, len: root.length }; }
        else if (inside(root, target) && !contains.some(c => c.id === p.id)) contains.push(p);
      }
    }
    if (exact) return { kind: 'exact', project: exact };
    if (parent) return { kind: 'inside', project: parent.project };
    if (contains.length) return { kind: 'contains', projects: contains };
    return { kind: 'none' };
  }

  // True while nobody has used the project: no chats and no brain changes
  // (the changelog has only its header). Only such a project may be deleted.
  isEmpty(id) {
    const r = this.root(id);
    const conv = path.join(r, 'conversations');
    const hasChats = fs.existsSync(conv) && fs.readdirSync(conv, { recursive: true }).some(f => String(f).endsWith('.json'));
    const cl = path.join(r, 'changelog.md');
    const changed = fs.existsSync(cl) && /^- /m.test(fs.readFileSync(cl, 'utf8'));
    return !hasChats && !changed;
  }

  // Deletes an EMPTY project (Undo after Open folder). Anything with data must be archived.
  remove(id) {
    if (!this.get(id)) throw new Error('unknown project');
    if (!this.isEmpty(id)) throw new Error('This project already has chats or notes. Archive it instead.');
    fs.rmSync(this.root(id), { recursive: true, force: true });
    this.writeWhere();
  }

  // Auto-select for `solo-crew <path>`: the project whose linked folder contains
  // the path. The deepest (most specific) folder wins. null = offer to create.
  forPath(launchPath) {
    if (!launchPath) return null;
    const target = caseFold(norm(launchPath));
    let best = null;
    for (const p of this.list()) {
      for (const f of p.folders) {
        const root = caseFold(norm(f));
        if (inside(target, root) && (!best || root.length > best.len)) best = { project: p, len: root.length };
      }
    }
    return best ? best.project : null;
  }

  // ---------------------------------------------------------------- WHERE.md
  writeWhere({ configFile } = {}) {
    const lines = [
      '# Where solo-crew keeps your stuff',
      '',
      '> Generated by solo-crew. Regenerated whenever projects change; edits are overwritten.',
      '',
      '| Location | What\'s inside | Agents can… | Back up / sync? |',
      '|---|---|---|---|',
      `| \`${configFile || '%APPDATA%\\solo-crew\\config.json (Linux/mac: ~/.config/solo-crew/config.json)'}\` | API keys, access rules | never read | Back up, but **never sync or share** (it holds keys) |`,
      `| \`${this.meRoot}\` | Your profile (founder.md) and never-share list (private.md), shared by every project | read only | Yes, privately |`,
    ];
    for (const p of this.list({ includeArchived: true })) {
      const r = this.root(p.id);
      lines.push(`| \`${r}\` | ${p.name}${p.archived ? ' (archived)' : ''}: brain, chats, files | read; write only via memory tools | Yes, privately. Never commit |`);
      lines.push(`| \`${path.join(r, 'files')}\` | Drafts agents made (one folder per role) | that role writes freely | Yes |`);
      lines.push(`| \`${path.join(r, '.history')}\` | Undo copies | never | Yes |`);
      for (const f of p.folders) lines.push(`| \`${f}\` | Linked folder of ${p.name} (your code) | as set per project | Your repo |`);
    }
    lines.push('', 'Nothing from solo-crew is ever written inside your project folders or repos.', '');
    fs.mkdirSync(this.dataRoot, { recursive: true });
    fs.writeFileSync(path.join(this.dataRoot, 'WHERE.md'), lines.join('\n'));
  }

  // Short console summary for startup.
  summary({ configFile, active } = {}) {
    const ps = this.list();
    return [
      `  Secrets   ${configFile || '(config dir)'}  (never synced, agents never read)`,
      `  You       ${this.meRoot}  (founder.md, private.md)`,
      `  Projects  ${this.projectsDir}  (${ps.length}: ${ps.map(p => p.id).join(', ') || 'none'})`,
      `  Active    ${active ? `${active}  →  ${this.root(active)}` : 'none'}`,
      `  Map       ${path.join(this.dataRoot, 'WHERE.md')}`,
    ].join('\n');
  }
}

const COLORS = ['#e4572e', '#29335c', '#f3a712', '#a8c686', '#669bbc', '#8e44ad', '#16a085', '#d35400'];
function colorFor(id) { let h = 0; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return COLORS[h % COLORS.length]; }

// ------------------------------------------------------------------ migration
// Old layout: the brain sat directly in <dataRoot> (company.md, facts.md, roles/,
// private.md, …). New layout: see top of file.
//
// Safety: (1) full backup first; (2) the new project is built in a staging
// folder by COPYING; (3) only after it is complete is it renamed into place and
// the legacy entries removed from the root. Any failure before step 3 leaves
// the old layout untouched. Running it again is a no-op (or finishes cleanup).
//
// opts: { config, now, log, failAt } (failAt is for tests: 'copy' | 'me' | 'config')
function needsMigration(dataRoot) {
  return fs.existsSync(path.join(dataRoot, 'company.md'));
}

function migrate(dataRoot, opts = {}) {
  const root = path.resolve(dataRoot);
  const log = opts.log || (() => {});
  const now = opts.now || new Date();
  if (!needsMigration(root)) return { migrated: false, reason: 'already on the new layout' };

  const company = fs.readFileSync(path.join(root, 'company.md'), 'utf8');
  const id = slug(projectNameFrom(company) || 'my-company');
  const projects = new Projects(root);
  const target = projects.root(id);
  const legacy = fs.readdirSync(root).filter(n => !ROOT_RESERVED.has(n) && !n.startsWith('.backup-') && !n.startsWith('.staging-'));

  // A previous run completed the copy but crashed during cleanup: just finish.
  if (fs.existsSync(path.join(target, 'project.json')) && fs.existsSync(path.join(target, 'company.md'))) {
    if (opts.config && !opts.config.data.projects?.[id]) {
      opts.config.data = planConfig(opts.config.data, id, reposIn(company));
      opts.config.save();
    }
    cleanup(root, legacy);
    log(`migration: finished cleanup for ${id}`);
    return { migrated: true, id, resumed: true };
  }

  // 1. backup
  const stamp = now.toISOString().slice(0, 10).replace(/-/g, '');
  let backup = path.join(root, `.backup-${stamp}`);
  for (let i = 2; fs.existsSync(backup); i++) backup = path.join(root, `.backup-${stamp}-${i}`);
  fs.mkdirSync(backup);
  for (const n of legacy) fs.cpSync(path.join(root, n), path.join(backup, n), { recursive: true });
  log(`migration: backup at ${backup}`);

  // 2. stage
  const staging = path.join(root, `.staging-${id}`);
  fs.rmSync(staging, { recursive: true, force: true });
  try {
    fs.mkdirSync(staging);
    for (const n of legacy) {
      if (n === 'private.md') continue;
      fs.cpSync(path.join(root, n), path.join(staging, n), { recursive: true });
    }
    if (opts.failAt === 'copy') throw new Error('injected failure (copy)');
    const meta = { id, name: projectNameFrom(company) || id, folders: [], color: colorFor(id), created: now.toISOString(), archived: false };
    fs.writeFileSync(path.join(staging, 'project.json'), JSON.stringify(meta, null, 2));
    const line = `- ${now.toISOString()} [solo-crew] migrated the single brain into projects/${id}/ (backup: ${path.basename(backup)})`;
    const cl = path.join(staging, 'changelog.md');
    fs.appendFileSync(cl, (fs.existsSync(cl) && !fs.readFileSync(cl, 'utf8').endsWith('\n') ? '\n' : '') + line + '\n');

    // me/: written to a staging me too, so a failure leaves no half-built me/.
    const meStaging = path.join(staging, '.me');
    fs.mkdirSync(meStaging);
    if (fs.existsSync(path.join(root, 'private.md'))) fs.copyFileSync(path.join(root, 'private.md'), path.join(meStaging, 'private.md'));
    const founder = founderSection(company);
    if (founder) fs.writeFileSync(path.join(meStaging, 'founder.md'), `# Founder\n\n> Copied from ${id}/company.md on migration. Shared by every project.\n\n${founder}\n`);
    if (opts.failAt === 'me') throw new Error('injected failure (me)');

    // config (in memory first; saved only when everything else is ready)
    let cfgPlan = null;
    if (opts.config) cfgPlan = planConfig(opts.config.data, id, reposIn(company));
    if (opts.failAt === 'config') throw new Error('injected failure (config)');

    // 3. commit: me/, project folder, config, then remove legacy entries.
    fs.mkdirSync(projects.meRoot, { recursive: true });
    for (const f of fs.readdirSync(meStaging)) {
      const dest = path.join(projects.meRoot, f);
      if (!fs.existsSync(dest)) fs.renameSync(path.join(meStaging, f), dest);
    }
    fs.rmSync(meStaging, { recursive: true, force: true });
    fs.mkdirSync(projects.projectsDir, { recursive: true });
    fs.renameSync(staging, target);
    if (cfgPlan) {
      const bak = `${opts.config.file}.bak-${stamp}`;
      if (fs.existsSync(opts.config.file) && !fs.existsSync(bak)) fs.copyFileSync(opts.config.file, bak);
      opts.config.data = cfgPlan;
      opts.config.save();
    }
  } catch (e) {
    fs.rmSync(staging, { recursive: true, force: true });
    log(`migration failed, old layout untouched: ${e.message}`);
    throw e;
  }
  cleanup(root, legacy);
  projects.writeWhere({ configFile: opts.config?.file });
  log(`migration: moved brain to ${target}`);
  return { migrated: true, id, backup, githubRepos: reposIn(company) };
}

// company.md goes last: it is the "still needs migrating" marker, so a crash
// halfway through cleanup is finished on the next launch.
function cleanup(root, legacy) {
  const ordered = [...legacy.filter(n => n !== 'company.md'), ...legacy.filter(n => n === 'company.md')];
  for (const n of ordered) fs.rmSync(path.join(root, n), { recursive: true, force: true });
}

function projectNameFrom(company) {
  const m = company.match(/\*\*Name:\*\*\s*([^\n(]+)/);
  const name = m && m[1].trim();
  return name && !/TODO/i.test(name) ? name : null;
}

function founderSection(company) {
  const m = company.match(/^## The founder\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m);
  return m ? `## The founder\n${m[1].trimEnd()}` : null;
}

function reposIn(text) {
  const out = new Set();
  for (const m of String(text).matchAll(/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?=[)\s/#?,`]|\.git\b|$)/g)) out.add(`${m[1]}/${m[2]}`);
  return [...out];
}

// Config.load() already lifts an old config (top-level access/grants, roles on
// each integration) into projects._legacy. Here it gets its real id and a
// GitHub allowlist guessed from the brain, marked unconfirmed so the UI asks.
function planConfig(data, id, repos) {
  const next = structuredClone(data);
  next.projects ||= {};
  if (next.projects._legacy && !next.projects[id]) next.projects[id] = next.projects._legacy;
  delete next.projects._legacy;
  const proj = (next.projects[id] ||= { integrations: {}, access: {}, grants: {}, scope: {} });
  proj.scope ||= {};
  for (const [iid, it] of Object.entries(next.integrations || {})) {
    if (it.type === 'github' && !proj.scope[iid]) proj.scope[iid] = { repos, confirmed: false };
  }
  if (!next.activeProject || next.activeProject === '_legacy') next.activeProject = id;
  return next;
}

module.exports = { Projects, norm, migrate, needsMigration, defaultDataRoot, slug, reposIn, founderSection, ME_FILES, ID_RE };
