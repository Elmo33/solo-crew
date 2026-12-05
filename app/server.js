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

const { Brain } = require('./brain');
const { loadRoles, Crew } = require('./agents');
const { createProvider } = require('./providers');

const HOME = path.resolve((process.env.CREW_HOME || path.join(os.homedir(), '.solo-crew')).replace(/^~(?=$|[/\\])/, os.homedir()));
const PORT = Number(process.env.CREW_PORT || 4747);
const HOST = process.env.CREW_HOST || '127.0.0.1';

const brain = new Brain(HOME, path.join(ROOT, 'templates', 'company'));
const seeded = brain.seed();
const roles = loadRoles(path.join(ROOT, 'agents'));
const provider = createProvider();
const crew = new Crew({ roles, brain, provider });

// ---- helpers
function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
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

function serveStatic(req, res, pathname) {
  const pub = path.join(__dirname, 'public');
  const file = path.resolve(pub, '.' + (pathname === '/' ? '/index.html' : pathname));
  if (!file.startsWith(pub + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, { error: 'not found' });
  send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
}

function roleList() {
  return Object.values(roles).map(r => ({
    id: r.id, title: r.title, icon: r.icon, group: r.group, tagline: r.tagline,
    inbox: brain.openInboxCount(r.id),
    messages: brain.loadConversation(r.id).messages.length,
  }));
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
  try {
    if (!hostAllowed(req)) return send(res, 403, { error: 'host not allowed' });
    if (!p.startsWith('/api/')) return serveStatic(req, res, p);
    if (req.method !== 'GET' && !sameOrigin(req)) return send(res, 403, { error: 'cross-origin request refused' });

    if (p === '/api/config' && req.method === 'GET') {
      return send(res, 200, {
        provider: provider.name, model: provider.model, configured: provider.configured,
        missing: provider.configured ? null : provider.missing,
        brain: HOME, unfilled: brain.isUnfilled(),
      });
    }
    if (p === '/api/roles' && req.method === 'GET') return send(res, 200, roleList());

    let m;
    if ((m = p.match(/^\/api\/conversations\/([a-z-]+)$/))) {
      if (!roles[m[1]]) return send(res, 404, { error: 'unknown role' });
      if (req.method === 'GET') return send(res, 200, brain.loadConversation(m[1]));
      if (req.method === 'DELETE') { brain.clearConversation(m[1]); return send(res, 200, { ok: true }); }
    }

    if ((m = p.match(/^\/api\/chat\/([a-z-]+)$/)) && req.method === 'POST') {
      const roleId = m[1];
      if (!roles[roleId]) return send(res, 404, { error: 'unknown role' });
      if (!provider.configured) return send(res, 400, { error: `No API key: set ${provider.missing} in .env and restart.` });
      const { text } = await readBody(req);
      if (!text || !String(text).trim()) return send(res, 400, { error: 'empty message' });

      // Server-sent events: progress (consults, handoffs, memory) then the final reply.
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      const emit = ev => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(ev)}\n\n`); };
      const ping = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 15000);
      // If the browser disconnects (Stop button, tab closed), cancel the AI calls.
      const ac = new AbortController();
      res.on('close', () => { if (!res.writableFinished) ac.abort(); });
      try {
        await crew.chat(roleId, String(text).trim(), emit, ac.signal);
      } catch (e) {
        emit({ type: 'error', error: ac.signal.aborted ? 'Stopped.' : e.message });
      } finally {
        clearInterval(ping);
        res.end();
      }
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
    if (!res.headersSent) send(res, 400, { error: e.message });
    else res.end();
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`\n  solo-crew  →  http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
    console.log(`  provider   ${provider.name} (${provider.model})${provider.configured ? '' : `  ⚠ set ${provider.missing} in .env`}`);
    console.log(`  brain      ${HOME}${seeded ? `  (${seeded} new file(s) created)` : ''}\n`);
  });
}

module.exports = { server, crew, brain, roles };
