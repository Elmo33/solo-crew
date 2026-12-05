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

  // ---- conversations (JSON, one file per role)
  loadConversation(role) {
    try { return JSON.parse(this.read(`conversations/${role}.json`, '{"messages":[]}')); }
    catch { return { messages: [] }; }
  }
  saveConversation(role, convo) {
    this.write(`conversations/${role}.json`, JSON.stringify(convo, null, 2));
  }
  clearConversation(role) {
    const convo = this.loadConversation(role);
    if (convo.messages.length) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      this.write(`conversations/archive/${role}-${stamp}.json`, JSON.stringify(convo, null, 2));
    }
    this.saveConversation(role, { messages: [] });
  }
}

module.exports = { Brain };
