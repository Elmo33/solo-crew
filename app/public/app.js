// solo-crew UI: vanilla JS, no build step.
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const md = s => window.renderMarkdown(s);

const state = {
  roles: [],
  byId: {},
  current: null,
  config: null,
  sending: new Set(),
  brainFile: null,
  brainDirty: false,
};

const HINTS = {
  'chief-of-staff': ['Help me fill in the company brief', 'What should I focus on this week?', 'Get legal, finance and marketing\'s view on: …'],
  'legal': ['Draft a privacy policy for our signup flow', 'Review this partnership agreement: …', 'What GDPR basics do we need?'],
  'marketing': ['Plan a launch for next week', 'Ask legal whether this giveaway is allowed', 'Who should we partner with?'],
  'content': ['Write 3 posts announcing our new feature', 'Turn this changelog into a newsletter: …'],
  'engineer': ['How should I structure this feature? Ask the architect', 'Here is an error: …'],
  'product-manager': ['Write a spec for: …', 'Prioritise these ideas: …'],
  'finance': ['Model a $5/month plan: when do we break even?', 'List our monthly costs'],
};

const TOKEN = document.querySelector('meta[name="crew-token"]').content;
const HEADERS = { 'content-type': 'application/json', 'x-crew-token': TOKEN };
async function api(path, opts = {}) {
  const res = await fetch(path, { headers: HEADERS, ...opts });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// ------------------------------------------------------------ sidebar
function renderRoles() {
  const groups = {};
  for (const r of state.roles) (groups[r.group] ||= []).push(r);
  $('#roles').innerHTML = Object.entries(groups).map(([g, rs]) => `
    <div class="group" data-group="${esc(g)}"><div class="group-name">${esc(g)}</div>
      ${rs.map(r => `
        <button class="role ${r.id === state.current ? 'active' : ''}" data-role="${r.id}" title="${esc(r.tagline)}"${r.id === state.current ? ' aria-current="page"' : ''}>
          <span class="role-icon">${r.icon}</span>
          <span class="role-text"><span class="role-name">${esc(r.title)}</span><span class="role-tag">${esc(r.tagline)}</span></span>
          ${state.sending.has(r.id) ? '<span class="dot busy" title="working…"></span>' : ''}
          ${r.inbox ? `<span class="badge" title="${r.inbox} open inbox task(s)">${r.inbox}</span>` : ''}
        </button>`).join('')}
    </div>`).join('');
}

async function refreshRoles() {
  state.roles = await api('/api/roles');
  state.byId = Object.fromEntries(state.roles.map(r => [r.id, r]));
  renderRoles();
  if (state.current) renderHints();
}

$('#roles').addEventListener('click', e => {
  const btn = e.target.closest('[data-role]');
  if (btn) selectRole(btn.dataset.role);
});

// --------------------------------------------------------------- chat
const drafts = {}; // unsent text per role
async function selectRole(id) {
  if (!(await confirmLeaveBrain())) return;
  if (state.current) drafts[state.current] = $('#input').value;
  state.current = id;
  $('#input').value = drafts[id] || '';
  autosize();
  localStorage.setItem('crew.role', id);
  showView('chat');
  document.body.classList.remove('nav-open');
  const r = state.byId[id];
  $('#chatView').dataset.group = r.group;
  $('#roleIcon').textContent = r.icon;
  $('#roleTitle').textContent = r.title;
  $('#roleTagline').textContent = r.tagline;
  $('#input').placeholder = `Message ${r.title}…`;
  renderRoles();
  renderHints();
  renderTray();
  $('#filesPanel').hidden = true;
  const convo = await api(`/api/conversations/${id}`);
  if (state.current !== id) return;
  const box = $('#messages');
  box.innerHTML = '';
  if (!convo.messages.length) box.innerHTML = emptyState(r);
  for (const m of convo.messages) box.appendChild(messageEl(m));
  if (state.sending.has(id)) box.appendChild(pendingEl(id));
  scrollDown(true);
  updateComposer();
  $('#input').focus();
}

function emptyState(r) {
  const extra = r.id === 'chief-of-staff' && state.config?.unfilled
    ? '<p>Your company brief is still empty. Say <b>"let\'s set up the company brief"</b> and I\'ll interview you; every specialist reads it.</p>' : '';
  return `<div class="empty"><div class="head-avatar">${r.icon}</div><h2>${esc(r.title)}</h2><p class="muted">${esc(r.tagline)}.</p>${extra}
    <p class="muted small">I can consult any colleague. Try “ask legal …” or type <b>@</b> to mention one.</p></div>`;
}

function renderHints() {
  const hs = [...(HINTS[state.current] || ['What do you need from me?', 'Ask the chief of staff what to prioritise'])];
  const open = state.byId[state.current]?.inbox;
  if (open) hs.unshift(`Work through your inbox (${open} open)`);
  $('#hints').innerHTML = hs.map(h => `<button class="hint" type="button">${esc(h)}</button>`).join('');
}
$('#hints').addEventListener('mousedown', e => { if (e.target.closest('[data-mention]')) e.preventDefault(); }); // keep caret
$('#hints').addEventListener('click', e => {
  const mention = e.target.closest('[data-mention]');
  if (mention) return insertMention(mention.dataset.mention);
  const b = e.target.closest('.hint');
  if (!b) return;
  const input = $('#input');
  input.value = b.textContent.replace(/…$/, '').replace(/ \(\d+ open\)$/, '');
  autosize(); input.focus();
});

function activityHtml(acts, final) {
  if (!acts.length) return '';
  const blocked = acts.filter(a => a.type === 'blocked' || (a.type === 'approval' && a.decision === 'deny')).length;
  const items = acts.map(a => {
    const via = a.via ? ` <span class="muted">(${esc(state.byId[a.via]?.title || a.via)})</span>` : '';
    if (a.type === 'blocked') return `<li class="blocked">⛔ ${esc(a.label)}${via} <span class="muted">(${esc(a.reason)})</span></li>`;
    if (a.type === 'approval') return `<li class="${a.decision === 'deny' ? 'blocked' : ''}">${a.decision === 'deny' ? '🙅 Declined' : '✅ Approved'}: ${esc(a.summary || a.label)}</li>`;
    return `<li>${mdInline(a.label)}${via}</li>`;
  }).join('');
  const last = acts[acts.length - 1];
  const head = final ? `🛠 ${acts.length} action${acts.length > 1 ? 's' : ''}${blocked ? `, ${blocked} blocked` : ''}` : `<span class="spinner"></span> ${mdInline(last.label || last.summary || 'working')}`;
  return `<details class="activity"${final ? '' : ' open'}><summary>${head}</summary><ul>${items}</ul></details>`;
}
const mdInline = s => md(String(s || '')).replace(/^<p>|<\/p>$/g, '');

function eventsHtml(events = [], final = false) {
  const consults = {};
  const parts = [];
  const acts = events.filter(e => ['tool', 'blocked', 'approval'].includes(e.type));
  if (acts.length) parts.push(activityHtml(acts, final));
  const failed = [...new Set(events.filter(e => e.type === 'integration_error').map(e => e.server))];
  if (failed.length) parts.push(`<div class="chip warn">⚠️ Couldn't connect to ${failed.map(f => `<b>${esc(f)}</b>`).join(', ')}. Open Integrations and use Test to see why.</div>`);
  for (const ev of events) {
    if (ev.type === 'integration_error') continue;
    if (ev.type === 'consult_start') {
      consults[ev.id] = parts.length;
      parts.push(consultHtml(ev, !final, final));
    } else if (ev.type === 'consult_end') {
      const html = consultHtml(ev, false);
      if (ev.id in consults) parts[consults[ev.id]] = html; else parts.push(html);
    } else if (ev.type === 'handoff') {
      const to = state.byId[ev.to];
      parts.push(`<div class="chip">📥 Added to ${to ? to.icon + ' ' + esc(to.title) : esc(ev.to)}'s inbox: ${esc(ev.task)}</div>`);
    } else if (ev.type === 'search') {
      parts.push(`<div class="chip">🔎 Searched the web: ${esc(ev.query)}</div>`);
    } else if (ev.type === 'memory') {
      parts.push(`<div class="chip">💾 Saved to <code>${esc(ev.file)}</code>${ev.file === 'decisions.md' ? ': ' + esc(ev.summary) : ''}</div>`);
    }
  }
  return parts.join('');
}

function consultHtml(ev, pending, unanswered = false) {
  const to = state.byId[ev.to] || { icon: '🤖', title: ev.to };
  const status = pending ? '<span class="spinner"></span> asking…' : unanswered ? '⚠️ no answer' : ev.error ? '⚠️ failed' : 'answered';
  return `<details class="consult ${pending ? 'pending' : ''}" data-group="${esc(state.byId[ev.to]?.group || 'Other')}">
    <summary><span class="role-icon">${to.icon}</span> Consulted <b>${esc(to.title)}</b> <span class="muted small">${status}</span></summary>
    <div class="consult-body">
      <div class="q"><span class="label">Question</span>${md(ev.question)}</div>
      ${pending || unanswered ? '' : `<div class="a"><span class="label">${esc(to.title)}</span>${ev.error ? `<p class="error">${esc(ev.error)}</p>` : md(ev.answer)}</div>`}
    </div>
  </details>`;
}

function messageEl(m) {
  const el = document.createElement('div');
  el.className = `msg ${m.role}`;
  if (m.role === 'user' && m.via) {
    const from = state.byId[m.via] || { icon: '🤖', title: m.via };
    el.className = 'msg via';
    el.innerHTML = `<div class="via-note">${from.icon} Consulted by <b>${esc(from.title)}</b></div><div class="bubble md">${md(m.text.replace(/^\*\*[^*]+ asked:\*\*\s*/, ''))}</div>`;
  } else if (m.role === 'user') {
    el.innerHTML = messageFilesHtml(m.attachments) + (m.text ? `<div class="bubble">${esc(m.text).replace(/\n/g, '<br>')}</div>` : '')
      + (m.stopped ? '<div class="stopped-note">Stopped before a reply. The next message includes it.</div>' : '');
    if (m.attachments?.length) queueMicrotask(() => hydrateThumbs(el));
  } else {
    const r = state.byId[state.current];
    el.dataset.group = r.group;
    el.innerHTML = `<div class="avatar">${r.icon}</div><div class="body">${eventsHtml(m.events, true)}<div class="bubble md">${md(m.text)}</div>
      <div class="msg-actions"><button class="link copy">Copy</button></div></div>`;
    el.querySelector('.copy').onclick = e => {
      navigator.clipboard?.writeText(m.text);
      e.target.textContent = 'Copied'; setTimeout(() => (e.target.textContent = 'Copy'), 1200);
    };
  }
  return el;
}

// Live progress for in-flight messages, kept per role so switching tabs is safe.
const pending = {}; // roleId -> { events: [], text }
function pendingEl(roleId) {
  const p = pending[roleId] || { events: [] };
  const r = state.byId[roleId];
  const el = document.createElement('div');
  el.className = 'msg assistant pending';
  el.id = 'pending';
  el.dataset.group = r.group;
  el.innerHTML = `<div class="avatar">${r.icon}</div><div class="body">${eventsHtml(p.events)}
    ${p.thinking ? `<div class="bubble md thinking-text">${md(p.thinking)}</div>` : ''}
    <div class="bubble typing"><span></span><span></span><span></span></div></div>`;
  return el;
}
function refreshPending(roleId) {
  if (state.current !== roleId) return;
  const old = $('#pending');
  const el = pendingEl(roleId);
  if (old) old.replaceWith(el); else $('#messages').appendChild(el);
  // keep consult cards that the user opened, open
  scrollDown();
}

function scrollDown(force) {
  const box = $('#messages');
  const near = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
  if (force || near) box.scrollTop = box.scrollHeight;
}

function updateComposer() {
  const busy = state.sending.has(state.current);
  $('#sendBtn').disabled = !busy && !state.config?.configured;
  $('#sendBtn').textContent = busy ? 'Stop' : 'Send';
  $('#sendBtn').classList.toggle('stop', busy);
}

async function send(text) {
  const roleId = state.current;
  const tray = trays[roleId] || [];
  const files = tray.filter(f => f.status === 'ready').map(f => ({ name: f.name, path: f.path, size: f.size, type: f.type }));
  if ((!text.trim() && !files.length) || state.sending.has(roleId)) return;
  if (tray.some(f => f.status === 'uploading')) { toast('Wait for the files to finish uploading'); return; }
  trays[roleId] = [];
  renderTray();
  state.sending.add(roleId);
  pending[roleId] = { events: [] };
  const box = $('#messages');
  box.querySelector('.empty')?.remove();
  box.appendChild(messageEl({ role: 'user', text, attachments: files }));
  refreshPending(roleId);
  scrollDown(true);
  updateComposer(); renderRoles();

  let finalMsg = null;
  const ac = new AbortController();
  pending[roleId].abort = () => {
    fetch(`/api/chat/${roleId}/stop`, { method: 'POST', headers: HEADERS }).catch(() => {});
    ac.abort();
  };
  try {
    const res = await fetch(`/api/chat/${roleId}`, {
      method: 'POST', headers: HEADERS, body: JSON.stringify({ text, attachments: files.map(f => f.path) }), signal: ac.signal,
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx); buf = buf.slice(idx + 2);
        const line = chunk.split('\n').find(l => l.startsWith('data: '));
        if (!line) continue;
        const ev = JSON.parse(line.slice(6));
        if (ev.type === 'done') finalMsg = { role: 'assistant', text: ev.text, events: ev.events };
        else if (ev.type === 'error') throw new Error(ev.error);
        else if (ev.type === 'thinking') { pending[roleId].thinking = ev.text; refreshPending(roleId); }
        else if (ev.type === 'approval_request') showApproval(ev);
        else if (ev.type === 'approval_done') closeApproval(ev.id);
        else { pending[roleId].events.push(ev); refreshPending(roleId); }
      }
    }
    if (!finalMsg) throw new Error('Connection closed before the reply finished.');
  } catch (e) {
    finalMsg = ac.signal.aborted
      ? { role: 'assistant', text: '_Stopped. Your message is kept: send a follow-up to correct or add to it._', events: pending[roleId].events, error: true }
      : { role: 'assistant', text: `⚠️ **Something went wrong:** ${e.message}`, events: pending[roleId].events, error: true };
  } finally {
    state.sending.delete(roleId);
    delete pending[roleId];
  }
  // If you're looking at a colleague who was just consulted, show the new exchange.
  const consulted = (finalMsg.events || []).some(ev => ev.type === 'consult_end' && ev.to === state.current);
  if (state.current !== roleId && consulted && !state.sending.has(state.current)) selectRole(state.current);
  if (state.current === roleId) {
    $('#pending')?.remove();
    const el = messageEl(finalMsg);
    if (finalMsg.error) el.classList.add('error');
    box.appendChild(el);
    scrollDown(true);
    updateComposer();
  }
  refreshRoles();
  loadConfig();
}

$('#composer').addEventListener('submit', e => {
  e.preventDefault();
  if (state.sending.has(state.current)) {
    if (e.submitter === $('#sendBtn')) pending[state.current]?.abort?.();
    return;
  }
  const input = $('#input');
  const text = input.value;
  const ready = (trays[state.current] || []).some(f => f.status === 'ready');
  if ((!text.trim() && !ready) || state.sending.has(state.current)) return;
  input.value = ''; autosize();
  send(text);
});
$('#input').addEventListener('keydown', e => {
  const first = $('#hints').dataset.mode === 'mention' && $('#hints [data-mention]');
  if (first && (e.key === 'Tab' || e.key === 'Enter') && !e.shiftKey) { e.preventDefault(); return insertMention(first.dataset.mention); }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#composer').requestSubmit(); }
});
function autosize() { const t = $('#input'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 220) + 'px'; }
$('#input').addEventListener('input', () => { autosize(); mentionHints(); });

// @mentions: typing "@le" suggests colleagues; picking one inserts "@legal ".
function mentionAtCaret() {
  const t = $('#input');
  const before = t.value.slice(0, t.selectionStart);
  const m = before.match(/(^|\s)@([a-z-]*)$/i);
  return m ? { query: m[2].toLowerCase(), start: before.length - m[2].length - 1 } : null;
}
function mentionHints() {
  const at = mentionAtCaret();
  if (!at) { if ($('#hints').dataset.mode === 'mention') { $('#hints').dataset.mode = ''; renderHints(); } return; }
  const matches = state.roles.filter(r => r.id !== state.current &&
    (r.id.startsWith(at.query) || r.title.toLowerCase().startsWith(at.query)));
  $('#hints').dataset.mode = 'mention';
  $('#hints').innerHTML = matches.length
    ? matches.map(r => `<button class="hint mention" type="button" data-mention="${r.id}">${r.icon} ${esc(r.title)}</button>`).join('')
    : '<span class="muted small">No colleague matches</span>';
}
function insertMention(id) {
  const t = $('#input');
  const at = mentionAtCaret();
  if (!at) return;
  const after = t.value.slice(t.selectionStart);
  t.value = t.value.slice(0, at.start) + '@' + id + ' ' + after;
  const pos = at.start + id.length + 2;
  t.setSelectionRange(pos, pos);
  t.focus();
  $('#hints').dataset.mode = '';
  renderHints();
}

$('#newChatBtn').addEventListener('click', async () => {
  if (state.sending.has(state.current)) return;
  if (!confirm('Start a new conversation? The current one is archived in the brain folder.')) return;
  await api(`/api/conversations/${state.current}`, { method: 'DELETE' });
  selectRole(state.current);
});

// -------------------------------------------------------------- brain
function showView(v) {
  $('#chatView').hidden = v !== 'chat';
  $('#brainView').hidden = v !== 'brain';
  $('#integrationsView').hidden = v !== 'integrations';
  $('#brainBtn').classList.toggle('active', v === 'brain');
  $('#integrationsBtn').classList.toggle('active', v === 'integrations');
}

async function confirmLeaveBrain() {
  if (!$('#brainView').hidden && state.brainDirty) return confirm('Discard unsaved changes?');
  return true;
}

async function openBrain(file) {
  showView('brain');
  document.body.classList.remove('nav-open');
  const { root, files } = await api('/api/brain');
  $('#brainPath').textContent = root;
  const order = f => (f === 'company.md' ? 0 : f === 'decisions.md' ? 1 : f.startsWith('roles/') ? 2 : 3);
  files.sort((a, b) => order(a) - order(b) || a.localeCompare(b));
  let lastDir = '';
  $('#brainFiles').innerHTML = files.map(f => {
    const dir = f.includes('/') ? f.split('/')[0] : '';
    const head = dir !== lastDir ? `<li class="dir">${esc(dir)}/</li>` : '';
    lastDir = dir;
    return `${head}<li><button data-file="${esc(f)}" class="${dir ? 'indent' : ''}">${esc(f.split('/').pop())}</button></li>`;
  }).join('');
  await loadBrainFile(file || state.brainFile || 'company.md');
}

async function loadBrainFile(f) {
  if (state.brainDirty && f !== state.brainFile && !confirm('Discard unsaved changes?')) return;
  const { content } = await api(`/api/brain/file?path=${encodeURIComponent(f)}`);
  state.brainFile = f; state.brainDirty = false;
  $('#brainFileName').textContent = f;
  $('#brainEditor').value = content;
  $('#brainStatus').textContent = '';
  document.querySelectorAll('#brainFiles button').forEach(b => b.classList.toggle('active', b.dataset.file === f));
}

$('#brainBtn').addEventListener('click', () => openBrain());
$('#backBtn').addEventListener('click', async () => { if (await confirmLeaveBrain()) { state.brainDirty = false; selectRole(state.current); } });
$('#brainFiles').addEventListener('click', e => { const b = e.target.closest('[data-file]'); if (b) loadBrainFile(b.dataset.file); });
$('#brainEditor').addEventListener('input', () => { state.brainDirty = true; $('#brainStatus').textContent = 'unsaved'; });
async function saveBrain() {
  await api('/api/brain/file', { method: 'PUT', body: JSON.stringify({ path: state.brainFile, content: $('#brainEditor').value }) });
  state.brainDirty = false;
  $('#brainStatus').textContent = 'saved ✓';
  refreshRoles(); loadConfig();
}
$('#brainSave').addEventListener('click', saveBrain);
$('#brainEditor').addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); saveBrain(); }
});
window.addEventListener('beforeunload', e => { if (state.brainDirty || state.sending.size) { e.preventDefault(); e.returnValue = ''; } });

// mobile nav
for (const id of ['#menuBtn', '#menuBtn2', '#menuBtn3']) $(id).addEventListener('click', e => { e.stopPropagation(); document.body.classList.toggle('nav-open'); });
$('#main').addEventListener('click', () => document.body.classList.remove('nav-open'));

// ------------------------------------------------------------- config
async function loadConfig() {
  const c = state.config = await api('/api/config');
  $('#providerInfo').innerHTML = c.engine === 'agent'
    ? `Running on Claude (${esc(c.auth?.startsWith('API') ? 'API key' : 'your Claude login')})`
    : `Running on ${esc(c.provider)}, model <code>${esc(c.model)}</code>`;
  const banner = $('#banner');
  if (!c.configured) {
    banner.hidden = false;
    banner.className = 'banner warn';
    banner.innerHTML = `No API key yet. Add <code>${esc(c.missing)}=…</code> to the <code>.env</code> file in the solo-crew folder and restart <code>npm start</code>.`;
  } else if (c.provider === 'mock') {
    banner.hidden = false;
    banner.className = 'banner';
    banner.innerHTML = 'Demo mode: replies are canned. Add <code>ANTHROPIC_API_KEY</code> (or another provider) to <code>.env</code> to talk to real agents.';
  } else banner.hidden = true;
  updateComposer();
}

// --------------------------------------------------------- attachments
const MAX_FILE = 25 * 1024 * 1024;
const MAX_FILES = 10;
const trays = {};          // roleId -> [{ id, name, size, type, path, status, localUrl, error }]
const blobCache = new Map(); // brain path -> object URL
const OPEN_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/></svg>';
const fileIcon = type => (type?.startsWith('image/') ? '🖼️' : type === 'application/pdf' ? '📄' : type?.startsWith('text/') ? '📝' : '📦');
const isImg = type => /^image\/(png|jpeg|gif|webp)$/.test(type || '');
const fmtSize = n => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const guessType = f => f.type || ({ md: 'text/plain', csv: 'text/plain', json: 'text/plain', txt: 'text/plain', pdf: 'application/pdf' }[f.name.split('.').pop().toLowerCase()] || '');

function addFiles(fileList) {
  const roleId = state.current;
  const tray = (trays[roleId] ||= []);
  for (const f of fileList) {
    if (tray.length >= MAX_FILES) { toast(`At most ${MAX_FILES} files per message`, true); break; }
    const item = { id: Math.random().toString(36).slice(2), name: f.name || 'pasted-image.png', size: f.size, type: guessType(f), status: 'uploading' };
    if (isImg(item.type)) item.localUrl = URL.createObjectURL(f);
    tray.push(item);
    if (f.size > MAX_FILE) { item.status = 'failed'; item.error = 'Larger than 25 MB'; continue; }
    if (!f.size) { item.status = 'failed'; item.error = 'Empty file'; continue; }
    fetch(`/api/uploads/${roleId}`, {
      method: 'POST', body: f,
      headers: { 'x-crew-token': TOKEN, 'x-file-name': encodeURIComponent(item.name), 'content-type': 'application/octet-stream' },
    }).then(async res => {
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || res.statusText);
      Object.assign(item, { status: 'ready', path: data.path, type: data.type, size: data.size });
      if (item.localUrl) blobCache.set(data.path, item.localUrl);
    }).catch(err => { item.status = 'failed'; item.error = err.message; })
      .finally(() => { if (state.current === roleId) renderTray(); updateComposer(); });
  }
  renderTray();
  updateComposer();
  $('#input').focus();
}

function chipHtml(item, { removable = false, openable = false } = {}) {
  const thumb = item.localUrl || (item.path && blobCache.get(item.path));
  const status = item.status === 'uploading' ? '<span class="spinner"></span> Uploading' : item.status === 'failed' ? esc(item.error || 'Upload failed') : fmtSize(item.size);
  return `<div class="file-chip ${esc(item.status || '')}" data-file-id="${esc(item.id || '')}" data-path="${esc(item.path || '')}" data-type="${esc(item.type || '')}" data-name="${esc(item.name)}">
    <span class="thumb">${thumb && isImg(item.type) ? `<img src="${thumb}" alt="">` : fileIcon(item.type)}</span>
    <span class="meta"><span class="name" title="${esc(item.name)}">${esc(item.name)}</span><span class="size">${status}</span></span>
    ${openable && item.path ? `<button type="button" class="open" data-open title="Open ${esc(item.name)}" aria-label="Open ${esc(item.name)}">${OPEN_ICON}</button>` : ''}
    ${removable ? `<button type="button" class="x" data-remove title="Remove" aria-label="Remove ${esc(item.name)}">✕</button>` : ''}
  </div>`;
}

function renderTray() {
  const tray = trays[state.current] || [];
  const el = $('#tray');
  el.hidden = !tray.length;
  el.innerHTML = tray.map(i => chipHtml(i, { removable: true, openable: i.status === 'ready' })).join('');
}
$('#tray').addEventListener('click', e => {
  const chip = e.target.closest('.file-chip');
  if (!chip) return;
  if (e.target.closest('[data-remove]')) {
    const tray = trays[state.current] || [];
    const i = tray.findIndex(t => t.id === chip.dataset.fileId);
    if (i >= 0) tray.splice(i, 1);
    renderTray(); updateComposer();
  } else if (e.target.closest('[data-open]')) openFile(chip.dataset.path, chip.dataset.type, chip.dataset.name);
});

// Attachments on sent messages: image thumbnails and file chips, each openable.
function messageFilesHtml(files = []) {
  if (!files.length) return '';
  return `<div class="msg-files">${files.map(f => isImg(f.type)
    ? `<button type="button" class="image-chip" data-open-path="${esc(f.path)}" data-type="${esc(f.type)}" data-name="${esc(f.name)}" title="Open ${esc(f.name)}">
         <img alt="${esc(f.name)}" data-src-path="${esc(f.path)}"${blobCache.has(f.path) ? ` src="${blobCache.get(f.path)}"` : ''}><span class="open-badge">${OPEN_ICON}</span></button>`
    : chipHtml({ ...f, status: 'ready' }, { openable: true })).join('')}</div>`;
}
async function blobUrl(rel, type) {
  if (blobCache.has(rel)) return blobCache.get(rel);
  const res = await fetch(`/api/files?path=${encodeURIComponent(rel)}`, { headers: { 'x-crew-token': TOKEN } });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'could not load the file');
  const buf = await res.arrayBuffer();
  // Only image/pdf/plain text are ever opened in the browser; nothing that can run script.
  const safeType = isImg(type) || type === 'application/pdf' ? type : type?.startsWith('text/') ? 'text/plain;charset=utf-8' : 'application/octet-stream';
  const url = URL.createObjectURL(new Blob([buf], { type: safeType }));
  blobCache.set(rel, url);
  return url;
}
async function openFile(rel, type, name) {
  const viewable = isImg(type) || type === 'application/pdf' || type?.startsWith('text/');
  const win = viewable ? window.open('', '_blank') : null; // open synchronously so popup blockers allow it
  try {
    const url = await blobUrl(rel, type);
    if (win) { win.location.href = url; return; }
    const a = document.createElement('a');
    a.href = url; a.download = name || 'file'; document.body.appendChild(a); a.click(); a.remove();
  } catch (e) {
    win?.close();
    toast(e.message, true);
  }
}
function hydrateThumbs(root) {
  root.querySelectorAll('img[data-src-path]:not([src])').forEach(async img => {
    try { img.src = await blobUrl(img.dataset.srcPath, 'image/png'); } catch { img.alt = 'Image unavailable'; }
  });
}
$('#messages').addEventListener('click', e => {
  const imgBtn = e.target.closest('[data-open-path]');
  if (imgBtn) return openFile(imgBtn.dataset.openPath, imgBtn.dataset.type, imgBtn.dataset.name);
  const chip = e.target.closest('.file-chip');
  if (chip && chip.dataset.path) openFile(chip.dataset.path, chip.dataset.type, chip.dataset.name);
});

// Files panel: quick access to everything shared with / saved by this specialist.
async function openFilesPanel() {
  const roleId = state.current;
  const r = state.byId[roleId];
  $('#filesTitle').textContent = `${r.title}'s files`;
  $('#filesDir').textContent = `${state.config.brain}/files/${roleId}`;
  $('#filesPanel').style.setProperty('--head-h', `${$('#chatView .chat-head').offsetHeight}px`);
  $('#filesPanel').hidden = false;
  $('#filesList').innerHTML = '<div class="empty-state"><span class="spinner"></span></div>';
  const files = await api(`/api/files/${roleId}`);
  if (state.current !== roleId) return;
  $('#filesList').innerHTML = files.length ? files.map(f => `
    <button class="file-row" data-open-path="${esc(f.path)}" data-type="${esc(f.type)}" data-name="${esc(f.name)}" title="Open ${esc(f.name)}">
      <span class="thumb">${isImg(f.type) ? `<img alt="" data-src-path="${esc(f.path)}"${blobCache.has(f.path) ? ` src="${blobCache.get(f.path)}"` : ''}>` : fileIcon(f.type)}</span>
      <span class="meta"><span class="name">${esc(f.name)}</span>
        <span class="sub">${f.source === 'upload' ? 'From you' : `Saved by ${esc(r.title)}`}, ${new Date(f.modified).toLocaleDateString()}, ${fmtSize(f.size)}</span>
        ${f.context ? `<span class="sub">"${esc(f.context)}"</span>` : ''}</span>
      <span class="open-icon">${OPEN_ICON}</span>
    </button>`).join('') : '<div class="empty-state">No files yet. Drop a file into the chat or click the paperclip.</div>';
  hydrateThumbs($('#filesList'));
}
$('#filesBtn').addEventListener('click', () => ($('#filesPanel').hidden ? openFilesPanel() : ($('#filesPanel').hidden = true)));
$('#filesClose').addEventListener('click', () => { $('#filesPanel').hidden = true; });
$('#filesList').addEventListener('click', e => {
  const b = e.target.closest('[data-open-path]');
  if (b) openFile(b.dataset.openPath, b.dataset.type, b.dataset.name);
});

$('#attachBtn').addEventListener('click', () => $('#fileInput').click());
$('#fileInput').addEventListener('change', e => { addFiles([...e.target.files]); e.target.value = ''; });
$('#input').addEventListener('paste', e => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) { e.preventDefault(); addFiles(files); }
});
let dragDepth = 0;
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
$('#chatView').addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('#dropOverlay').hidden = false; });
$('#chatView').addEventListener('dragover', e => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
$('#chatView').addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#dropOverlay').hidden = true; } });
$('#chatView').addEventListener('drop', e => {
  if (!hasFiles(e)) return;
  e.preventDefault(); dragDepth = 0; $('#dropOverlay').hidden = true;
  addFiles([...e.dataTransfer.files]);
});
// Dropping a file anywhere else must not navigate away from the app.
window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('drop', e => { if (hasFiles(e)) e.preventDefault(); });

// -------------------------------------------------------------- toasts
function toast(text, bad = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (bad ? ' bad' : '');
  el.textContent = text;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

// ----------------------------------------------------------- approvals
const approvalQueue = [];
function showApproval(ev) {
  if (approvalQueue.some(a => a.id === ev.id)) return;
  approvalQueue.push(ev);
  renderApproval();
}
function closeApproval(id) {
  const i = approvalQueue.findIndex(a => a.id === id);
  if (i >= 0) approvalQueue.splice(i, 1);
  renderApproval();
}
const RISK = { write: ['✏️', 'wants to make a change'], command: ['⌨️', 'wants to run a command'], danger: ['⚠️', 'wants to run a sensitive command'], web: ['🌐', 'wants to open a website'] };
function renderApproval() {
  const modal = $('#approvalModal');
  const a = approvalQueue[0];
  if (!a) { modal.hidden = true; modal.innerHTML = ''; return; }
  const r = state.byId[a.role] || { icon: '🤖', title: a.role };
  const [icon, verb] = RISK[a.risk] || ['❓', 'Needs your approval'];
  modal.innerHTML = `<div class="modal-card risk-${esc(a.risk)}" data-group="${esc(r.group || 'Other')}">
    <div class="modal-head"><span class="head-avatar">${r.icon}</span><div><div class="muted small">${esc(r.title)} ${icon} ${esc(verb.toLowerCase())}</div>
      <h2 id="approvalTitle">${esc(a.summary || a.tool)}</h2></div>
      ${approvalQueue.length > 1 ? `<span class="badge">${approvalQueue.length}</span>` : ''}</div>
    ${a.warning ? `<p class="warn-text">⚠️ ${esc(a.warning)}</p>` : ''}
    ${a.detail ? `<pre class="detail">${esc(a.detail)}</pre>` : ''}
    <p class="muted small">Tool: <code>${esc(a.tool)}</code>. Only approve what you expected this specialist to do.</p>
    <div class="modal-actions">
      <button class="ghost" data-decide="deny">Deny</button>
      ${a.grantKey ? `<button class="ghost" data-decide="always" title="${esc(a.grantLabel)}">${esc(a.grantLabel)}</button>` : ''}
      <button class="primary" data-decide="allow">Allow once</button>
    </div></div>`;
  modal.hidden = false;
  modal.querySelector('[data-decide="deny"]').focus();
}
$('#approvalModal').addEventListener('click', async e => {
  const b = e.target.closest('[data-decide]');
  if (!b) return;
  const a = approvalQueue[0];
  b.disabled = true;
  try { await api(`/api/approvals/${a.id}`, { method: 'POST', body: JSON.stringify({ decision: b.dataset.decide }) }); } catch { /* already answered */ }
  closeApproval(a.id);
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#approvalModal').hidden) $('#approvalModal [data-decide="deny"]')?.click(); });
async function loadPendingApprovals() { for (const a of await api('/api/approvals')) showApproval(a); }

// -------------------------------------------------------- integrations
// Who usually needs each service (least privilege by default).
const SUGGESTED = {
  github: ['engineer', 'qa', 'architect', 'security', 'devops', 'product-manager', 'support'],
  neon: ['engineer', 'architect', 'devops', 'security'],
  vercel: ['devops', 'engineer'],
  metricool: ['marketing', 'content', 'chief-of-staff'],
  resend: ['support', 'marketing', 'engineer'],
  mcp: [],
};
const integ = { data: null, adding: null, tab: 'connections', open: new Set() };

async function openIntegrations(tab) {
  if (!(await confirmLeaveBrain())) return;
  state.brainDirty = false;
  if (tab) integ.tab = tab;
  showView('integrations');
  document.body.classList.remove('nav-open');
  integ.data = await api('/api/integrations');
  renderIntegrations();
}
async function reloadIntegrations() { integ.data = await api('/api/integrations'); renderIntegrations(); }

function groupedRoles() {
  const groups = {};
  for (const r of state.roles) (groups[r.group] ||= []).push(r);
  return groups;
}

// Role picker: grouped by department, with All / None / Suggested.
function rolePicker(type, selected) {
  const groups = groupedRoles();
  const sugg = SUGGESTED[type] || [];
  return `<div class="picker" data-picker data-type="${esc(type)}">
    <div class="picker-bar">
      <span class="count" data-count>${selected.length} of ${state.roles.length} specialists</span>
      ${sugg.length ? '<button type="button" class="ghost" data-pick="suggested" title="The specialists that usually need this">Suggested</button>' : ''}
      <button type="button" class="ghost" data-pick="all">Select all</button>
      <button type="button" class="ghost" data-pick="none">Clear</button>
    </div>
    ${Object.entries(groups).map(([g, rs]) => `
      <div class="picker-group" data-group="${esc(g)}">
        <button type="button" class="picker-group-head" data-pick-group="${esc(g)}" title="Select or clear everyone in ${esc(g)}">${esc(g)}</button>
        <div class="picker-items">${rs.map(r => `
          <label class="picker-item" data-group="${esc(g)}"><input type="checkbox" name="roles" value="${r.id}"${selected.includes(r.id) ? ' checked' : ''}>${r.icon} ${esc(r.title)}</label>`).join('')}
        </div>
      </div>`).join('')}
  </div>`;
}
function updatePickerCount(picker) {
  const n = picker.querySelectorAll('input[name=roles]:checked').length;
  picker.querySelector('[data-count]').textContent = `${n} of ${state.roles.length} specialists`;
}

function rolePills(ids) {
  return ids.map(id => {
    const r = state.byId[id];
    return r ? `<span class="role-pill" data-group="${esc(r.group)}">${r.icon} ${esc(r.title)}</span>` : '';
  }).join('');
}

function renderIntegrations() {
  const d = integ.data;
  const body = $('#integrationsBody');
  if (d.engine !== 'agent') {
    body.innerHTML = `<div class="form-card"><p>Integrations, linked folders and commands need the <b>Claude engine</b>. This copy of solo-crew is running on <code>${esc(state.config.provider)}</code>. Remove <code>CREW_PROVIDER</code> and <code>CREW_ENGINE</code> from <code>.env</code> and restart to switch.</p></div>`;
    return;
  }
  const grantCount = Object.values(d.grants).reduce((n, g) => n + (g.tools || []).length + (g.domains || []).length, 0);
  const tabs = [['connections', 'Connections', d.integrations.length], ['access', 'Folders & commands', null], ['grants', 'Always allowed', grantCount]];
  const tabBar = `<div class="tabs" role="tablist">${tabs.map(([id, label, n]) =>
    `<button class="tab" role="tab" data-tab="${id}" aria-selected="${integ.tab === id}">${label}${n !== null ? ` <span class="count">${n}</span>` : ''}</button>`).join('')}</div>`;
  const view = integ.tab === 'access' ? accessView(d) : integ.tab === 'grants' ? grantsView(d) : connectionsView(d);
  body.innerHTML = tabBar + view;
}

function connectionsView(d) {
  const rows = d.integrations.map(it => `
    <div class="row" data-conn="${esc(it.id)}">
      <span class="row-icon">${it.icon}</span>
      <div class="row-main">
        <div class="row-title">${esc(it.name)}
          ${it.readonly ? '<span class="pill safe">Read-only</span>' : '<span class="pill write">Changes need approval</span>'}
          <span class="pill">Key ending ${esc((it.secretHint || '').replace(/^•+/, '') || 'none')}</span></div>
        <div>${it.roles.length ? rolePills(it.roles) : '<span class="muted small">No specialist can use this yet. Click Edit to choose who can.</span>'}</div>
        <div class="test-result" data-test-out></div>
      </div>
      <div class="row-actions"><button class="ghost" data-act="test">Test</button><button class="ghost" data-act="edit">Edit</button><button class="ghost danger-text" data-act="remove">Remove</button></div>
    </div>`).join('');
  const form = integ.adding ? integrationForm(integ.adding) : '';
  const adders = `<div class="add-grid">${Object.entries(d.types).map(([k, t]) => `
    <button class="add-card" data-add="${k}"><span class="row-icon">${t.icon}</span><span><b>${esc(t.label)}</b><span class="muted">${esc(ADD_BLURB[k] || '')}</span></span></button>`).join('')}</div>`;
  return `<p class="intro">Keys stay on this computer in <code>${esc(state.config.configDir)}</code>, readable only by you. Specialists never see them; they're only used to connect.</p>
    ${d.integrations.length ? `<div class="list">${rows}</div>` : '<div class="list"><div class="empty-state">Nothing connected yet. Pick a service below.</div></div>'}
    ${form || adders}`;
}
const ADD_BLURB = { github: 'Code, issues, pull requests', neon: 'Database projects and queries', vercel: 'Deployments and build logs', metricool: 'Social posts and analytics', resend: 'Emails, contacts, broadcasts', mcp: 'Any other MCP server' };

function integrationForm({ type, existing }) {
  const t = integ.data.types[type];
  const e = existing || {};
  const selected = existing ? e.roles || [] : SUGGESTED[type] || [];
  return `<form class="form-card integ-form" data-type="${type}">
    <h3>${t.icon} ${existing ? 'Edit' : 'Connect'} ${esc(t.label)}</h3>
    <p class="muted small">${esc(t.help)}</p>
    <label class="field">Name<input name="name" value="${esc(e.name || t.label)}" maxlength="60"></label>
    ${(t.fields || []).map(f => `<label class="field">${esc(f.label)}<input name="${f.key}" value="${esc(e[f.key] || '')}"></label>`).join('')}
    <label class="field">${esc(t.secretLabel)}<input name="secret" type="password" autocomplete="off" placeholder="${existing ? 'Leave empty to keep the current key' : ''}"></label>
    ${t.supportsReadonly ? `<label class="check"><input type="checkbox" name="readonly"${e.readonly !== false ? ' checked' : ''}> Read-only: specialists can look but the service refuses any change (recommended)</label>` : ''}
    <div class="field">Who can use it${rolePicker(type, selected)}</div>
    <div class="form-actions"><button type="button" class="ghost" data-cancel>Cancel</button><button class="primary">${existing ? 'Save changes' : 'Connect'}</button></div>
    <div class="form-error" role="alert"></div>
  </form>`;
}

function accessView(d) {
  const groups = groupedRoles();
  return `<p class="intro">Linked folders can be read freely. Editing files and running commands ask you every time unless you choose "always". <code>.env</code> files, keys and credentials are always blocked.</p>
    <div class="list">${Object.values(groups).flat().map(r => accessRow(r, d)).join('')}</div>`;
}
function accessRow(r, d) {
  const a = d.access[r.id] || { folders: [], commands: false };
  const ints = d.integrations.filter(it => it.roles.includes(r.id));
  const summary = [
    a.folders.length ? `<span class="pill">📁 ${a.folders.length} folder${a.folders.length > 1 ? 's' : ''}${a.folders.some(f => f.write) ? ', can edit' : ''}</span>` : '',
    a.commands ? '<span class="pill write">⌨️ Commands</span>' : '',
    ...ints.map(i => `<span class="pill">${i.icon} ${esc(i.name)}</span>`),
  ].filter(Boolean).join('') || '<span class="muted small">Brain and web only</span>';
  return `<details class="access-row" data-role-access="${r.id}" data-group="${esc(r.group)}"${integ.open.has(r.id) ? ' open' : ''}>
    <summary><div class="row"><span class="row-icon">${r.icon}</span>
      <div class="row-main"><div class="row-title">${esc(r.title)}</div><div class="access-summary">${summary}</div></div>
      <span class="chev" aria-hidden="true">›</span></div></summary>
    <div class="access-body">
      <div class="sub-head">Folders</div>
      ${a.folders.map((f, i) => `<div class="folder-row"><code title="${esc(f.path)}">${esc(f.path)}</code>
          <label class="check small"><input type="checkbox" data-write="${i}"${f.write ? ' checked' : ''}> Can edit</label>
          <button class="link" data-unlink="${i}">Remove</button></div>`).join('') || '<div class="muted small">No folders linked.</div>'}
      <div class="folder-add"><input type="text" placeholder="Full path, e.g. C:\\Users\\you\\code\\my-app or /home/you/my-app" data-newfolder aria-label="Folder path for ${esc(r.title)}"><button class="ghost" data-link>Link folder</button></div>
      <label class="check"><input type="checkbox" data-commands${a.commands ? ' checked' : ''}> Can run commands (you approve each one)</label>
      <div class="sub-head">Services</div>
      <div class="small">${ints.length ? ints.map(i => `${i.icon} ${esc(i.name)}${i.readonly ? ' (read-only)' : ''}`).join(', ') : '<span class="muted">None.</span>'} <button class="link" data-goto="connections">Change in Connections</button></div>
      <div class="access-status" role="alert"></div>
    </div>
  </details>`;
}

function grantsView(d) {
  const rows = [];
  for (const r of state.roles) {
    const g = d.grants[r.id] || {};
    for (const v of g.tools || []) rows.push([r, 'tools', v]);
    for (const v of g.domains || []) rows.push([r, 'domains', v]);
  }
  const label = (kind, v) => kind === 'domains' ? `Open ${v}` : v.startsWith('edit:') ? `Edit files in ${v.slice(5)}` : v.replace(/^mcp__(.+?)__/, '$1: ').replace(/_/g, ' ');
  return `<p class="intro">Things you approved with "always". Remove one and that specialist will ask again next time.</p>
    <div class="list">${rows.map(([r, kind, v]) => `
      <div class="row" data-group="${esc(r.group)}"><span class="row-icon">${r.icon}</span>
        <div class="row-main"><div class="row-title">${esc(label(kind, v))}</div><div class="muted small">${esc(r.title)}</div></div>
        <div class="row-actions"><button class="ghost" data-revoke="${esc(r.id)}|${esc(kind)}|${esc(v)}">Remove</button></div></div>`).join('')
      || '<div class="empty-state">Nothing is permanently allowed. Every sensitive action asks you first.</div>'}</div>`;
}

$('#integrationsBody').addEventListener('click', async e => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.tab || t.dataset.goto) { integ.tab = t.dataset.tab || t.dataset.goto; integ.adding = null; renderIntegrations(); $('#integrationsBody').scrollTop = 0; return; }
  const add = t.closest('[data-add]');
  if (add) { integ.adding = { type: add.dataset.add }; renderIntegrations(); $('.integ-form input[name=name]')?.focus(); return; }
  if (t.matches('[data-cancel]')) { integ.adding = null; renderIntegrations(); return; }

  // role picker controls
  const picker = t.closest('[data-picker]');
  if (picker && (t.dataset.pick || t.dataset.pickGroup)) {
    const boxes = [...picker.querySelectorAll('input[name=roles]')];
    if (t.dataset.pick === 'all') boxes.forEach(b => (b.checked = true));
    else if (t.dataset.pick === 'none') boxes.forEach(b => (b.checked = false));
    else if (t.dataset.pick === 'suggested') { const s = SUGGESTED[picker.dataset.type] || []; boxes.forEach(b => (b.checked = s.includes(b.value))); }
    else {
      const inGroup = boxes.filter(b => b.closest('.picker-group').dataset.group === t.dataset.pickGroup);
      const allOn = inGroup.every(b => b.checked);
      inGroup.forEach(b => (b.checked = !allOn));
    }
    updatePickerCount(picker);
    return;
  }

  const conn = t.closest('[data-conn]');
  if (conn && t.dataset.act) {
    const id = conn.dataset.conn;
    const it = integ.data.integrations.find(i => i.id === id);
    if (t.dataset.act === 'remove') {
      if (!confirm(`Disconnect ${it.name}? Its key is deleted from this computer.`)) return;
      await api(`/api/integrations/${id}`, { method: 'DELETE' });
      toast(`Disconnected ${it.name}`);
      await reloadIntegrations();
    } else if (t.dataset.act === 'edit') {
      integ.adding = { type: it.type, existing: it };
      renderIntegrations();
      $('.integ-form')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    } else if (t.dataset.act === 'test') {
      const out = conn.querySelector('[data-test-out]');
      out.className = 'test-result'; out.textContent = 'Testing…';
      t.disabled = true;
      try {
        const r = await api(`/api/integrations/${id}/test`, { method: 'POST' });
        out.className = 'test-result ' + (r.ok ? 'ok' : 'bad');
        out.textContent = (r.ok ? '✓ ' : '✗ ') + r.message;
      } finally { t.disabled = false; }
    }
    return;
  }

  if (t.dataset.revoke) {
    const [role, kind, ...v] = t.dataset.revoke.split('|');
    await api(`/api/grants/${role}`, { method: 'DELETE', body: JSON.stringify({ kind, value: v.join('|') }) });
    toast('Removed. They will ask next time.');
    await reloadIntegrations();
    return;
  }

  const row = t.closest('[data-role-access]');
  if (!row) return;
  const role = row.dataset.roleAccess;
  const a = structuredClone(integ.data.access[role]);
  if (t.matches('[data-link]')) {
    const v = row.querySelector('[data-newfolder]').value.trim();
    if (!v) { row.querySelector('[data-newfolder]').focus(); return; }
    a.folders.push({ path: v, write: false });
  } else if (t.dataset.unlink !== undefined) {
    a.folders.splice(Number(t.dataset.unlink), 1);
  } else return;
  await saveAccess(role, a, row);
});
$('#integrationsBody').addEventListener('toggle', e => {
  const row = e.target.closest?.('[data-role-access]');
  if (row) row.open ? integ.open.add(row.dataset.roleAccess) : integ.open.delete(row.dataset.roleAccess);
}, true);
$('#integrationsBody').addEventListener('change', async e => {
  const picker = e.target.closest('[data-picker]');
  if (picker) { updatePickerCount(picker); return; }
  const row = e.target.closest('[data-role-access]');
  if (!row) return;
  const role = row.dataset.roleAccess;
  const a = structuredClone(integ.data.access[role]);
  if (e.target.dataset.write !== undefined) a.folders[Number(e.target.dataset.write)].write = e.target.checked;
  else if (e.target.matches('[data-commands]')) a.commands = e.target.checked;
  else return;
  await saveAccess(role, a, row);
});
$('#integrationsBody').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('[data-newfolder]')) { e.preventDefault(); e.target.nextElementSibling.click(); } });
async function saveAccess(role, a, row) {
  try {
    integ.data.access[role] = await api(`/api/access/${role}`, { method: 'PUT', body: JSON.stringify(a) });
    integ.open.add(role);
    renderIntegrations();
    toast(`Saved access for ${state.byId[role].title}`);
  } catch (err) {
    row.querySelector('.access-status').textContent = err.message;
  }
}
$('#integrationsBody').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  const fd = new FormData(f);
  const body = {
    type: f.dataset.type, id: integ.adding?.existing?.id, name: fd.get('name'), secret: fd.get('secret') || '',
    readonly: fd.get('readonly') === 'on', roles: fd.getAll('roles'),
    ...Object.fromEntries((integ.data.types[f.dataset.type].fields || []).map(x => [x.key, fd.get(x.key)])),
  };
  const btn = f.querySelector('.primary');
  btn.disabled = true;
  try {
    const { id } = await api('/api/integrations', { method: 'POST', body: JSON.stringify(body) });
    const wasEdit = Boolean(integ.adding?.existing);
    integ.adding = null;
    await reloadIntegrations();
    toast(wasEdit ? `Saved ${body.name}` : `Connected ${body.name}`);
    const row = document.querySelector(`[data-conn="${CSS.escape(id)}"]`);
    row?.querySelector('[data-act="test"]')?.click();
  } catch (err) {
    f.querySelector('.form-error').textContent = err.message;
    btn.disabled = false;
  }
});
$('#integrationsBtn').addEventListener('click', () => openIntegrations());
$('#backBtn2').addEventListener('click', () => selectRole(state.current));

(async function init() {
  await loadConfig();
  await refreshRoles();
  loadPendingApprovals().catch(() => {});
  const saved = localStorage.getItem('crew.role');
  selectRole(state.byId[saved] ? saved : 'chief-of-staff');
})().catch(e => {
  document.body.innerHTML = `<p class="fatal">Could not start: ${esc(e.message)}</p>`;
});
