// Chat attachments: files the founder drops into a chat. Stored inside the
// role's scratch folder (brain/files/<role>/uploads), which that specialist
// may read, so the agent opens them with its normal Read tool.
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 25 * 1024 * 1024;
const MAX_FILES = 10;

const TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain', '.md': 'text/plain', '.csv': 'text/plain', '.json': 'text/plain', '.log': 'text/plain',
  '.js': 'text/plain', '.ts': 'text/plain', '.tsx': 'text/plain', '.jsx': 'text/plain', '.css': 'text/plain',
  '.py': 'text/plain', '.sql': 'text/plain', '.yml': 'text/plain', '.yaml': 'text/plain', '.xml': 'text/plain', '.html': 'text/plain',
};
// Types the browser may show inline. Everything else downloads. HTML/SVG are
// served as plain text or downloads so an upload can never run script.
const INLINE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf', 'text/plain']);

const typeOf = name => TYPES[path.extname(name).toLowerCase()] || 'application/octet-stream';
const isImage = type => type.startsWith('image/');
const isText = type => type === 'text/plain';

function safeName(raw) {
  let name = String(raw || 'file').normalize('NFKC').replace(/[\\/]/g, '_').replace(/[^\p{L}\p{N} ._()-]/gu, '_').replace(/\.{2,}/g, '.').replace(/^[.\s]+/, '').trim();
  if (!name) name = 'file';
  if (name.length > 120) { const ext = path.extname(name).slice(0, 12); name = name.slice(0, 120 - ext.length) + ext; }
  return name;
}

function uploadDir(roleId) { return `files/${roleId}/uploads`; }

function saveUpload(brain, roleId, rawName, buf) {
  const name = safeName(rawName);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const rel = `${uploadDir(roleId)}/${stamp}-${Math.random().toString(36).slice(2, 6)}-${name}`;
  const full = brain.resolve(rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, buf);
  return describe(brain, rel, name);
}

function describe(brain, rel, name) {
  const full = brain.resolve(rel);
  const st = fs.statSync(full);
  const shown = name || path.basename(rel).replace(/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-[a-z0-9]{1,4}-/, '');
  return { name: shown, path: rel, size: st.size, type: typeOf(shown) };
}

// Validate attachment paths sent with a chat message: they must be uploads of
// this role that exist. Returns described attachments (never trusts client metadata).
function resolveAttachments(brain, roleId, list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw new Error('attachments must be a list');
  if (list.length > MAX_FILES) throw new Error(`at most ${MAX_FILES} files per message`);
  return list.map(rel => {
    rel = String(rel);
    if (!rel.startsWith(uploadDir(roleId) + '/') || rel.split(/[\\/]/).includes('..')) throw new Error('invalid attachment');
    if (!fs.existsSync(brain.resolve(rel))) throw new Error(`attachment ${path.basename(rel)} no longer exists`);
    return describe(brain, rel);
  });
}

const kb = n => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

// The note appended to the founder's message for the agent engine.
function promptNote(brain, attachments) {
  if (!attachments.length) return '';
  const lines = attachments.map(a => `- ${a.name} (${a.type === 'application/octet-stream' ? 'file' : a.type}, ${kb(a.size)}): ${brain.resolve(a.path)}`);
  return `\n\n[The founder attached ${attachments.length === 1 ? 'a file' : `${attachments.length} files`}. Open ${attachments.length === 1 ? 'it' : 'them'} with the Read tool (it shows images and PDFs too):]\n${lines.join('\n')}`;
}

// For the plain chat engine (no tools): inline small text files, list the rest.
function inlineNote(brain, attachments) {
  if (!attachments.length) return '';
  const parts = attachments.map(a => {
    if (isText(a.type) && a.size <= 60000) return `--- ${a.name} ---\n${fs.readFileSync(brain.resolve(a.path), 'utf8')}\n--- end of ${a.name} ---`;
    return `[${a.name}: ${a.type}, ${kb(a.size)}. This engine can't open ${isImage(a.type) ? 'images' : 'this kind of file'}; ask the founder to describe it or switch to the Claude engine.]`;
  });
  return `\n\nAttached:\n${parts.join('\n\n')}`;
}

function serveHeaders(type, name) {
  const inline = INLINE.has(type);
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  return {
    'content-type': type === 'text/plain' ? 'text/plain; charset=utf-8' : inline ? type : 'application/octet-stream',
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, max-age=3600',
  };
}

// ---- file index
// Each specialist's folder (brain/files/<role>) holds uploads and anything the
// specialist saved there. index.json remembers why each upload arrived (the
// message it came with), so agents and the founder can find files later.
function indexPath(roleId) { return `files/${roleId}/index.json`; }
function loadIndex(brain, roleId) {
  try { return JSON.parse(brain.read(indexPath(roleId), '{}')); } catch { return {}; }
}
// Uploads are shared with every role unless the founder ticks "private" or the
// file name / message matches a private.md topic. Entries written before
// shared memory existed have no `shared` field: they stay role-only until the
// founder reviews them (🧩 Shared memory → share existing uploads).
function noteUploads(brain, roleId, files, messageText, { privatePaths = [], memory = null } = {}) {
  if (!files.length) return [];
  const idx = loadIndex(brain, roleId);
  const context = String(messageText || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const out = [];
  for (const f of files) {
    const why = privatePaths.includes(f.path) ? 'marked private'
      : memory ? memory.check(`${f.name} ${context}`) : null;
    idx[f.path] = { name: f.name, context: why && why !== 'marked private' ? '' : context, at: new Date().toISOString(), shared: !why, ...(why ? { privateReason: why } : {}) };
    out.push({ ...f, shared: !why, privateReason: why || undefined });
  }
  brain.write(indexPath(roleId), JSON.stringify(idx, null, 2));
  return out;
}

function setShared(brain, rel, shared) {
  const m = rel.match(/^files\/([a-z-]+)\//);
  if (!m) throw new Error('invalid path');
  const idx = loadIndex(brain, m[1]);
  idx[rel] = { ...(idx[rel] || { name: describe(brain, rel).name, context: '', at: new Date().toISOString() }), shared: Boolean(shared) };
  delete idx[rel].privateReason;
  brain.write(indexPath(m[1]), JSON.stringify(idx, null, 2));
}

// All files in a role's folder, newest first (uploads and agent-made files).
function listFiles(brain, roleId, limit = 200) {
  const root = brain.resolve(`files/${roleId}`);
  const idx = loadIndex(brain, roleId);
  const out = [];
  const walk = dir => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full); continue; }
      if (e.name === 'index.json') continue;
      const rel = path.relative(brain.root, full).split(path.sep).join('/');
      const st = fs.statSync(full);
      const meta = idx[rel] || {};
      const name = meta.name || describe(brain, rel).name;
      const upload = rel.includes('/uploads/');
      // Files a role saved itself are shared; uploads follow the index.
      const shared = upload ? meta.shared === true : true;
      const status = upload ? (meta.shared === true ? 'shared' : meta.shared === false ? 'private' : 'pending') : 'shared';
      out.push({ name, path: rel, size: st.size, type: typeOf(name), modified: st.mtime.toISOString(),
        source: upload ? 'upload' : 'saved', context: meta.context || '', shared, status, role: roleId });
    }
  };
  walk(root);
  return out.sort((a, b) => b.modified.localeCompare(a.modified)).slice(0, limit);
}

// Every role's shared files (for search, the prompt and files/INDEX.md).
function sharedFiles(brain, roleIds) {
  return roleIds.flatMap(r => listFiles(brain, r, 1000)).filter(f => f.shared)
    .sort((a, b) => b.modified.localeCompare(a.modified));
}

function rebuildSharedIndex(brain, roleIds) {
  const files = sharedFiles(brain, roleIds);
  const body = files.map(f => `- ${f.modified.slice(0, 10)} [${f.role}] ${f.name}${f.context ? `: "${f.context}"` : ''} (${f.path})`).join('\n');
  brain.write('files/INDEX.md', `# Shared files\n\n> Every file shared with the whole team, newest first. Open any of them with the Read tool (path relative to the brain folder).\n\n${body || '_(no shared files yet)_'}\n`);
  return files.length;
}

// May \`roleId\` read the brain file at absolute path \`abs\`? Used by the gate.
function brainReadPolicy(brain, roleId, abs) {
  const rel = path.relative(brain.root, abs).split(path.sep).join('/');
  if (rel.startsWith('..')) return null; // not in the brain
  if (rel.startsWith('.history/') || rel === '.history') return 'change history is not readable by agents';
  const conv = rel.match(/^conversations\/(?:archive\/)?([a-z-]+)/);
  if (conv && conv[1] !== roleId) return "other roles' raw chats are private; use search_brain (it covers summaries and facts)";
  const up = rel.match(/^files\/([a-z-]+)\/uploads\//);
  if (up && up[1] !== roleId) {
    const meta = loadIndex(brain, up[1])[rel];
    if (!meta || meta.shared !== true) return 'that upload is private to another role';
  }
  return null;
}

// Short index for the system prompt: what's in your folder and why.
function filesSection(brain, roleId, limit = 15) {
  const files = listFiles(brain, roleId, limit);
  if (!files.length) return '';
  const lines = files.map(f => `- ${f.name} (${f.source === 'upload' ? 'from the founder' : 'saved by you'}, ${f.modified.slice(0, 10)}${f.context ? `, came with: "${f.context}"` : ''}): ${brain.resolve(f.path)}`);
  return `## Files in your folder (newest first)\nOpen them with the Read tool when relevant. Colleagues' folders are under ${brain.resolve('files')}.\n${lines.join('\n')}`;
}

module.exports = {
  noteUploads, setShared, listFiles, filesSection, sharedFiles, rebuildSharedIndex, brainReadPolicy, loadIndex, MAX_BYTES, MAX_FILES, saveUpload, resolveAttachments, promptNote, inlineNote, serveHeaders, typeOf, safeName, describe };
