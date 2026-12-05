// The company brain: a folder of markdown files shared by every agent.
const fs = require('fs');
const path = require('path');

class Brain {
  constructor(root, templatesDir) {
    this.root = path.resolve(root);
    this.templatesDir = templatesDir;
  }

  // Copy any template files that don't exist yet. Never overwrites.
  seed() {
    let created = 0;
    const walk = dir => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const src = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(src); continue; }
        const rel = path.relative(this.templatesDir, src);
        const dest = path.join(this.root, rel);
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

  // Resolve a brain-relative path, refusing anything that escapes the brain folder.
  resolve(rel) {
    if (typeof rel !== 'string' || !rel.trim()) throw new Error('path is required');
    const full = path.resolve(this.root, rel.replace(/^[/\\]+/, ''));
    if (full !== this.root && !full.startsWith(this.root + path.sep)) throw new Error('path is outside the company brain');
    return full;
  }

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
        if (entry.isDirectory()) { if (!(dir === this.root && ['conversations', 'files'].includes(entry.name))) walk(full); }
        else if (entry.name.endsWith('.md')) out.push(path.relative(this.root, full).split(path.sep).join('/'));
      }
    };
    walk(this.root);
    return out.sort();
  }

  openInboxCount(role) {
    return (this.read(`inbox/${role}.md`).match(/^\s*- \[ \]/gm) || []).length;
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
    try { return JSON.parse(this.read(this.convPath(role, thread), '{"messages":[]}')); }
    catch { return { messages: [] }; }
  }
  saveConversation(role, convo, thread = 'main') {
    this.write(this.convPath(role, thread), JSON.stringify(convo, null, 2));
  }
  threadExists(role, thread) {
    return fs.existsSync(this.resolve(this.convPath(role, thread)));
  }
  listThreads(role) {
    const out = [];
    const add = (id, convo, file) => {
      const msgs = convo.messages || [];
      const firstUser = msgs.find(m => m.role === 'user' && !m.via);
      const title = convo.title || (id === 'consults' ? 'Questions from colleagues'
        : firstUser ? titleFrom(firstUser.text) : id === 'main' ? 'First chat' : 'New chat');
      let updated = convo.updated || msgs.at(-1)?.ts || convo.created;
      if (!updated) { try { updated = fs.statSync(file).mtime.toISOString(); } catch { updated = new Date(0).toISOString(); } }
      out.push({ id, title, updated, created: convo.created || msgs[0]?.ts || updated, messages: msgs.length });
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
  createThread(role, title = '') {
    const id = `c-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const now = new Date().toISOString();
    this.saveConversation(role, { title: String(title).slice(0, 80), created: now, updated: now, messages: [] }, id);
    return id;
  }
  renameThread(role, thread, title) {
    const convo = this.loadConversation(role, thread);
    convo.title = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    this.saveConversation(role, convo, thread);
  }
  // Moves a chat to conversations/archive/ (never deletes).
  archiveThread(role, thread) {
    const convo = this.loadConversation(role, thread);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    if (convo.messages?.length) this.write(`conversations/archive/${role}-${thread}-${stamp}.json`, JSON.stringify(convo, null, 2));
    const full = this.resolve(this.convPath(role, thread));
    if (fs.existsSync(full)) fs.unlinkSync(full);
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

module.exports = { Brain, titleFrom };
