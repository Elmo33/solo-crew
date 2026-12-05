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
const { loadRoles, Crew } = require('./agents');
const { createProvider } = require('./providers');
const { Config, INTEGRATION_TYPES, newToken } = require('./config');
const { Approvals } = require('./approvals');
const { testVercel } = require('./vercel-tools');
const attachments = require('./attachments');

const HOME = path.resolve((process.env.CREW_HOME || path.join(os.homedir(), '.solo-crew')).replace(/^~(?=$|[/\\])/, os.homedir()));
const PORT = Number(process.env.CREW_PORT || 4747);
const HOST = process.env.CREW_HOST || '127.0.0.1';

const brain = new Brain(HOME, path.join(ROOT, 'templates', 'company'));
const seeded = brain.seed();
const roles = loadRoles(path.join(ROOT, 'agents'));
const config = new Config();
const approvals = new Approvals();

// Engine: 'agent' (Claude Agent SDK: files, commands, integrations) is the
// default for Claude. 'api' is the plain chat engine for other providers.
const providerKind = (process.env.CREW_PROVIDER || (process.env.OPENAI_API_KEY && !process.env.ANTHROPIC_API_KEY ? 'openai' : 'anthropic')).toLowerCase();
const ENGINE = (process.env.CREW_ENGINE || (providerKind === 'anthropic' ? 'agent' : 'api')).toLowerCase();
let provider, crew;
if (ENGINE === 'agent') {
  const { AgentCrew } = require('./engine-agent');
  crew = new AgentCrew({ roles, brain, config, approvals, model: process.env.CREW_MODEL || undefined });
  provider = {
    name: 'claude-agent', model: process.env.CREW_MODEL || 'Claude Code default', configured: true,
    auth: process.env.ANTHROPIC_API_KEY ? 'API key' : 'your Claude login (run `claude` → /login once)',
  };
} else {
  provider = createProvider({ ...process.env, CREW_PROVIDER: providerKind });
  crew = new Crew({ roles, brain, provider });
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
    messages: brain.loadConversation(r.id).messages.length,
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

    if (p === '/api/config' && req.method === 'GET') {
      return send(res, 200, {
        engine: ENGINE, provider: provider.name, model: provider.model, configured: provider.configured,
        missing: provider.configured ? null : provider.missing, auth: provider.auth || null,
        brain: HOME, configDir: config.dir, unfilled: brain.isUnfilled(),
      });
    }

    // ---- integrations & access (agent engine)
    if (p === '/api/integrations' && req.method === 'GET') {
      const types = Object.fromEntries(Object.entries(INTEGRATION_TYPES).map(([k, v]) => [k, { ...v }]));
      const access = Object.fromEntries(Object.keys(roles).map(r => [r, config.roleAccess(r)]));
      return send(res, 200, { engine: ENGINE, types, integrations: config.listIntegrations(), access, grants: config.allGrants(), roles: Object.keys(roles) });
    }
    if (p === '/api/integrations' && req.method === 'POST') {
      const body = await readBody(req);
      for (const r of body.roles || []) if (!roles[r]) return send(res, 400, { error: `unknown role ${r}` });
      const id = config.upsertIntegration(body);
      return send(res, 200, { ok: true, id });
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
      return send(res, 200, config.setRoleAccess(m[1], await readBody(req)));
    }
    if ((m = p.match(/^\/api\/grants\/([a-z-]+)$/)) && req.method === 'DELETE') {
      const { kind, value } = await readBody(req);
      if (!['tools', 'domains'].includes(kind)) return send(res, 400, { error: 'bad kind' });
      config.removeGrant(m[1], kind, String(value));
      return send(res, 200, { ok: true });
    }
    if (p === '/api/approvals' && req.method === 'GET') return send(res, 200, approvals.list());
    if ((m = p.match(/^\/api\/approvals\/([A-Za-z0-9_-]+)$/)) && req.method === 'POST') {
      const { decision } = await readBody(req);
      return send(res, approvals.answer(m[1], decision) ? 200 : 404, { ok: true });
    }
    if (p === '/api/roles' && req.method === 'GET') return send(res, 200, roleList());

    if ((m = p.match(/^\/api\/conversations\/([a-z-]+)$/))) {
      if (!roles[m[1]]) return send(res, 404, { error: 'unknown role' });
      if (req.method === 'GET') return send(res, 200, brain.loadConversation(m[1]));
      if (req.method === 'DELETE') { brain.clearConversation(m[1]); return send(res, 200, { ok: true }); }
    }

    if ((m = p.match(/^\/api\/chat\/([a-z-]+)\/stop$/)) && req.method === 'POST') {
      if (!roles[m[1]]) return send(res, 404, { error: 'unknown role' });
      return send(res, 200, { stopped: Boolean(crew.stop?.(m[1])) });
    }
    if ((m = p.match(/^\/api\/chat\/([a-z-]+)$/)) && req.method === 'POST') {
      const roleId = m[1];
      if (!roles[roleId]) return send(res, 404, { error: 'unknown role' });
      if (!provider.configured) return send(res, 400, { error: `No API key: set ${provider.missing} in .env and restart.` });
      const { text, attachments: attachList } = await readBody(req);
      const files = attachments.resolveAttachments(brain, roleId, attachList);
      if ((!text || !String(text).trim()) && !files.length) return send(res, 400, { error: 'empty message' });

      // Server-sent events: progress (consults, handoffs, memory) then the final reply.
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      const emit = ev => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(ev)}\n\n`); };
      const ping = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 15000);
      // If the browser disconnects (Stop button, tab closed), cancel the AI calls.
      const ac = new AbortController();
      res.on('close', () => { if (!res.writableFinished) ac.abort(); });
      try {
        attachments.noteUploads(brain, roleId, files, text);
        await crew.chat(roleId, String(text || '').trim(), emit, ac.signal, files);
      } catch (e) {
        emit({ type: 'error', error: ac.signal.aborted ? 'Stopped.' : e.message });
      } finally {
        clearInterval(ping);
        res.end();
      }
      return;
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

    if (p === '/api/brain' && req.method === 'GET') return send(res, 200, { root: HOME, files: brain.list() });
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

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`\n  solo-crew  →  http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
    console.log(`  engine     ${ENGINE === 'agent' ? `Claude Agent SDK (auth: ${provider.auth})` : `${provider.name} (${provider.model})`}${provider.configured ? '' : `  ⚠ set ${provider.missing} in .env`}`);
    console.log(`  config     ${config.dir}  (integrations & permissions, private)`);
    console.log(`  brain      ${HOME}${seeded ? `  (${seeded} new file(s) created)` : ''}\n`);
  });
}

module.exports = { server, crew, brain, roles, config, approvals, API_TOKEN };
