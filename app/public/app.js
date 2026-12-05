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

function activityHtml(acts, final) {
  if (!acts.length) return '';
  const blocked = acts.filter(a => a.type === 'blocked' || (a.type === 'approval' && a.decision === 'deny')).length;
  const items = acts.map(a => {
    const via = a.via ? ` <span class="muted">(${esc(state.byId[a.via]?.title || a.via)})</span>` : '';
    if (a.type === 'blocked') return `<li class="blocked">⛔ ${esc(a.label)}${via} <span class="muted">— ${esc(a.reason)}</span></li>`;
    if (a.type === 'approval') return `<li class="${a.decision === 'deny' ? 'blocked' : ''}">${a.decision === 'deny' ? '🙅 Declined' : '✅ Approved'}: ${esc(a.summary || a.label)}</li>`;
    return `<li>${mdInline(a.label)}${via}</li>`;
  }).join('');
  const last = acts[acts.length - 1];
  const head = final ? `🛠 ${acts.length} action${acts.length > 1 ? 's' : ''}${blocked ? ` · ${blocked} blocked` : ''}` : `<span class="spinner"></span> ${mdInline(last.label || last.summary || 'working')}`;
  return `<details class="activity"${final ? '' : ' open'}><summary>${head}</summary><ul>${items}</ul></details>`;
}
const mdInline = s => md(String(s || '')).replace(/^<p>|<\/p>$/g, '');

function eventsHtml(events = [], final = false) {
  const consults = {};
  const parts = [];
  const acts = events.filter(e => ['tool', 'blocked', 'approval'].includes(e.type));
  if (acts.length) parts.push(activityHtml(acts, final));
  for (const ev of events) {
    if (ev.type === 'integration_error') {
      parts.push(`<div class="chip warn">⚠️ Couldn't connect to <b>${esc(ev.server)}</b> (${esc(ev.status)}). Check it under Integrations.</div>`);
      continue;
    }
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
      method: 'POST', headers: HEADERS, body: JSON.stringify({ text }), signal: ac.signal,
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
    ? `Claude Agent SDK · <span title="${esc(c.auth)}">${esc(c.auth?.startsWith('API') ? 'API key' : 'Claude login')}</span>`
    : `${esc(c.provider)} · <code>${esc(c.model)}</code>`;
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
const RISK = { write: ['✏️', 'Wants to make a change'], command: ['⌨️', 'Wants to run a command'], danger: ['⚠️', 'Wants to run a sensitive command'], web: ['🌐', 'Wants to open a website'] };
function renderApproval() {
  const modal = $('#approvalModal');
  const a = approvalQueue[0];
  if (!a) { modal.hidden = true; modal.innerHTML = ''; return; }
  const r = state.byId[a.role] || { icon: '🤖', title: a.role };
  const [icon, verb] = RISK[a.risk] || ['❓', 'Needs your approval'];
  modal.innerHTML = `<div class="modal-card risk-${esc(a.risk)}">
    <div class="modal-head"><span class="role-icon">${r.icon}</span><div><div class="muted small">${esc(r.title)} · ${icon} ${esc(verb)}</div>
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
const integ = { data: null, adding: null };
async function openIntegrations() {
  if (!(await confirmLeaveBrain())) return;
  state.brainDirty = false;
  showView('integrations');
  document.body.classList.remove('nav-open');
  integ.data = await api('/api/integrations');
  renderIntegrations();
}
function roleChecks(name, selected) {
  return `<div class="role-checks">${state.roles.map(r => `<label><input type="checkbox" name="${name}" value="${r.id}"${selected.includes(r.id) ? ' checked' : ''}> ${r.icon} ${esc(r.title)}</label>`).join('')}</div>`;
}
function renderIntegrations() {
  const d = integ.data;
  const body = $('#integrationsBody');
  if (d.engine !== 'agent') {
    body.innerHTML = `<div class="card"><p>Integrations, linked folders and commands need the <b>Claude engine</b>. You're on <code>${esc(state.config.provider)}</code>. Remove <code>CREW_PROVIDER</code>/<code>CREW_ENGINE</code> from <code>.env</code> (or set <code>CREW_ENGINE=agent</code>) and restart.</p></div>`;
    return;
  }
  const conns = d.integrations.map(it => `
    <div class="card conn" data-id="${esc(it.id)}">
      <div class="conn-head"><span class="conn-icon">${it.icon}</span><div><b>${esc(it.name)}</b> <span class="muted small">${esc(it.label)} · ${it.readonly ? '🔒 read-only' : 'read + write (writes need approval)'} · key ${esc(it.secretHint || 'none')}</span>
        <div class="small">${it.roles.length ? it.roles.map(r => `<span class="mini-chip">${state.byId[r]?.icon || ''} ${esc(state.byId[r]?.title || r)}</span>`).join(' ') : '<span class="muted">No specialist can use this yet</span>'}</div></div>
        <div class="conn-actions"><button class="ghost" data-act="test">Test</button><button class="ghost" data-act="edit">Edit</button><button class="ghost danger" data-act="remove">Remove</button></div></div>
      <div class="test-result small"></div>
    </div>`).join('') || '<p class="muted">No connections yet.</p>';

  const form = integ.adding ? integrationForm(integ.adding) : `
    <div class="add-row">${Object.entries(d.types).map(([k, t]) => `<button class="ghost" data-add="${k}">${t.icon} Add ${esc(t.label)}</button>`).join('')}</div>`;

  const access = state.roles.map(r => {
    const a = d.access[r.id] || { folders: [], commands: false };
    const g = d.grants[r.id] || {};
    const grants = [...(g.tools || []).map(v => ['tools', v]), ...(g.domains || []).map(v => ['domains', v])];
    const ints = d.integrations.filter(it => it.roles.includes(r.id));
    return `<div class="card access" data-role="${r.id}">
      <div class="conn-head"><span class="conn-icon">${r.icon}</span><div><b>${esc(r.title)}</b>
        <div class="small muted">${ints.length ? 'Integrations: ' + ints.map(i => `${i.icon} ${esc(i.name)}${i.readonly ? ' (read-only)' : ''}`).join(', ') : 'No integrations'}</div></div></div>
      <div class="folders">${a.folders.map((f, i) => `<div class="folder-row"><code>${esc(f.path)}</code>
          <label class="small"><input type="checkbox" data-write="${i}"${f.write ? ' checked' : ''}> can edit (with approval)</label>
          <button class="link" data-unlink="${i}">remove</button></div>`).join('') || '<div class="muted small">No folders linked</div>'}
        <div class="folder-add"><input type="text" placeholder="/absolute/path/to/your/project" data-newfolder><button class="ghost" data-link>Link folder</button></div>
      </div>
      <label class="small"><input type="checkbox" data-commands${a.commands ? ' checked' : ''}> Can run shell commands (you approve each one)</label>
      ${grants.length ? `<div class="grants small"><span class="muted">Always allowed:</span> ${grants.map(([k, v]) => `<span class="mini-chip">${esc(v.replace(/^edit:/, 'edit files in ').replace(/^mcp__([^_]+)__/, '$1 → '))} <button class="link" data-revoke="${esc(k)}|${esc(v)}">✕</button></span>`).join(' ')}</div>` : ''}
      <div class="access-status small muted"></div>
    </div>`;
  }).join('');

  body.innerHTML = `
    <h2>Connections</h2>
    <p class="muted small">Keys are stored only on this computer in <code>${esc(state.config.configDir)}</code> (owner-only file permissions). They're never shown again, never put in the company brain and never given to the AI. They're only used to connect.</p>
    ${conns}${form}
    <h2>What each specialist can access</h2>
    <p class="muted small">Specialists can read linked folders. Editing files, running commands, changing things in integrations and opening new websites always ask you first, unless you choose "always". <code>.env</code>, keys and credential files are always blocked.</p>
    ${access}`;
}
function integrationForm({ type, existing }) {
  const t = integ.data.types[type];
  const e = existing || {};
  return `<form class="card integ-form" data-type="${type}">
    <h3>${t.icon} ${existing ? 'Edit' : 'Add'} ${esc(t.label)}</h3>
    <p class="muted small">${esc(t.help)}</p>
    <label>Name<input name="name" value="${esc(e.name || t.label)}" maxlength="60"></label>
    ${(t.fields || []).map(f => `<label>${esc(f.label)}<input name="${f.key}" value="${esc(e[f.key] || '')}"></label>`).join('')}
    <label>${esc(t.secretLabel)}<input name="secret" type="password" autocomplete="off" placeholder="${existing ? 'leave empty to keep the current one' : ''}"></label>
    ${t.supportsReadonly ? `<label class="inline"><input type="checkbox" name="readonly"${e.readonly !== false ? ' checked' : ''}> Read-only (recommended: agents can look but never change anything)</label>` : ''}
    <div><div class="small muted">Which specialists may use it?</div>${roleChecks('roles', e.roles || [])}</div>
    <div class="form-actions"><button type="button" class="ghost" data-cancel>Cancel</button><button class="primary">Save</button></div>
    <div class="form-error small"></div>
  </form>`;
}
$('#integrationsBody').addEventListener('click', async e => {
  const t = e.target;
  if (t.dataset.add) { integ.adding = { type: t.dataset.add }; renderIntegrations(); $('.integ-form input[name=name]')?.focus(); return; }
  if (t.matches('[data-cancel]')) { integ.adding = null; renderIntegrations(); return; }
  const conn = t.closest('.conn');
  if (conn && t.dataset.act) {
    const id = conn.dataset.id;
    if (t.dataset.act === 'remove') {
      if (!confirm('Remove this connection? Its key is deleted from this computer.')) return;
      await api(`/api/integrations/${id}`, { method: 'DELETE' });
      integ.data = await api('/api/integrations'); renderIntegrations();
    } else if (t.dataset.act === 'edit') {
      const existing = integ.data.integrations.find(i => i.id === id);
      integ.adding = { type: existing.type, existing };
      renderIntegrations();
    } else if (t.dataset.act === 'test') {
      const out = conn.querySelector('.test-result');
      out.textContent = 'Testing…';
      const r = await api(`/api/integrations/${id}/test`, { method: 'POST' });
      out.textContent = (r.ok ? '✅ ' : '❌ ') + r.message;
    }
    return;
  }
  const card = t.closest('.access');
  if (!card) return;
  const role = card.dataset.role;
  const a = structuredClone(integ.data.access[role]);
  if (t.matches('[data-link]')) {
    const v = card.querySelector('[data-newfolder]').value.trim();
    if (!v) return;
    a.folders.push({ path: v, write: false });
  } else if (t.dataset.unlink !== undefined) {
    a.folders.splice(Number(t.dataset.unlink), 1);
  } else if (t.dataset.revoke) {
    const [kind, ...v] = t.dataset.revoke.split('|');
    await api(`/api/grants/${role}`, { method: 'DELETE', body: JSON.stringify({ kind, value: v.join('|') }) });
    integ.data = await api('/api/integrations'); renderIntegrations();
    return;
  } else return;
  await saveAccess(role, a, card);
});
$('#integrationsBody').addEventListener('change', async e => {
  const card = e.target.closest('.access');
  if (!card) return;
  const role = card.dataset.role;
  const a = structuredClone(integ.data.access[role]);
  if (e.target.dataset.write !== undefined) a.folders[Number(e.target.dataset.write)].write = e.target.checked;
  else if (e.target.matches('[data-commands]')) a.commands = e.target.checked;
  else return;
  await saveAccess(role, a, card);
});
$('#integrationsBody').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('[data-newfolder]')) { e.preventDefault(); e.target.nextElementSibling.click(); } });
async function saveAccess(role, a, card) {
  try {
    integ.data.access[role] = await api(`/api/access/${role}`, { method: 'PUT', body: JSON.stringify(a) });
    renderIntegrations();
  } catch (err) {
    card.querySelector('.access-status').textContent = '❌ ' + err.message;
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
  try {
    await api('/api/integrations', { method: 'POST', body: JSON.stringify(body) });
    integ.adding = null;
    integ.data = await api('/api/integrations');
    renderIntegrations();
  } catch (err) { f.querySelector('.form-error').textContent = '❌ ' + err.message; }
});
$('#integrationsBtn').addEventListener('click', openIntegrations);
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
