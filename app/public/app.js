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

async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { 'content-type': 'application/json' }, ...opts });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// ------------------------------------------------------------ sidebar
function renderRoles() {
  const groups = {};
  for (const r of state.roles) (groups[r.group] ||= []).push(r);
  $('#roles').innerHTML = Object.entries(groups).map(([g, rs]) => `
    <div class="group"><div class="group-name">${esc(g)}</div>
      ${rs.map(r => `
        <button class="role ${r.id === state.current ? 'active' : ''}" data-role="${r.id}" title="${esc(r.tagline)}">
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
  $('#roleIcon').textContent = r.icon;
  $('#roleTitle').textContent = r.title;
  $('#roleTagline').textContent = r.tagline;
  $('#input').placeholder = `Message ${r.title}…`;
  renderRoles();
  renderHints();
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
  return `<div class="empty"><div class="big">${r.icon}</div><h2>${esc(r.title)}</h2><p class="muted">${esc(r.tagline)}.</p>${extra}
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

function eventsHtml(events = [], final = false) {
  const consults = {};
  const parts = [];
  for (const ev of events) {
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
  return `<details class="consult ${pending ? 'pending' : ''}">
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
    el.innerHTML = `<div class="bubble">${esc(m.text).replace(/\n/g, '<br>')}</div>`;
  } else {
    const r = state.byId[state.current];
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
  if (!text.trim() || state.sending.has(roleId)) return;
  state.sending.add(roleId);
  pending[roleId] = { events: [] };
  const box = $('#messages');
  box.querySelector('.empty')?.remove();
  box.appendChild(messageEl({ role: 'user', text }));
  refreshPending(roleId);
  scrollDown(true);
  updateComposer(); renderRoles();

  let finalMsg = null;
  const ac = new AbortController();
  pending[roleId].abort = () => ac.abort();
  try {
    const res = await fetch(`/api/chat/${roleId}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }), signal: ac.signal,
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
        else { pending[roleId].events.push(ev); refreshPending(roleId); }
      }
    }
    if (!finalMsg) throw new Error('Connection closed before the reply finished.');
  } catch (e) {
    finalMsg = ac.signal.aborted
      ? { role: 'assistant', text: '_Stopped. Nothing from this message was saved to the chat._', events: pending[roleId].events, error: true }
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
  if (!text.trim() || state.sending.has(state.current)) return;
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
  $('#brainBtn').classList.toggle('active', v === 'brain');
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
for (const id of ['#menuBtn', '#menuBtn2']) $(id).addEventListener('click', e => { e.stopPropagation(); document.body.classList.toggle('nav-open'); });
$('#main').addEventListener('click', () => document.body.classList.remove('nav-open'));

// ------------------------------------------------------------- config
async function loadConfig() {
  const c = state.config = await api('/api/config');
  $('#providerInfo').innerHTML = `${esc(c.provider)} · <code>${esc(c.model)}</code>`;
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

(async function init() {
  await loadConfig();
  await refreshRoles();
  const saved = localStorage.getItem('crew.role');
  selectRole(state.byId[saved] ? saved : 'chief-of-staff');
})().catch(e => {
  document.body.innerHTML = `<p style="padding:2rem">Could not start: ${esc(e.message)}</p>`;
});
