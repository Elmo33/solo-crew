// The company brain: a folder of markdown files shared by every agent of ONE
// project (~/.solo-crew/projects/<id>). founder.md and private.md live in the
// shared ~/.solo-crew/me/ and are served transparently, so every project uses
// the same never-share list.
const fs = require('fs');
const path = require('path');

const ME_FILES = new Set(['private.md', 'founder.md']);

class Brain {
  // root   = ~/.solo-crew/projects/<id>
  // meRoot = ~/.solo-crew/me (optional; without it private.md stays in root, as before)
  constructor(root, templatesDir, { meRoot = null, project = null } = {}) {
    this.root = path.resolve(root);
    this.templatesDir = templatesDir;
    this.meRoot = meRoot ? path.resolve(meRoot) : null;
    this.project = project; // { id, name }
  }

  // Copy any template files that don't exist yet. Never overwrites.
  seed() {
    let created = 0;
    const walk = dir => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const src = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(src); continue; }
        const rel = path.relative(this.templatesDir, src);
        const dest = this.resolve(rel); // private.md / founder.md land in me/
        if (!fs.existsSync(dest)) {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(src, dest);
          created++;
        }
      }
    };
    fs.mkdirSync(this.root, { recursive: true });
    walk(this.templatesDir);
    return created;
  }

  // Resolve a brain-relative path, refusing anything that escapes this
  // project's folder (other projects included). private.md and founder.md
  // (or me/private.md, me/founder.md) map to the shared me/ folder.
  resolve(rel) {
    if (typeof rel !== 'string' || !rel.trim()) throw new Error('path is required');
    const clean = rel.replace(/^[/\\]+/, '');
    if (this.meRoot) {
      const me = clean.replace(/^me[/\\]/, '');
      if (ME_FILES.has(me)) return path.join(this.meRoot, me);
    }
    const full = path.resolve(this.root, clean);
    if (full !== this.root && !full.startsWith(this.root + path.sep)) throw new Error('path is outside the company brain');
    return full;
  }

  diskPath(rel) { return this.resolve(rel); } // for "hover shows the full path"

  read(rel, fallback = '') {
    try { return fs.readFileSync(this.resolve(rel), 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') return fallback;
      throw e;
    }
  }

  write(rel, content) {
    const full = this.resolve(rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const tmp = full + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, full); // atomic replace
  }

  append(rel, line) {
    const cur = this.read(rel);
    this.write(rel, cur + (cur && !cur.endsWith('\n') ? '\n' : '') + line + '\n');
  }

  tail(rel, lines) {
    return this.read(rel).split('\n').slice(-lines).join('\n');
  }

  // Markdown files only, for the UI file list.
  list() {
    const out = [];
    const walk = dir => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (!(dir === this.root && ['conversations', 'files', '.history'].includes(entry.name))) walk(full); }
        else if (entry.name.endsWith('.md')) out.push(path.relative(this.root, full).split(path.sep).join('/'));
      }
    };
    walk(this.root);
    if (this.meRoot) {
      for (const f of ME_FILES) {
        const i = out.indexOf(f);
        if (i >= 0) out.splice(i, 1);
        if (fs.existsSync(path.join(this.meRoot, f))) out.push(`me/${f}`);
      }
    }
    return out.sort();
  }

  openInboxCount(role) {
    return (this.read(`inbox/${role}.md`).match(/^\s*- \[ \]/gm) || []).length;
  }

  // Open tasks of a role's inbox, parsed: { raw, date, from, text }. `raw` is
  // the exact line, used to close it. Older doubled prefixes are hidden.
  inboxItems(role) {
    return this.read(`inbox/${role}.md`).split('\n').filter(l => /^\s*- \[ \]/.test(l)).map(raw => {
      let text = raw.replace(/^\s*- \[ \]\s*/, '');
      const m = text.match(/^(\d{4}-\d{2}-\d{2})\s+from\s+([a-z][a-z-]*):\s*/i);
      if (m) text = text.slice(m[0].length);
      while (m && text.startsWith(`${m[1]} from ${m[2]}:`)) text = text.slice(`${m[1]} from ${m[2]}:`.length).trim();
      return { raw, date: m ? m[1] : null, from: m ? m[2] : null, text };
    });
  }

  isUnfilled() {
    const c = this.read('company.md');
    return !c || (c.match(/TODO/g) || []).length > 10;
  }

  // ---- conversations
  // Each specialist has several chats ("threads"). The first one lives where
  // it always did (conversations/<role>.json, id "main"); the others are
  // conversations/<role>/<id>.json. "consults" holds questions from colleagues.
  convPath(role, thread = 'main') {
    if (!/^[a-z-]+$/.test(role)) throw new Error('invalid role');
    if (!/^[a-z0-9-]{1,40}$/.test(thread)) throw new Error('invalid chat id');
    return thread === 'main' ? `conversations/${role}.json` : `conversations/${role}/${thread}.json`;
  }
  loadConversation(role, thread = 'main') {
    const rel = this.convPath(role, thread);
    const raw = this.read(rel, '');
    if (!raw) return { messages: [] };
    try {
      const convo = JSON.parse(raw);
      if (!Array.isArray(convo.messages)) convo.messages = [];
      return convo;
    } catch {
      // Never let the next save overwrite an unreadable chat: keep a copy.
      try {
        const stamp = Math.floor(fs.statSync(this.resolve(rel)).mtimeMs);
        const bak = this.resolve(`conversations/corrupt/${role}-${thread}-${stamp}.json`);
        if (!fs.existsSync(bak)) { fs.mkdirSync(path.dirname(bak), { recursive: true }); fs.writeFileSync(bak, raw); }
      } catch { /* best effort */ }
      return { messages: [], corrupt: true };
    }
  }
  saveConversation(role, convo, thread = 'main') {
    this.write(this.convPath(role, thread), JSON.stringify(convo, null, 2));
  }
  // Save the founder's message the moment it is sent (pending: true), so a
  // chat is never empty, and never hidden from the list, while a long run
  // works, and the message survives a restart. Returns the message id.
  startTurn(role, thread, msg) {
    const convo = this.loadConversation(role, thread);
    const ts = new Date().toISOString();
    const id = `u-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    convo.messages.push({ ...msg, role: 'user', id, pending: true, ts });
    convo.updated = ts;
    this.saveConversation(role, convo, thread);
    return id;
  }
  // Settle a started turn: the user message drops `pending` (plus userPatch,
  // e.g. { stopped: true }), then `add` is appended. Re-reads the file first,
  // so writes made during the run are kept. If `id` is gone (or not given),
  // `fallbackUser` is appended in its place. Returns false if `id` was gone.
  finishTurn(role, thread, id, { userPatch = {}, add = [], patch = {}, fallbackUser = null } = {}) {
    const convo = this.loadConversation(role, thread);
    const ts = new Date().toISOString();
    const i = id ? convo.messages.findIndex(m => m.id === id) : -1;
    if (i >= 0) { const { pending, ...rest } = convo.messages[i]; convo.messages[i] = { ...rest, ...userPatch }; } // eslint-disable-line no-unused-vars
    else if (fallbackUser) convo.messages.push({ ...fallbackUser, role: 'user', ...userPatch, ts });
    for (const m of add) convo.messages.push({ ...m, ts });
    Object.assign(convo, patch, { updated: ts });
    this.saveConversation(role, convo, thread);
    return i >= 0;
  }
  threadExists(role, thread) {
    return fs.existsSync(this.resolve(this.convPath(role, thread)));
  }
  listThreads(role) {
    const out = [];
    const add = (id, convo, file) => {
      const msgs = convo.messages || [];
      const firstUser = msgs.find(m => m.role === 'user' && !m.via);
      const title = convo.corrupt ? 'Unreadable chat (a copy is in conversations/corrupt)'
        : convo.title || (id === 'consults' ? 'Questions from colleagues'
          : firstUser ? titleFrom(firstUser.text) : id === 'main' ? 'First chat' : 'New chat');
      let updated = convo.updated || msgs.at(-1)?.ts || convo.created;
      if (!updated) { try { updated = fs.statSync(file).mtime.toISOString(); } catch { updated = new Date(0).toISOString(); } }
      out.push({ id, title, updated, created: convo.created || msgs[0]?.ts || updated, messages: convo.corrupt ? 1 : msgs.length,
        ...(convo.routeKey ? { routeKey: convo.routeKey } : {}) });
    };
    const mainFile = this.resolve(this.convPath(role, 'main'));
    if (fs.existsSync(mainFile)) add('main', this.loadConversation(role, 'main'), mainFile);
    const dir = this.resolve(`conversations/${role}`);
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
        const id = f.slice(0, -5);
        if (!/^[a-z0-9-]{1,40}$/.test(id)) continue;
        add(id, this.loadConversation(role, id), path.join(dir, f));
      }
    }
    return out.sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  }
  // routeKey: set when a hand-off created the chat, so "Open X's chat" on the
  // hand-off card opens this exact chat.
  createThread(role, title = '', { routeKey = '' } = {}) {
    const id = `c-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const now = new Date().toISOString();
    const key = String(routeKey || '').replace(/[^a-z0-9-]/gi, '').slice(0, 40);
    this.saveConversation(role, { title: String(title).slice(0, 80), created: now, updated: now, messages: [], ...(key ? { routeKey: key } : {}) }, id);
    return id;
  }
  renameThread(role, thread, title) {
    const convo = this.loadConversation(role, thread);
    convo.title = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    this.saveConversation(role, convo, thread);
  }
  // Moves a chat to conversations/archive/<role>/<id>.json (never deletes),
  // so it can be restored. Returns the archive id (usually the chat id).
  archiveThread(role, thread) {
    const full = this.resolve(this.convPath(role, thread));
    if (!fs.existsSync(full)) return null;
    const convo = this.loadConversation(role, thread);
    let id = thread;
    if (fs.existsSync(this.resolve(`conversations/archive/${role}/${id}.json`))) id = `a-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    this.write(`conversations/archive/${role}/${id}.json`, JSON.stringify({ ...convo, originalId: thread, archivedAt: new Date().toISOString() }, null, 2));
    fs.unlinkSync(full);
    return id;
  }
  listArchived(role) {
    if (!/^[a-z-]+$/.test(role)) throw new Error('invalid role');
    const dir = this.resolve(`conversations/archive/${role}`);
    if (!fs.existsSync(dir)) return [];
    const out = [];
    for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
      const id = f.slice(0, -5);
      if (!/^[a-z0-9-]{1,40}$/.test(id)) continue;
      let convo;
      try { convo = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
      const msgs = convo.messages || [];
      const firstUser = msgs.find(m => m.role === 'user' && !m.via);
      out.push({ id, title: convo.title || (firstUser ? titleFrom(firstUser.text) : 'New chat'), archivedAt: convo.archivedAt || null, messages: msgs.length });
    }
    return out.sort((a, b) => String(b.archivedAt).localeCompare(String(a.archivedAt)));
  }
  // Puts an archived chat back. Keeps its old id unless that is taken now.
  // Returns the live chat id, or null if there is no such archived chat.
  restoreThread(role, id) {
    if (!/^[a-z-]+$/.test(role) || !/^[a-z0-9-]{1,40}$/.test(id)) throw new Error('invalid chat id');
    const rel = `conversations/archive/${role}/${id}.json`;
    const src = this.resolve(rel);
    if (!fs.existsSync(src)) return null;
    const { originalId, archivedAt, ...convo } = JSON.parse(fs.readFileSync(src, 'utf8')); // eslint-disable-line no-unused-vars
    let target = originalId && /^[a-z0-9-]{1,40}$/.test(originalId) ? originalId : id;
    if (this.threadExists(role, target)) target = id !== target && !this.threadExists(role, id) ? id : `c-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    this.saveConversation(role, convo, target);
    fs.unlinkSync(src);
    return target;
  }
  // All messages of a role across its chats (oldest chat first), for backfill.
  allMessages(role, { includeConsults = false } = {}) {
    return this.listThreads(role).reverse()
      .filter(t => includeConsults || t.id !== 'consults')
      .flatMap(t => this.loadConversation(role, t.id).messages || []);
  }
  clearConversation(role) { this.archiveThread(role, 'main'); }
}

function titleFrom(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return 'New chat';
  return t.length > 48 ? t.slice(0, 47).replace(/\s+\S*$/, '') + '…' : t;
}

module.exports = { Brain, titleFrom, ME_FILES };
