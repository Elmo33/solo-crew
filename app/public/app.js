// solo-crew UI: vanilla JS, no build step.
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const md = s => window.renderMarkdown(s);

const state = {
  roles: [],
  byId: {},
  current: null,
  thread: null,   // null = a new chat that hasn't been sent yet
  threads: {},    // role -> [{ id, title, updated, messages }]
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
// Specialists are collapsible: open one to see its chats and start a new one.
const expanded = new Set(JSON.parse(localStorage.getItem('crew.expanded') || '[]'));
const showAll = new Set();
const keyOf = (role, thread) => `${role}/${thread || 'new'}`;
const curKey = () => keyOf(state.current, state.thread);
const roleBusy = role => [...state.sending].some(k => k.startsWith(role + '/'));
const relTime = iso => {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (!iso || isNaN(s)) return '';
  return s < 60 ? 'now' : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : s < 604800 ? `${Math.floor(s / 86400)}d` : new Date(iso).toLocaleDateString();
};

const archivedChats = {};     // role -> [{ id, title, archivedAt }]
const openArchived = new Set(); // roles whose "Archived" section is expanded
const ARCHIVE_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2 3.5h12v2.5H2zM3 6v6.5h10V6M6.5 8.5h3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"/></svg>';
function threadsHtml(r) {
  const isBusy = t => t.busy || state.sending.has(keyOf(r.id, t.id));
  const list = (state.threads[r.id] || []).filter(t => t.messages || isBusy(t) || t.id === state.thread);
  const limit = showAll.has(r.id) ? Infinity : 6;
  const isNew = state.current === r.id && !state.thread;
  const arch = archivedChats[r.id] || [];
  return `<div class="threads" role="group" aria-label="${esc(r.title)} chats">
    <button class="thread new${isNew ? ' active' : ''}" data-new-chat="${r.id}">＋ New chat</button>
    ${list.slice(0, limit).map(t => {
      const active = state.current === r.id && state.thread === t.id;
      return `<div class="thread-row">
        <button class="thread${active ? ' active' : ''}${t.id === 'consults' ? ' consults' : ''}" data-thread="${r.id}|${t.id}" title="${esc(t.title)}"${active ? ' aria-current="page"' : ''}>
          <span class="t-title">${t.id === 'consults' ? '💬 ' : ''}${esc(t.title)}</span>
          ${isBusy(t) ? '<span class="dot busy"></span>' : `<span class="t-time">${relTime(t.updated)}</span>`}
        </button>
        ${isBusy(t) || t.id === 'consults' ? '' : `<button class="thread-archive" data-archive-thread="${r.id}|${t.id}" title="Archive chat" aria-label="Archive chat: ${esc(t.title)}">${ARCHIVE_ICON}</button>`}
      </div>`;
    }).join('')}
    ${list.length > limit ? `<button class="thread more" data-show-all="${r.id}">Show all ${list.length} chats</button>` : ''}
    ${arch.length ? `<button class="thread more" data-toggle-archived="${r.id}" aria-expanded="${openArchived.has(r.id)}">${openArchived.has(r.id) ? '▾' : '▸'} Archived (${arch.length})</button>` : ''}
    ${arch.length && openArchived.has(r.id) ? arch.map(t => `<div class="thread-row archived">
        <span class="thread" title="${esc(t.title)}"><span class="t-title">${esc(t.title)}</span></span>
        <button class="link small thread-restore" data-restore-thread="${r.id}|${t.id}">Restore</button>
      </div>`).join('') : ''}
  </div>`;
}

function renderRoles() {
  const groups = {};
  for (const r of state.roles) (groups[r.group] ||= []).push(r);
  $('#roles').innerHTML = Object.entries(groups).map(([g, rs]) => `
    <div class="group" data-group="${esc(g)}"><div class="group-name">${esc(g)}</div>
      ${rs.map(r => {
        const open = expanded.has(r.id);
        return `<div class="member${open ? ' open' : ''}">
        <button class="role ${r.id === state.current ? 'active' : ''}" data-role="${r.id}" aria-expanded="${open}" title="${esc(r.tagline)}">
          <span class="role-icon">${r.icon}</span>
          <span class="role-text"><span class="role-name">${esc(r.title)}</span><span class="role-tag">${esc(r.tagline)}</span></span>
          ${roleBusy(r.id) ? '<span class="dot busy" title="working…"></span>' : ''}
          ${r.inbox ? `<span class="badge clickable" data-inbox="${r.id}" title="Open ${r.inbox} inbox task${r.inbox > 1 ? 's' : ''}">${r.inbox}</span>` : ''}
          <span class="chev" aria-hidden="true">›</span>
        </button>
        ${open ? threadsHtml(r) : ''}
      </div>`;
      }).join('')}
    </div>`).join('');
  updateInboxBtn();
}

async function loadThreads(role) {
  const [list, arch] = await Promise.all([api(`/api/threads/${role}`), api(`/api/threads/${role}/archived`).catch(() => [])]);
  state.threads[role] = list;
  archivedChats[role] = arch;
  return list;
}
async function archiveChat(role, id) {
  if (state.sending.has(keyOf(role, id))) return toast('Stop the reply first');
  let res;
  try { res = await api(`/api/threads/${role}/${id}`, { method: 'DELETE' }); } catch (e) { return toast(e.message, true); }
  const list = await loadThreads(role);
  if (state.current === role && state.thread === id) {
    const next = list.find(t => t.messages && t.id !== 'consults');
    await openChat(role, next ? next.id : null);
  } else renderRoles();
  if (res.archived) actionToast('Chat archived', [{ label: 'Undo', act: 'restoreChat', role, id: res.archived }]);
}
async function restoreChat(role, archivedId) {
  let res;
  try { res = await api(`/api/threads/${role}/archived/${archivedId}/restore`, { method: 'POST' }); } catch (e) { return toast(e.message, true); }
  await loadThreads(role);
  return openChat(role, res.id);
}
function saveExpanded() { localStorage.setItem('crew.expanded', JSON.stringify([...expanded])); }

async function refreshRoles() {
  state.roles = await api('/api/roles');
  state.byId = Object.fromEntries(state.roles.map(r => [r.id, r]));
  if (state.current && !state.byId[state.current]) { state.current = 'chief-of-staff'; state.thread = null; } // that specialist was switched off
  await Promise.all([...expanded].filter(r => state.byId[r]).map(loadThreads));
  renderRoles();
  if (state.current) renderHints();
}

$('#roles').addEventListener('click', async e => {
  const ib = e.target.closest('[data-inbox]');
  if (ib) { e.stopPropagation(); return openInbox(ib.dataset.inbox); }
  const nc = e.target.closest('[data-new-chat]');
  if (nc) return openChat(nc.dataset.newChat, null);
  const ar = e.target.closest('[data-archive-thread]');
  if (ar) { e.stopPropagation(); const [role, id] = ar.dataset.archiveThread.split('|'); return archiveChat(role, id); }
  const rs = e.target.closest('[data-restore-thread]');
  if (rs) { const [role, id] = rs.dataset.restoreThread.split('|'); return restoreChat(role, id); }
  const ta = e.target.closest('[data-toggle-archived]');
  if (ta) { const role = ta.dataset.toggleArchived; if (!openArchived.delete(role)) openArchived.add(role); return renderRoles(); }
  const th = e.target.closest('[data-thread]');
  if (th) { const [role, id] = th.dataset.thread.split('|'); return openChat(role, id); }
  const more = e.target.closest('[data-show-all]');
  if (more) { showAll.add(more.dataset.showAll); return renderRoles(); }
  const btn = e.target.closest('[data-role]');
  if (!btn) return;
  const role = btn.dataset.role;
  if (expanded.has(role) && role === state.current) { expanded.delete(role); saveExpanded(); return renderRoles(); }
  expanded.add(role); saveExpanded();
  const list = await loadThreads(role);
  if (role !== state.current) {
    const last = localStorage.getItem(`crew.thread.${role}`);
    const pick = list.find(t => t.id === last && t.messages) || list.find(t => t.messages && t.id !== 'consults');
    return openChat(role, pick ? pick.id : null);
  }
  renderRoles();
});

// --------------------------------------------------------------- chat
const drafts = {}; // unsent text per chat
// Backwards-compatible entry point: open a specialist's most recent chat.
async function selectRole(id) {
  if (!expanded.has(id)) { expanded.add(id); saveExpanded(); }
  const list = state.threads[id] || await loadThreads(id);
  const last = localStorage.getItem(`crew.thread.${id}`);
  const pick = state.current === id && (state.thread === null || list.some(t => t.id === state.thread)) ? state.thread
    : (list.find(t => t.id === last && t.messages) || list.find(t => t.messages && t.id !== 'consults'))?.id ?? null;
  return openChat(id, pick);
}

async function openChat(role, thread) {
  if (!(await confirmLeaveBrain())) return;
  if (state.current) drafts[curKey()] = $('#input').value;
  state.current = role;
  state.thread = thread;
  if (!expanded.has(role)) { expanded.add(role); saveExpanded(); }
  if (!state.threads[role]) await loadThreads(role);
  $('#input').value = drafts[curKey()] || '';
  autosize();
  localStorage.setItem('crew.role', role);
  if (thread) localStorage.setItem(`crew.thread.${role}`, thread);
  showView('chat');
  document.body.classList.remove('nav-open');
  const r = state.byId[role];
  const t = (state.threads[role] || []).find(x => x.id === thread);
  $('#chatView').dataset.group = r.group;
  $('#roleIcon').textContent = r.icon;
  $('#roleTitle').textContent = thread ? (t?.title || 'Chat') : 'New chat';
  $('#roleTagline').textContent = `${r.title}: ${r.tagline}`;
  $('#renameChatBtn').hidden = !thread || thread === 'consults';
  $('#archiveChatBtn').hidden = !thread;
  $('#input').placeholder = `Message ${r.title}…`;
  renderRoles();
  ($('#roles .thread.active') || $('#roles .role.active'))?.scrollIntoView({ block: 'nearest' });
  renderHints();
  renderTray();
  $('#filesPanel').hidden = true;
  const box = $('#messages');
  let notFound = false;
  const convo = thread ? await api(`/api/threads/${role}/${thread}`).catch(e => { notFound = /not found/i.test(e.message); return { messages: [] }; }) : { messages: [] };
  if (state.current !== role || state.thread !== thread) return;
  box.innerHTML = '';
  if (notFound) {
    // Say so instead of quietly showing a different chat.
    if (localStorage.getItem(`crew.thread.${role}`) === thread) localStorage.removeItem(`crew.thread.${role}`);
    $('#roleTitle').textContent = 'Chat not found';
    $('#renameChatBtn').hidden = true;
    $('#archiveChatBtn').hidden = true;
    box.innerHTML = `<div class="empty"><div class="head-avatar">${r.icon}</div><h2>Chat not found</h2>
      <p class="muted">This ${esc(r.title)} chat isn't in this project. It may have been archived (see Archived under ${esc(r.title)} in the sidebar) or belong to another project.</p>
      <p><button class="ghost" data-new-chat="${r.id}">Start a new chat</button></p></div>`;
    box.querySelector('[data-new-chat]').onclick = () => openChat(role, null);
    return updateComposer();
  }
  if (!convo.messages.length) box.innerHTML = emptyState(r, !thread);
  const live = state.sending.has(curKey()) || convo.busy;
  appendConversation(box, convo.messages, live);
  if (live) box.appendChild(pendingEl(curKey()));
  scrollDown(true);
  updateComposer();
  updateTwinPill();
  $('#input').focus();
}

function emptyState(r, fresh) {
  const extra = r.id === 'chief-of-staff' && state.config?.unfilled
    ? '<p>Your company brief is still empty. Say <b>"let\'s set up the company brief"</b> and I\'ll interview you; every specialist reads it.</p>' : '';
  return `<div class="empty"><div class="head-avatar">${r.icon}</div><h2>${esc(r.title)}</h2><p class="muted">${esc(r.tagline)}.</p>${extra}
    ${fresh ? '<p class="muted small">New chat. It starts from the shared brain (everything the team knows) instead of an old chat history, so it\'s quicker and cheaper.</p>' : ''}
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
    } else if (ev.type === 'route') {
      parts.push(routeHtml(ev));
    } else if (ev.type === 'search') {
      parts.push(`<div class="chip">🔎 Searched the web: ${esc(ev.query)}</div>`);
    } else if (ev.type === 'memory') {
      parts.push(`<div class="chip">💾 Saved to <code>${esc(ev.file)}</code>${ev.file === 'decisions.md' ? ': ' + esc(ev.summary) : ''}</div>`);
    }
  }
  return parts.join('');
}

// ---- routing: who should handle a request
const routeReg = [];
const roleName = id => { const r = state.byId[id]; return r ? `${r.icon} ${esc(r.title)}` : esc(id); };
const namesOf = ids => ids.map(roleName).join(ids.length > 2 ? ', ' : ' and ');
function routeHtml(ev) {
  const i = routeReg.push(ev) - 1;
  const btn = (kind, label, cls = 'ghost') => `<button class="${cls}" data-route="${i}|${kind}">${label}</button>`;
  const why = ev.reason ? `<span class="muted small">${esc(ev.reason)}</span>` : '';
  const on = ev.roles.filter(id => !(ev.missing || []).some(m => m.id === id));
  if (ev.missing?.length) {
    const names = ev.missing.map(m => `${m.icon} ${esc(m.title)}`).join(' and ');
    const next = ev.action === 'transfer' ? 'and hand this over' : ev.action === 'discussion' ? 'and open the discussion' : 'and ask';
    return `<div class="route-card" data-group="${esc(state.byId[ev.from]?.group || 'Other')}"><div>🧩 <b>${names} ${ev.missing.length > 1 ? "aren't" : "isn't"} on your team yet.</b> ${why}</div>
      <div class="inline-form">${btn('add', `Add ${ev.missing.length > 1 ? 'them' : esc(ev.missing[0].title)} ${next}`, 'primary')}</div></div>`;
  }
  if (ev.action === 'transfer' && ev.auto) {
    return `<div class="route-card"><div>➡️ Passed to <b>${roleName(on[0])}</b>. ${why}</div><div class="inline-form">${btn('open', `Open ${esc(state.byId[on[0]]?.title || on[0])}'s chat`)}</div></div>`;
  }
  if (ev.action === 'transfer') {
    return `<div class="route-card"><div>🤝 <b>${roleName(on[0])}</b> is better placed for this. ${why}</div>
      <div class="inline-form">${btn('transfer', `Hand over to ${esc(state.byId[on[0]]?.title || on[0])}`, 'primary')}${btn('opinions', 'Get their opinion here')}</div></div>`;
  }
  if (ev.action === 'discussion') {
    return `<div class="route-card"><div>🗣 A discussion between ${namesOf(on)} would help. ${why}</div><div class="inline-form">${btn('discussion', 'Open the discussion', 'primary')}</div></div>`;
  }
  return `<div class="route-card"><div>💬 ${namesOf(on)} could weigh in. ${why}</div><div class="inline-form">${btn('opinions', `Get ${on.length > 1 ? 'their opinions' : 'their opinion'}`, 'primary')}</div></div>`;
}
// Same rule as titleFrom() in brain.js.
const titleOf = text => { const t = String(text || '').replace(/\s+/g, ' ').trim(); return !t ? 'New chat' : t.length > 48 ? t.slice(0, 47).replace(/\s+\S*$/, '') + '…' : t; };
// Stable id of a hand-off, stored on the chat it creates.
const routeKeyOf = ev => { let h = 5381; for (const c of `${ev.from}|${(ev.roles || [])[0]}|${ev.brief || ''}|${ev.request || ''}`) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0; return 'r-' + h.toString(36); };
async function runRoute(ev, kind) {
  const on = ev.roles.filter(id => state.byId[id]);
  const from = state.byId[ev.from];
  if (kind === 'add') {
    try {
      for (const m of ev.missing) await api('/api/team/add', { method: 'POST', body: JSON.stringify({ id: m.id }) });
      await refreshRoles();
      toast(`Added ${ev.missing.map(m => m.title).join(' and ')} to your team`);
    } catch (e) { return toast(e.message, true); }
    return runRoute({ ...ev, missing: [], roles: ev.roles }, ev.action);
  }
  const text = `${(ev.request || '').trim() || ev.brief}${ev.brief && ev.request ? `\n\n---\n_From ${from?.title || ev.from}:_ ${ev.brief}` : ''}`;
  if (kind === 'open') {
    // The chat this hand-off created, not whichever chat happens to be first.
    // (Older hand-offs have no routeKey: match the title instead.)
    const list = await loadThreads(on[0]);
    const mine = list.find(t => t.routeKey === routeKeyOf(ev)) || list.find(t => t.title === titleOf(text));
    return openChat(on[0], (mine || list.find(t => (t.messages || t.busy) && t.id !== 'consults'))?.id ?? null);
  }
  if (kind === 'transfer') {
    const to = on[0];
    if (!to) return;
    await openChat(to, null);
    return send(text, { routeKey: routeKeyOf(ev) });
  }
  const mentions = on.map(id => `@${id}`).join(' ');
  if (state.current !== ev.from) await selectRole(ev.from);
  if (kind === 'opinions') return send(`Please get ${mentions}'s opinion on this${ev.brief ? `: ${ev.brief}` : ''}. Then give me your recommendation.`);
  if (kind === 'discussion') {
    const t = await api(`/api/threads/${ev.from}`, { method: 'POST', body: JSON.stringify({ title: `Discussion: ${(ev.brief || ev.request || '').replace(/\s+/g, ' ').slice(0, 40)}` }) });
    await loadThreads(ev.from);
    await openChat(ev.from, t.id);
    return send(`Run a discussion between ${mentions} on:\n\n${ev.brief || ev.request}\n\nAsk each for their view with ask_colleague, sharing the earlier answers with the next one. If they disagree, do one more round. Then summarise where they agree, where they don't, and your recommendation.`);
  }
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
      + (m.error ? `<div class="stopped-note">No reply (${esc(m.error)}). The next message includes it.</div>`
        : m.stopped ? '<div class="stopped-note">Stopped before a reply. The next message includes it.</div>'
        : m.interrupted ? '<div class="stopped-note">Interrupted before a reply (solo-crew restarted). The next message includes it.</div>' : '');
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
function pendingEl(key) {
  const p = pending[key] || { events: [] };
  const r = state.byId[key.split('/')[0]];
  const el = document.createElement('div');
  el.className = 'msg assistant pending';
  el.id = 'pending';
  el.dataset.group = r.group;
  if (p.reviewing) {
    // Twin is looking at the reply (or the specialist is revising after its feedback).
    el.className = 'msg twin-status';
    el.innerHTML = `<span class="spinner"></span> ${p.reviewing === 'revising' ? `${esc(r.title)} is revising after ${esc(twinName())}'s feedback…` : `${esc(twinName())} is reviewing…`}`;
    return el;
  }
  el.innerHTML = `<div class="avatar">${r.icon}</div><div class="body">${eventsHtml(p.events)}
    ${p.thinking ? `<div class="bubble md thinking-text">${md(p.thinking)}</div>` : ''}
    <div class="bubble typing"><span></span><span></span><span></span></div></div>`;
  return el;
}
function refreshPending(key) {
  if (curKey() !== key) return;
  const old = $('#pending');
  const el = pendingEl(key);
  if (old) old.replaceWith(el); else $('#messages').appendChild(el);
  scrollDown();
}

function scrollDown(force) {
  const box = $('#messages');
  const near = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
  if (force || near) box.scrollTop = box.scrollHeight;
}

function updateComposer() {
  const busy = state.sending.has(curKey());
  $('#sendBtn').disabled = !busy && !state.config?.configured;
  $('#sendBtn').textContent = busy ? 'Stop' : 'Send';
  $('#sendBtn').classList.toggle('stop', busy);
}

async function send(text, { routeKey = '' } = {}) {
  const roleId = state.current;
  const tray = trays[roleId] || [];
  const files = tray.filter(f => f.status === 'ready').map(f => ({ name: f.name, path: f.path, size: f.size, type: f.type, private: Boolean(f.private) }));
  if ((!text.trim() && !files.length) || state.sending.has(curKey())) return;
  if (tray.some(f => f.status === 'uploading')) { toast('Wait for the files to finish uploading'); return; }
  // A new chat is only created when its first message is sent.
  if (!state.thread) {
    const t = await api(`/api/threads/${roleId}`, { method: 'POST', body: JSON.stringify(routeKey ? { routeKey } : {}) });
    state.thread = t.id;
    localStorage.setItem(`crew.thread.${roleId}`, t.id);
    (state.threads[roleId] ||= []).unshift({ ...t, title: text.trim() ? text.trim().slice(0, 48) : 'New chat', messages: 1 });
    $('#roleTitle').textContent = state.threads[roleId][0].title;
    $('#renameChatBtn').hidden = false;
    $('#archiveChatBtn').hidden = false;
  }
  const threadId = state.thread;
  const key = keyOf(roleId, threadId);
  trays[roleId] = [];
  renderTray();
  state.sending.add(key);
  pending[key] = { events: [] };
  const box = $('#messages');
  box.querySelector('.empty')?.remove();
  box.appendChild(messageEl({ role: 'user', text, attachments: files }));
  refreshPending(key);
  scrollDown(true);
  updateComposer(); renderRoles();

  let finalMsg = null;
  let twinSeen = false; // Twin reviewed this turn: the chat is reloaded from the server at the end
  const ac = new AbortController();
  pending[key].abort = () => {
    fetch(`/api/chat/${roleId}/stop`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ thread: threadId }) }).catch(() => {});
    ac.abort();
  };
  try {
    const res = await fetch(`/api/chat/${roleId}`, {
      method: 'POST', headers: HEADERS, signal: ac.signal,
      body: JSON.stringify({ text, thread: threadId, attachments: files.map(f => f.path), privateAttachments: files.filter(f => f.private).map(f => f.path) }),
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
        if (ev.type === 'done') {
          finalMsg = { role: 'assistant', text: ev.text, events: ev.events };
          // With Twin on, the stream goes on after the reply: show it now, then "reviewing…".
          if (twinOnFor(roleId)) {
            twinSeen = true;
            const abort = pending[key].abort;
            pending[key] = { events: [], reviewing: true, abort };
            if (curKey() === key) { $('#pending')?.remove(); box.appendChild(messageEl(finalMsg)); refreshPending(key); }
          }
        }
        else if (ev.type === 'echo_verdict') { twinSeen = true; pending[key].reviewing = ev.verdict === 'changes' ? 'revising' : true; refreshPending(key); }
        else if (ev.type === 'echo_error') { twinSeen = true; toast(`${twinName()} couldn't review: ${ev.error}`, true); }
        else if (ev.type === 'error') throw new Error(ev.error);
        else if (ev.type === 'thinking') { pending[key].thinking = ev.text; refreshPending(key); }
        else if (ev.type === 'approval_request') showApproval(ev);
        else if (ev.type === 'approval_done') closeApproval(ev.id);
        else { pending[key].events.push(ev); refreshPending(key); }
      }
    }
    if (!finalMsg) throw new Error('Connection closed before the reply finished.');
  } catch (e) {
    finalMsg = ac.signal.aborted
      ? { role: 'assistant', text: '_Stopped. Your message is kept: send a follow-up to correct or add to it._', events: pending[key].events, error: true }
      : { role: 'assistant', text: `⚠️ **Something went wrong:** ${e.message}`, events: pending[key].events, error: true };
  } finally {
    state.sending.delete(key);
    delete pending[key];
  }
  // If you're looking at a colleague's "Questions from colleagues" chat, show the new exchange.
  const consulted = (finalMsg.events || []).some(ev => ev.type === 'consult_end' && ev.to === state.current);
  if (curKey() !== key && consulted && state.thread === 'consults' && !state.sending.has(curKey())) openChat(state.current, 'consults');
  if (twinSeen) {
    // The saved chat has Twin's verdicts and the revision: show it as stored.
    await loadTwin();
    if (curKey() === key) { await openChat(roleId, threadId); twinNudge(); }
  } else if (curKey() === key) {
    $('#pending')?.remove();
    const el = messageEl(finalMsg);
    if (finalMsg.error) el.classList.add('error');
    box.appendChild(el);
    scrollDown(true);
    updateComposer();
  }
  refreshRoles();
  loadConfig();
  // The Chief of Staff passed this on: move the founder to that specialist,
  // unless they've already gone somewhere else.
  const auto = !finalMsg.error && (finalMsg.events || []).find(ev => ev.type === 'route' && ev.auto && !ev.missing?.length);
  if (auto && curKey() === key) {
    await new Promise(r => setTimeout(r, 900));
    if (curKey() === key) runRoute(auto, 'transfer');
  }
}

$('#composer').addEventListener('submit', e => {
  e.preventDefault();
  if (state.sending.has(curKey())) {
    if (e.submitter === $('#sendBtn')) pending[curKey()]?.abort?.();
    return;
  }
  const input = $('#input');
  const text = input.value;
  const ready = (trays[state.current] || []).some(f => f.status === 'ready');
  if (!text.trim() && !ready) return;
  input.value = ''; autosize();
  drafts[curKey()] = '';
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

$('#newChatBtn').addEventListener('click', () => openChat(state.current, null));
$('#renameChatBtn').addEventListener('click', async () => {
  const t = (state.threads[state.current] || []).find(x => x.id === state.thread);
  const title = prompt('Name this chat', t?.title || '');
  if (title === null || !title.trim()) return;
  await api(`/api/threads/${state.current}/${state.thread}`, { method: 'PATCH', body: JSON.stringify({ title }) });
  await loadThreads(state.current);
  $('#roleTitle').textContent = title.trim();
  renderRoles();
});
// One click, no confirm: the toast has Undo and the sidebar has "Archived".
$('#archiveChatBtn').addEventListener('click', () => archiveChat(state.current, state.thread));

// -------------------------------------------------------------- brain
function showView(v) {
  $('#chatView').hidden = v !== 'chat';
  $('#brainView').hidden = v !== 'brain';
  $('#integrationsView').hidden = v !== 'integrations';
  $('#memoryView').hidden = v !== 'memory';
  $('#twinView').hidden = v !== 'twin';
  $('#twinBtn').classList.toggle('active', v === 'twin');
  $('#memoryBtn').classList.toggle('active', v === 'memory');
  for (const k of ['today', 'pipeline', 'auto', 'team']) {
    $(`#${k}View`).hidden = v !== k;
    $(`#${k}Btn`).classList.toggle('active', v === k);
  }
  if (v !== 'chat') { state.current && document.querySelectorAll('#roles .active').forEach(el => el.classList.remove('active')); }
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
for (const el of [...['#menuBtn', '#menuBtn2', '#menuBtn3', '#menuBtn4'].map($), ...document.querySelectorAll('.menu-btn')]) el.addEventListener('click', e => { e.stopPropagation(); document.body.classList.toggle('nav-open'); });
$('#main').addEventListener('click', () => document.body.classList.remove('nav-open'));

// ------------------------------------------------------------- config
async function loadConfig() {
  const c = state.config = await api('/api/config');
  setAutonomyPill(c.fullAutonomy);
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

// ------------------------------------------------------------ projects
// One folder = one project (like an IDE). Each project has its own brain,
// chats, files, access, grants, scope and automations; founder.md and
// private.md are shared. Switching reloads the page.
const PROJECT_COLORS = ['#e4572e', '#29335c', '#f3a712', '#a8c686', '#669bbc', '#8e44ad', '#16a085', '#d35400'];
const colorIdx = p => String(Math.max(0, PROJECT_COLORS.indexOf(p?.color)));
const activeProject = () => state.projects.projects.find(p => p.id === state.projects.active);
const projectById = id => state.projects.projects.find(p => p.id === id);

// C:\Users\me\dev\work\audio-twin -> C:\Users\…\audio-twin
function midTrunc(full, max = 30) {
  if (full.length <= max) return full;
  const sep = full.includes('\\') ? '\\' : '/';
  const parts = full.split(sep);
  const last = parts.pop();
  const head = parts.slice(0, 2).join(sep);
  const s = `${head}${sep}…${sep}${last}`;
  return s.length <= max + 8 ? s : `…${full.slice(-max)}`;
}
function folderLabel(p) {
  if (!p.folders.length) return { text: 'No folder' };
  if (p.folderStatus?.[0] && !p.folderStatus[0].exists) return { text: 'Folder not found', missing: true, title: p.folders[0] };
  return { text: midTrunc(p.folders[0]) + (p.folders.length > 1 ? ` +${p.folders.length - 1}` : ''), title: p.folders.join('\n') };
}

async function loadProjects() {
  const d = state.projects = await api('/api/projects');
  const active = activeProject();
  $('#projectName').textContent = active?.name || 'Project';
  $('#projectDot').dataset.c = colorIdx(active);
  document.title = `${active?.name || 'solo-crew'} · solo-crew`;
  renderFolderBanner();
  $('#welcome').hidden = !active?.placeholder;
  // `solo-crew <folder>` with a folder no project has: open it as a project, no questions
  if (d.launch && !sessionStorage.getItem('crew.launchAsked')) {
    sessionStorage.setItem('crew.launchAsked', '1');
    await openFolder(d.launch);
  }
}
function reloadApp() { localStorage.removeItem('crew.role'); location.reload(); }

// A toast that survives the reload after a switch (Rename / Undo buttons).
const TOAST_ACTIONS = {
  rename: a => renameProject(a.id),
  undo: a => undoNewProject(a.id, a.prev),
  restoreChat: a => restoreChat(a.role, a.id),
};
function actionToast(text, actions = []) {
  const el = document.createElement('div');
  el.className = 'toast' + (actions.length ? ' with-actions' : '');
  el.append(text);
  for (const a of actions) {
    const b = document.createElement('button');
    b.className = 'toast-act';
    b.textContent = a.label;
    b.onclick = () => { el.remove(); TOAST_ACTIONS[a.act]?.(a); };
    el.append(b);
  }
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), actions.length ? 12000 : 2600);
}
function flashAfterReload(text, actions = []) { sessionStorage.setItem('crew.flash', JSON.stringify({ text, actions })); }
function showFlash() {
  const raw = sessionStorage.getItem('crew.flash');
  if (!raw) return;
  sessionStorage.removeItem('crew.flash');
  try { const m = JSON.parse(raw); actionToast(m.text, m.actions); } catch {}
}

// ---- the header control and its menu
function closeProjectMenus() {
  $('#projectMenu').hidden = true;
  $('#rowMenu').hidden = true;
  $('#helpMenu').hidden = true;
  $('#projectBtn').setAttribute('aria-expanded', 'false');
}
function renderProjectMenu() {
  const d = state.projects;
  const rows = d.recent.map(projectById).filter(Boolean);
  $('#projectMenu').innerHTML = `
    <button class="ghost menu-item" data-proj="open" role="menuitem"><span>📂 Open folder…</span><kbd>Ctrl+O</kbd></button>
    <button class="ghost menu-item" data-proj="new" role="menuitem"><span>＋ New project without a folder…</span></button>
    <div class="menu-sep" role="separator"></div>
    <div class="menu-label">Recent</div>
    ${rows.map(recentRow).join('') || '<div class="muted small menu-empty">No recent projects</div>'}
    <div class="menu-sep" role="separator"></div>
    <button class="ghost menu-item" data-proj="all" role="menuitem"><span>All projects…</span></button>
    <button class="ghost menu-item" data-proj="settings" role="menuitem"><span>⚙ Project settings…</span></button>`;
}
function recentRow(p) {
  const cur = p.id === state.projects.active;
  const f = folderLabel(p);
  return `<div class="recent-row${cur ? ' current' : ''}" data-pid="${esc(p.id)}" role="menuitemradio" aria-checked="${cur}" tabindex="0">
    <span class="check" aria-hidden="true">${cur ? '✓' : ''}</span>
    <span class="r-name"><span class="proj-dot" data-c="${colorIdx(p)}" aria-hidden="true"></span>${esc(p.name)}${f.missing ? ' <span class="warn-ic" title="Folder not found">⚠</span>' : ''}${cur && state.projects.busy ? ' <span class="spin-dot" title="A specialist is working"></span>' : ''}</span>
    <span class="r-path${f.missing ? ' missing' : ''}" title="${esc(f.title || '')}">${esc(f.text)}</span>
    <button class="ghost r-more" data-rowmenu="${esc(p.id)}" aria-label="More for ${esc(p.name)}" title="Rename, show in Explorer, archive">⋯</button>
  </div>`;
}
function showRowMenu(id, x, y) {
  const p = projectById(id);
  if (!p) return;
  const cur = p.id === state.projects.active;
  const hasFolder = p.folderStatus?.some(f => f.exists);
  const m = $('#rowMenu');
  m.innerHTML = `
    <button class="ghost" data-row="rename" role="menuitem">Rename…</button>
    <button class="ghost" data-row="reveal" role="menuitem"${hasFolder ? '' : ' disabled title="No folder to show"'}>Show in Explorer</button>
    ${cur ? '' : '<button class="ghost" data-row="hide" role="menuitem">Remove from recent</button>'}
    <button class="ghost" data-row="archive" role="menuitem">Archive</button>`;
  m.dataset.pid = id;
  m.hidden = false;
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.min(x, innerWidth - r.width - 8)}px`;
  m.style.top = `${Math.min(y, innerHeight - r.height - 8)}px`;
}

$('#projectBtn').addEventListener('click', e => {
  e.stopPropagation();
  const open = $('#projectMenu').hidden;
  closeProjectMenus();
  if (!open) return;
  renderProjectMenu();
  $('#projectMenu').hidden = false;
  $('#projectBtn').setAttribute('aria-expanded', 'true');
});
document.addEventListener('click', e => {
  if (!e.target.closest('#projectMenu, #rowMenu, #projectBtn, #helpMenu, #helpBtn')) closeProjectMenus();
});
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o') { e.preventDefault(); openFolder(); }
  else if (e.key === 'Escape') closeProjectMenus();
});
$('#projectMenu').addEventListener('click', async e => {
  const more = e.target.closest('[data-rowmenu]');
  if (more) { e.stopPropagation(); const r = more.getBoundingClientRect(); return showRowMenu(more.dataset.rowmenu, r.left, r.bottom + 2); }
  const row = e.target.closest('[data-pid]');
  if (row) {
    closeProjectMenus();
    if (row.dataset.pid !== state.projects.active) await switchProject(row.dataset.pid);
    return;
  }
  const b = e.target.closest('[data-proj]');
  if (!b) return;
  closeProjectMenus();
  if (b.dataset.proj === 'open') return openFolder();
  if (b.dataset.proj === 'new') return newProject();
  if (b.dataset.proj === 'all') return openAllProjects();
  if (b.dataset.proj === 'settings') return openProjectSettings();
});
$('#projectMenu').addEventListener('keydown', e => {
  const row = e.target.closest('[data-pid]');
  if (row && e.target === row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); row.click(); }
});
$('#projectMenu').addEventListener('contextmenu', e => {
  const row = e.target.closest('[data-pid]');
  if (!row) return;
  e.preventDefault();
  e.stopPropagation();
  showRowMenu(row.dataset.pid, e.clientX, e.clientY);
});
$('#rowMenu').addEventListener('click', async e => {
  const b = e.target.closest('[data-row]');
  if (!b || b.disabled) return;
  const id = $('#rowMenu').dataset.pid;
  closeProjectMenus();
  if (b.dataset.row === 'rename') return renameProject(id);
  if (b.dataset.row === 'reveal') return revealProject(id);
  if (b.dataset.row === 'archive') return archiveProject(id);
  if (b.dataset.row === 'hide') {
    try { await api(`/api/projects/${id}`, { method: 'PATCH', body: JSON.stringify({ hideRecent: true }) }); await loadProjects(); }
    catch (err) { toast(err.message, true); }
  }
});

// ---- actions
async function switchProject(id) {
  try {
    const was = projectById(id);
    await api(`/api/projects/${id}/activate`, { method: 'POST' });
    if (was?.archived) flashAfterReload(`Restored ${was.name} from archive`);
    reloadApp();
  } catch (e) { toast(e.message, true); }
}

// Native folder picker (runs on this machine). null = cancelled.
let picking = false;
async function pickPath() {
  if (picking) return null;
  picking = true;
  try {
    const r = await api('/api/projects/pick-folder', { method: 'POST' });
    if (r.path) return r.path;
    if (r.unsupported) {
      const v = prompt(`The folder picker isn't available here (${r.reason}). Paste the folder's full path:`);
      return v && v.trim() ? v.trim() : null;
    }
    return null;
  } finally { picking = false; }
}

// "Open folder…": opens the folder's project, or creates one named after it.
async function openFolder(folder) {
  closeProjectMenus();
  try {
    folder = folder || await pickPath();
    if (!folder) return;
    const before = state.projects.active;
    let d = await api('/api/projects/open-folder', { method: 'POST', body: JSON.stringify({ path: folder }) });
    if (d.ask === 'contains') {
      const choice = await askContains(d);
      if (!choice) return;
      d = await api('/api/projects/open-folder', { method: 'POST', body: JSON.stringify({ path: d.folder, choice }) });
    }
    if (d.action === 'created') flashAfterReload(`New project from ${d.name}`, [{ label: 'Rename', act: 'rename', id: d.id }, { label: 'Undo', act: 'undo', id: d.id, prev: d.previous }]);
    else if (d.action === 'restored') flashAfterReload(`Restored ${d.name} from archive`);
    else if (d.action === 'parent') flashAfterReload(`This folder is part of ${d.name}`);
    else flashAfterReload(`Opened ${d.name}`);
    if (d.active !== before || d.action === 'created') reloadApp();
    else { showFlash(); await loadProjects(); }
  } catch (e) { toast(e.message, true); }
}
function askContains(d) {
  return new Promise(resolve => {
    const m = $('#projectModal');
    const names = d.candidates.map(c => `<b>${esc(c.name)}</b>'s`).join(' and ');
    m.innerHTML = `<div class="modal-card">
      <h2 id="projectModalTitle">Open ${esc(d.folder.split(/[\\/]/).pop() || d.folder)}</h2>
      <p>This folder contains ${names} folder.</p>
      <div class="modal-actions">
        <button class="ghost" data-c="">Cancel</button>
        <button class="ghost" data-c="new">Create new project</button>
        ${d.candidates.map(c => `<button class="primary" data-c="${esc(c.id)}">Open ${esc(c.name)}</button>`).join('')}
      </div></div>`;
    m.hidden = false;
    m.onclick = e => {
      const b = e.target.closest('[data-c]');
      if (!b && e.target !== m) return;
      m.hidden = true;
      m.onclick = null;
      resolve(b?.dataset.c || null);
    };
  });
}
async function undoNewProject(id, prev) {
  try {
    await api(`/api/projects/${id}`, { method: 'DELETE', body: JSON.stringify({ switchTo: prev || '' }) });
    reloadApp();
  } catch (e) { toast(e.message, true); }
}
async function newProject() {
  const name = prompt('Name of the new project:');
  if (!name || !name.trim()) return;
  try {
    const d = await api('/api/projects', { method: 'POST', body: JSON.stringify({ name, folders: [] }) });
    await switchProject(d.created);
  } catch (e) { toast(e.message, true); }
}
async function renameProject(id) {
  const p = projectById(id);
  if (!p) return;
  const name = prompt(`Rename ${p.name} to:`, p.name);
  if (!name || !name.trim() || name.trim() === p.name) return;
  try {
    await api(`/api/projects/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) });
    await loadProjects();
    toast(`Renamed to ${name.trim()}`);
  } catch (e) { toast(e.message, true); }
}
async function revealProject(id) {
  try { await api(`/api/projects/${id}/reveal`, { method: 'POST' }); }
  catch (e) { toast(e.message, true); }
}
async function archiveProject(id) {
  const p = projectById(id);
  if (!p || !confirm(`Archive ${p.name}? Its notes and chats are kept. You can restore it from All projects.`)) return;
  try {
    const d = await api(`/api/projects/${id}`, { method: 'PATCH', body: JSON.stringify({ archived: true }) });
    if (d.switched) { flashAfterReload(`Archived ${p.name}`); return reloadApp(); }
    await loadProjects();
    toast(`Archived ${p.name}`);
  } catch (e) { toast(e.message, true); }
}
async function setFolders(id, folders, okMsg) {
  try {
    await api(`/api/projects/${id}`, { method: 'PATCH', body: JSON.stringify({ folders }) });
    await loadProjects();
    if (okMsg) toast(okMsg);
    return true;
  } catch (e) { toast(e.message, true); return false; }
}
async function locateFolder(id, i) {
  const p = projectById(id);
  const f = await pickPath().catch(e => { toast(e.message, true); return null; });
  if (!p || !f) return false;
  const folders = [...p.folders];
  folders[i] = f;
  return setFolders(id, folders, 'Folder found. Everything is kept.');
}
async function unlinkFolder(id, i) {
  const p = projectById(id);
  if (!p) return false;
  return setFolders(id, p.folders.filter((_, j) => j !== i), 'Folder removed from the project');
}
async function addFolder(id) {
  const p = projectById(id);
  const f = await pickPath().catch(e => { toast(e.message, true); return null; });
  if (!p || !f) return false;
  return setFolders(id, [...p.folders, f], 'Folder added');
}

// ---- missing folder banner (inside the project)
function renderFolderBanner() {
  const p = activeProject();
  const i = p?.folderStatus?.findIndex(f => !f.exists) ?? -1;
  const el = $('#folderBanner');
  if (i < 0) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = `Can't find <code>${esc(p.folders[i])}</code>. <button class="linkish" data-fb="locate">Locate…</button> <button class="linkish" data-fb="unlink">Unlink</button>`;
  el.onclick = async e => {
    const b = e.target.closest('[data-fb]');
    if (!b) return;
    if (b.dataset.fb === 'locate') await locateFolder(p.id, i);
    else await unlinkFolder(p.id, i);
  };
}

// ---- All projects… (search, includes archived)
function openAllProjects() {
  const m = $('#projectModal');
  const list = q => state.projects.projects
    .filter(p => !q || `${p.name} ${p.folders.join(' ')}`.toLowerCase().includes(q))
    .sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name))
    .map(p => {
      const f = folderLabel(p);
      const cur = p.id === state.projects.active;
      return `<button class="ghost all-row${cur ? ' current' : ''}" data-open="${esc(p.id)}">
        <span class="r-name"><span class="proj-dot" data-c="${colorIdx(p)}" aria-hidden="true"></span>${esc(p.name)}${cur ? ' <span class="muted small">(open)</span>' : ''}${p.archived ? ' <span class="tag">Archived</span>' : ''}</span>
        <span class="r-path${f.missing ? ' missing' : ''}" title="${esc(f.title || '')}">${f.missing ? '⚠ ' : ''}${esc(f.text)}</span></button>`;
    }).join('') || '<p class="muted small">No project matches.</p>';
  m.innerHTML = `<div class="modal-card project-card">
    <div class="modal-head"><h2 id="projectModalTitle">All projects</h2><button class="ghost icon-only" data-close aria-label="Close">✕</button></div>
    <input id="allSearch" type="search" placeholder="Search by name or folder" aria-label="Search projects">
    <div id="allList" class="all-list">${list('')}</div>
    <p class="muted small">Opening an archived project restores it.</p></div>`;
  m.hidden = false;
  $('#allSearch').focus();
  $('#allSearch').oninput = e => { $('#allList').innerHTML = list(e.target.value.trim().toLowerCase()); };
  m.onclick = async e => {
    if (e.target === m || e.target.closest('[data-close]')) { m.hidden = true; return; }
    const b = e.target.closest('[data-open]');
    if (!b) return;
    m.hidden = true;
    if (b.dataset.open !== state.projects.active) await switchProject(b.dataset.open);
  };
}

// ---- Project settings…: Name, Folders, Data & storage, Archive
function dataPaths(p = activeProject()) {
  const d = state.projects;
  const sep = d.dataRoot.includes('\\') ? '\\' : '/';
  return [
    [`${p.name}'s notes and chats`, p.root],
    ['You (shared by all projects)', d.meRoot],
    ['All projects', d.dataRoot],
    ['Keys and access rules', d.configFile],
    ['Full map', `${d.dataRoot}${sep}WHERE.md`],
  ];
}
function openProjectSettings(section) {
  const m = $('#projectModal');
  const render = () => {
    const p = activeProject();
    m.innerHTML = `<div class="modal-card project-card">
      <div class="modal-head"><h2 id="projectModalTitle">${esc(p.name)} settings</h2><button class="ghost icon-only" data-close aria-label="Close">✕</button></div>
      <section class="ps-sec"><div class="sub-head">Name</div>
        <form class="inline-form" data-ps="name"><input name="name" value="${esc(p.name)}" maxlength="60" aria-label="Project name" class="grow"><button class="primary">Save</button></form></section>
      <section class="ps-sec"><div class="sub-head">Folders</div>
        ${p.folders.length ? p.folders.map((f, i) => {
          const ok = p.folderStatus?.[i]?.exists;
          return `<div class="ps-folder${ok ? '' : ' missing'}">
            <span class="grow"><code>${esc(f)}</code>${i === 0 ? ' <span class="tag">Primary</span>' : ''}${ok ? '' : ' <span class="warn-ic">⚠ Folder not found</span>'}</span>
            ${ok ? (i === 0 ? '<button class="ghost" data-ps="reveal">Show in Explorer</button>' : '') : `<button class="ghost" data-ps="locate" data-i="${i}">Locate…</button>`}
            <button class="ghost" data-ps="unlink" data-i="${i}">${ok ? 'Remove' : 'Unlink'}</button></div>`;
        }).join('') : '<p class="muted small">No folder.</p>'}
        <button class="ghost" data-ps="add">＋ Add folder…</button>
        <p class="muted small">Opening any of these folders opens ${esc(p.name)}. Which specialists may read or edit them is set in 🔌 Integrations &amp; access.</p></section>
      <section class="ps-sec" id="psData"><div class="sub-head">Data &amp; storage</div>
        <p class="muted small">Where is my data? Never inside your folders:</p>
        <dl class="ps-paths">${dataPaths(p).map(([k, v]) => `<dt>${esc(k)}</dt><dd><code>${esc(v)}</code></dd>`).join('')}</dl></section>
      <section class="ps-sec"><div class="sub-head">Archive</div>
        <p class="muted small">Archiving hides ${esc(p.name)} from Recent. Its notes and chats are kept, and you can restore it from All projects.</p>
        <button class="ghost danger" data-ps="archive">Archive ${esc(p.name)}</button></section>
    </div>`;
  };
  render();
  m.hidden = false;
  if (section === 'data') $('#psData').scrollIntoView({ block: 'start' });
  const id = state.projects.active;
  m.onsubmit = async e => {
    e.preventDefault();
    const name = e.target.name.value.trim();
    if (!name) return;
    try {
      await api(`/api/projects/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) });
      await loadProjects(); render(); toast('Saved');
    } catch (err) { toast(err.message, true); }
  };
  m.onclick = async e => {
    if (e.target === m || e.target.closest('[data-close]')) { m.hidden = true; return; }
    const b = e.target.closest('button[data-ps]');
    if (!b) return;
    const i = Number(b.dataset.i);
    const act = b.dataset.ps;
    if (act === 'reveal') return revealProject(id);
    if (act === 'archive') { m.hidden = true; return archiveProject(id); }
    const done = act === 'add' ? await addFolder(id) : act === 'locate' ? await locateFolder(id, i) : act === 'unlink' ? await unlinkFolder(id, i) : false;
    if (done) render();
  };
}

// ---- Help, first-run welcome
$('#helpBtn').addEventListener('click', e => { e.stopPropagation(); const open = $('#helpMenu').hidden; closeProjectMenus(); $('#helpMenu').hidden = !open; });
$('#helpMenu').addEventListener('click', e => {
  const b = e.target.closest('[data-help]');
  if (!b) return;
  closeProjectMenus();
  if (b.dataset.help === 'where') openProjectSettings('data');
});
$('#welcomeOpen').addEventListener('click', () => openFolder());
$('#welcomeSkip').addEventListener('click', async () => {
  try {
    await api(`/api/projects/${state.projects.active}`, { method: 'PATCH', body: JSON.stringify({ placeholder: false }) });
    await loadProjects();
    toast('You can rename it or add a folder in Project settings');
  } catch (e) { toast(e.message, true); }
});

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
    ${removable ? `<button type="button" class="lock${item.private ? ' on' : ''}" data-private title="${item.private ? 'Private to this specialist (click to share with the team)' : 'Shared with the team (click to keep private to this specialist)'}" aria-pressed="${Boolean(item.private)}" aria-label="Keep ${esc(item.name)} private">${item.private ? '🔒' : '👥'}</button>
      <button type="button" class="x" data-remove title="Remove" aria-label="Remove ${esc(item.name)}">✕</button>` : ''}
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
  if (e.target.closest('[data-private]')) {
    const item = (trays[state.current] || []).find(t => t.id === chip.dataset.fileId);
    if (item) { item.private = !item.private; renderTray(); }
    return;
  }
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
  const rb = e.target.closest('[data-route]');
  if (rb) {
    const [i, kind] = rb.dataset.route.split('|');
    const ev = routeReg[Number(i)];
    if (ev) { rb.disabled = true; runRoute(ev, kind).finally(() => { rb.disabled = false; }); }
    return;
  }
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
// ---- Inbox: tasks other specialists handed to a role. Badge → list → running chat in two clicks.
function updateInboxBtn() {
  const btn = $('#inboxBtn');
  if (!btn) return;
  const n = state.byId[state.current]?.inbox || 0;
  btn.hidden = !n;
  $('#inboxBtnCount').textContent = n ? ` ${n} ` : '';
}
$('#inboxBtn').addEventListener('click', () => state.current && openInbox(state.current));

const inboxTaskPrompt = t => `Work on this task from your inbox${t.from ? ` (from ${t.from}${t.date ? `, ${t.date}` : ''})` : ''}:\n\n${t.text}\n\nWhen it's done, mark it done with complete_inbox_task.`;

async function openInbox(role) {
  const m = $('#inboxModal');
  const r = state.byId[role];
  if (!r) return;
  let items = [];
  const render = () => {
    m.innerHTML = `<div class="modal-card project-card inbox-card">
      <div class="modal-head"><span class="role-icon">${r.icon}</span><h2 id="inboxTitle">${esc(r.title)}'s inbox</h2><button class="ghost icon-only" data-close aria-label="Close">✕</button></div>
      ${items.length ? `<ul class="inbox-list">${items.map((t, i) => `<li>
        <div class="inbox-meta small muted">${t.from ? `From ${roleChip(t.from)}` : 'Task'}${t.date ? ` · ${esc(t.date)}` : ''}</div>
        <div class="inbox-text md">${md(t.text)}</div>
        <div class="inline-form"><button class="primary" data-start="${i}">Start chat on this</button><button class="ghost" data-done="${i}">Mark done</button></div>
      </li>`).join('')}</ul>` : '<p class="muted">No open tasks. Nice.</p>'}
    </div>`;
  };
  try { items = await api(`/api/inbox/${role}`); } catch (e) { return toast(e.message, true); }
  render();
  m.hidden = false;
  m.querySelector('[data-start], [data-close]')?.focus();
  m.onclick = async e => {
    if (e.target === m || e.target.closest('[data-close]')) { m.hidden = true; return; }
    const s = e.target.closest('[data-start]');
    if (s) {
      const t = items[+s.dataset.start];
      m.hidden = true;
      await openChat(role, null);
      return send(inboxTaskPrompt(t));
    }
    const d = e.target.closest('[data-done]');
    if (d) {
      d.disabled = true;
      try { items = await api(`/api/inbox/${role}/close`, { method: 'POST', body: JSON.stringify({ raw: items[+d.dataset.done].raw }) }); }
      catch (err) { toast(err.message, true); items = await api(`/api/inbox/${role}`).catch(() => items); }
      render();
      await refreshRoles();
      if (!$('#todayView').hidden) renderToday();
    }
  };
}
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#inboxModal').hidden) $('#inboxModal').hidden = true; });
// New handoffs show up when the founder comes back to the tab, without a page reload.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !state.roles.length) return;
  refreshRoles().catch(() => {});
  if (!$('#todayView').hidden) renderToday().catch(() => {});
});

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

// ---------------------------------------------------------------- Today
const money = n => `$${(Number(n) || 0) < 10 ? (Number(n) || 0).toFixed(2) : Math.round(n)}`;
const fmtNum = (v, unit = '') => {
  if (v === null || v === undefined) return '–';
  const s = Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : Math.abs(v) >= 1e4 ? `${(v / 1e3).toFixed(1)}k` : String(Math.round(v * 100) / 100);
  return unit === '$' || unit === '€' ? `${unit}${s}` : unit ? `${s} ${esc(unit)}` : s;
};
function sparkline(series) {
  if (!series || series.length < 2) return '';
  const vals = series.map(p => p.value);
  const min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
  const W = 200, H = 42;
  const pts = vals.map((v, i) => [i * (W / (vals.length - 1)), H - 3 - ((v - min) / span) * (H - 6)]);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><path class="area" d="${line}L${W},${H}L0,${H}Z"/><path class="line" d="${line}"/></svg>`;
}
const roleChip = id => { const r = state.byId[id]; return r ? `<span class="role-pill" data-group="${esc(r.group)}">${r.icon} ${esc(r.title)}</span>` : esc(id); };

async function openToday() {
  if (!(await confirmLeaveBrain())) return;
  showView('today');
  document.body.classList.remove('nav-open');
  await renderToday();
}
// Today: three calm blocks (Needs you, Open tasks, one line of AI usage), one
// line per item (click a line for the full text), everything else folded
// under "More" and remembered closed/open per section.
const TODAY_MORE_KEY = 'crew.today.more';
const todayMoreOpen = new Set(JSON.parse(localStorage.getItem(TODAY_MORE_KEY) || '[]'));
const TASKS_SHOWN = 6;
async function renderToday() {
  const d = await api('/api/today');
  state.today = d;
  updateTodayBadge(d);
  const need = d.approvals.length + d.alerts.length + d.due.length;
  $('#todaySub').textContent = `${new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })} · ${need ? `${need} thing${need > 1 ? 's' : ''} need you` : 'nothing needs you'}`;
  const who = id => { const r = state.byId[id]; return `<span class="t-who" title="${esc(r?.title || id)}">${r ? `${r.icon} ${esc(r.title)}` : esc(id)}</span>`; };
  // one row: who · text (ellipsis; click to see it whole) · muted meta · action
  const row = ({ role, text, full = '', meta = '', action = '', cls = '' }) =>
    `<li class="t-row ${cls}">${role ? who(role) : ''}<span class="t-text" tabindex="0" title="Click to read it all"><span class="t-short">${text}</span>${full ? `<span class="t-full">${full}</span>` : ''}</span>${meta ? `<span class="t-meta">${meta}</span>` : ''}${action}</li>`;
  const block = (title, count, rows, empty) => `<section class="t-block"><h2>${title}${count ? ` <span class="t-count">${count}</span>` : ''}</h2>${rows.length ? `<ul class="t-list">${rows.join('')}</ul>` : `<p class="t-empty">${empty}</p>`}</section>`;

  const needRows = [
    ...d.approvals.map(a => row({ role: a.role, text: `${esc(a.summary || a.tool)}${a.unattended ? ' · automation' : ''}`, action: `<button class="ghost" data-approval="${esc(a.id)}">Review</button>`, cls: 'urgent' })),
    ...d.alerts.map(a => row({ role: a.role, text: `${a.urgent ? '🔴 ' : ''}${esc(a.title)}`, full: a.message ? esc(a.message) : '', meta: ago(a.at),
      action: `<button class="ghost" data-resolve-alert="${esc(a.id)}" data-outcome="completed" title="I handled this">✓ Completed</button><button class="ghost" data-resolve-alert="${esc(a.id)}" data-outcome="disregarded" title="Not relevant, hide it">Disregard</button>` })),
    ...d.due.map(i => row({ text: `📅 ${esc(i.name)}${i.next ? ` · ${esc(i.next)}` : ''}`, meta: `due ${esc(i.followUp)}` })),
  ];
  const needBlock = block('Needs you', need, needRows, 'Nothing right now.');

  const taskRows = d.inbox.map((t, i) => row({
    role: t.role, text: esc(t.text),
    meta: `${t.from ? esc(state.byId[t.from]?.title || t.from) : ''}${t.date ? ` · ${esc(t.date.slice(5))}` : ''}`,
    action: `<button class="ghost" data-open-inbox="${esc(t.role)}">Open</button>`,
    cls: i >= TASKS_SHOWN ? 'extra' : '',
  }));
  const tasksBlock = block('Open tasks', d.inbox.length, taskRows, 'No open tasks.')
    .replace('</section>', d.inbox.length > TASKS_SHOWN ? `<div class="t-foot"><button class="link" data-more-tasks>Show all ${d.inbox.length}</button></div></section>` : '</section>');

  const u = d.usage;
  const bill = u.billing || {};
  const billNote = bill.label ? ` · <span class="t-bill ${bill.mode === 'plan' ? '' : 'api'}" title="${bill.mode === 'plan' ? 'You run on your Claude login, so nothing is charged per call. The amounts are what the same usage would cost on the API, and they count toward your plan usage limits.' : 'These calls are charged to that account.'}">${esc(bill.label)}</span>` : '';
  const usageLine = `<p class="t-usage">AI usage: <b>${money(u.today)}</b> today${u.budget ? ` of ${money(u.budget)}` : ''} · ${money(u.month)} this month${billNote} · <button class="link" data-open-settings>Budget and models</button></p><div id="settingsBox" hidden></div>`;

  // ---- folded sections
  const more = (key, title, count, body) => `<details class="t-more" data-more="${key}"${todayMoreOpen.has(key) ? ' open' : ''}><summary>${title}${count !== null && count !== undefined ? ` <span class="t-count">${count}</span>` : ''}</summary><div class="t-more-body">${body}</div></details>`;
  const simple = (items, empty) => items.length ? `<ul class="t-list">${items.join('')}</ul>` : `<p class="t-empty">${empty}</p>`;
  const metricsHtml = (d.metrics.length ? `<div class="dash-grid">${d.metrics.slice(0, 12).map(m => {
    const up = m.change > 0, down = m.change < 0;
    return `<div class="dash-card metric-card" data-group="Product"><h3>${esc(m.name)}<span class="count">${ago(m.latestAt)}</span></h3>
      <div class="big-number">${fmtNum(m.latest, m.unit)}</div>
      ${m.change !== null ? `<div class="delta ${up ? 'up' : down ? 'down' : ''}">${up ? '▲' : down ? '▼' : '■'} ${fmtNum(Math.abs(m.change), m.unit)} ${esc(m.changeLabel)}</div>` : '<div class="delta muted">first value</div>'}
      ${sparkline(m.series)}</div>`;
  }).join('')}</div>` : '<p class="t-empty">No numbers yet.</p>')
    + '<div class="inline-form" id="addMetricForm"><input name="name" placeholder="Metric, e.g. Signups" aria-label="Metric name"><input name="value" placeholder="Value" inputmode="decimal" aria-label="Value" size="8"><input name="unit" placeholder="Unit" size="6" aria-label="Unit"><button class="ghost" data-add-metric>Record</button></div>';
  const maxDay = Math.max(...u.days.map(x => x.cost), 0.0001);
  const spendHtml = `<div class="bars" title="Last 30 days">${u.days.map((x, i) => `<span class="${i === u.days.length - 1 ? 'today' : ''}" style-h="${Math.round((x.cost / maxDay) * 100)}" title="${x.day}: ${money(x.cost)}"></span>`).join('')}</div>
    <p class="t-empty">Last 30 days${Object.keys(u.byRole).length ? `. Most on ${esc(state.byId[Object.entries(u.byRole).sort((a, b) => b[1] - a[1])[0][0]]?.title || Object.entries(u.byRole).sort((a, b) => b[1] - a[1])[0][0])}` : ''}.</p>`;
  const autoHtml = simple(d.automations.map(a => row({
    text: `<span class="status-dot ${a.running ? 'ok' : a.lastStatus === 'error' ? 'error' : a.enabled ? 'ok' : 'idle'}"></span> ${esc(a.name)}`,
    meta: a.running ? 'running' : a.enabled ? (a.nextRunAt ? new Date(a.nextRunAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : 'ended') : 'paused',
  })), 'None yet.') + '<div class="t-foot"><button class="link" data-goto-auto>Manage automations</button></div>';
  const runsHtml = simple(d.runs.slice(0, 8).map(r => row({
    role: r.role, text: `<button class="link" data-open-thread="${esc(r.role)}|${esc(r.thread)}">${esc(r.name)}</button> ${esc(r.summary.slice(0, 160))}`, meta: ago(r.at),
  })), 'No automation runs yet.');
  const factsHtml = simple(d.newFacts.map(f => row({ role: f.role, text: esc(f.text) })), 'Nothing new today.');
  const decisionsHtml = simple((d.decisions || []).map(l => row({ text: esc(l.replace(/^- /, '')) })), 'No decisions yet.');
  const c = d.compliance;
  const files = c.docs.filter(x => x.doc !== 'due-diligence');
  const filled = files.filter(x => x.exists && !x.todo).length;
  const complianceHtml = `<p class="t-empty">${filled} of ${files.length} files filled in, ${c.checked} of ${c.total} checklist items done. Ask Legal to "go through the compliance kit with me".</p>
    <div class="t-foot"><button class="link" data-open-brain-doc="compliance/policies.md">Policy versions</button> · <button class="link" data-open-brain-doc="compliance/due-diligence.md">Checklist</button></div>`;
  const lp = d.lawPack || {};
  const lawHtml = lp.running
    ? `<p class="t-empty">Downloading… ${lp.progress ? `${lp.progress.done} of ${lp.progress.total}` : ''}</p>`
    : lp.installed
      ? `<p class="t-empty">${lp.count} laws, checked ${ago(lp.oldest)}${lp.failed?.length ? `, ${lp.failed.length} failed last time` : ''}.</p><div class="t-foot"><button class="link" data-lawpack-update>Check for changes</button> · <button class="link" data-open-brain-doc="legal/laws/INDEX.md">What's included</button></div>`
      : `<p class="t-empty">Official texts of ${lp.total || 30}+ laws, so Legal answers from the law itself.</p><div class="t-foot"><button class="link" data-lawpack-update>Download law library</button></div>`;
  const notifyLink = 'Notification' in window && Notification.permission === 'default' ? '<p class="t-usage"><button class="link" data-notify-perm>Turn on desktop notifications</button></p>' : '';

  $('#todayBody').innerHTML = `<div class="today">
    ${needBlock}
    ${tasksBlock}
    ${usageLine}
    <div class="t-more-group">
      ${more('numbers', 'Key numbers', d.metrics.length || null, metricsHtml)}
      ${more('runs', 'What the team did', d.runs.length || null, runsHtml)}
      ${more('facts', 'Learned today', d.newFacts.length || null, factsHtml)}
      ${more('decisions', 'Recent decisions', null, decisionsHtml)}
      ${more('automations', 'Automations', d.automations.length || null, autoHtml)}
      ${more('spend', 'AI usage, last 30 days', null, spendHtml)}
      ${more('compliance', 'Due diligence', `${c.checked}/${c.total}`, complianceHtml)}
      ${more('laws', 'Law library', lp.installed ? `${lp.count}/${lp.total}` : null, lawHtml)}
    </div>
    ${notifyLink}
  </div>`;
  // bar heights via CSSOM (no inline style attributes under the page's CSP)
  document.querySelectorAll('.bars span[style-h]').forEach(s => { s.style.height = `${Math.max(2, s.getAttribute('style-h'))}%`; });
  document.querySelectorAll('#todayBody details[data-more]').forEach(det => det.addEventListener('toggle', () => {
    det.open ? todayMoreOpen.add(det.dataset.more) : todayMoreOpen.delete(det.dataset.more);
    localStorage.setItem(TODAY_MORE_KEY, JSON.stringify([...todayMoreOpen]));
  }));
}
function updateTodayBadge(d) {
  const n = d.approvals.length + d.alerts.length + d.due.length;
  $('#todayBadge').hidden = !n;
  $('#todayBadge').textContent = n;
}
$('#todayBody').addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.t-text')) { e.preventDefault(); e.target.closest('.t-row').classList.toggle('open'); }
});
$('#todayBody').addEventListener('click', async e => {
  const t = e.target.closest('button');
  if (!t) { e.target.closest('.t-text')?.closest('.t-row').classList.toggle('open'); return; }
  if (t.matches('[data-more-tasks]')) { t.closest('.t-block').classList.add('show-all'); t.parentElement.remove(); return; }
  if (t.dataset.openInbox) return openInbox(t.dataset.openInbox);
  if (t.dataset.approval) { const a = state.today.approvals.find(x => x.id === t.dataset.approval); if (a) showApproval(a); return; }
  if (t.dataset.resolveAlert) {
    t.closest('.t-row').querySelectorAll('button').forEach(b => { b.disabled = true; });
    try { await api(`/api/alerts/${t.dataset.resolveAlert}/resolve`, { method: 'POST', body: JSON.stringify({ outcome: t.dataset.outcome }) }); }
    catch (err) { toast(err.message, true); }
    return renderToday();
  }
  if (t.matches('[data-goto-auto]')) return openAutomations();
  if (t.dataset.openBrainDoc) return openBrain(t.dataset.openBrainDoc);
  if (t.dataset.openThread) { const [role, thread] = t.dataset.openThread.split('|'); await loadThreads(role); return openChat(role, thread); }
  if (t.matches('[data-notify-perm]')) { await Notification.requestPermission(); return renderToday(); }
  if (t.matches('[data-open-settings]')) return toggleSettings();
  if (t.matches('[data-lawpack-update]')) {
    try { await api('/api/lawpack/update', { method: 'POST', body: JSON.stringify({}) }); toast('Downloading the law library in the background'); renderToday(); }
    catch (err) { toast(err.message, true); }
    return;
  }
  if (t.matches('[data-add-metric]')) {
    const f = $('#addMetricForm');
    const body = { name: f.querySelector('[name=name]').value, value: f.querySelector('[name=value]').value, unit: f.querySelector('[name=unit]').value };
    try { await api('/api/metrics', { method: 'POST', body: JSON.stringify(body) }); toast(`Recorded ${body.name}`); renderToday(); }
    catch (err) { toast(err.message, true); }
    return;
  }
  if (t.matches('[data-save-settings]')) {
    const box = $('#settingsBox');
    const models = Object.fromEntries([...box.querySelectorAll('[data-model-role]')].map(s => [s.dataset.modelRole, s.value]));
    try {
      await api('/api/settings', { method: 'PUT', body: JSON.stringify({ dailyBudgetUsd: box.querySelector('[name=budget]').value || null, models }) });
      toast('Saved'); renderToday();
    } catch (err) { toast(err.message, true); }
  }
});
async function toggleSettings() {
  const box = $('#settingsBox');
  if (!box.hidden) { box.hidden = true; return; }
  const s = await api('/api/settings');
  box.hidden = false;
  box.innerHTML = `<div class="inline-form"><label class="small">Daily budget (USD) <input name="budget" inputmode="decimal" size="6" value="${s.dailyBudgetUsd ?? ''}" placeholder="no limit"></label></div>
    <p class="muted small">When today's spend reaches the budget, chats and automations pause until tomorrow. Costs are estimates; on a Claude plan they show what the same usage would cost on the API.</p>
    <div class="sub-head">Model per specialist</div>
    <p class="muted small">Haiku is fastest and cheapest (fine for support, drafts, triage); Opus is strongest (architecture, legal, tricky code). Default follows Claude Code.</p>
    ${state.roles.map(r => `<div class="inline-form"><span class="grow small">${r.icon} ${esc(r.title)}</span><select data-model-role="${r.id}" aria-label="Model for ${esc(r.title)}">
      ${['', 'haiku', 'sonnet', 'opus'].map(m => `<option value="${m}"${(s.models[r.id] || '') === m ? ' selected' : ''}>${m ? m[0].toUpperCase() + m.slice(1) : 'Default'}</option>`).join('')}</select></div>`).join('')}
    <div class="inline-form"><button class="primary" data-save-settings>Save</button></div>`;
}
$('#todayBtn').addEventListener('click', openToday);
$('#refreshToday').addEventListener('click', renderToday);

// ------------------------------------------------------------------ Team
const teamUi = { data: null, editing: null };
async function openTeam() {
  if (!(await confirmLeaveBrain())) return;
  showView('team');
  document.body.classList.remove('nav-open');
  teamUi.data = await api('/api/team');
  renderTeam();
}
function teamCards(roles, { name = 'team', editable = false } = {}) {
  const groups = {};
  for (const r of roles) (groups[r.group] ||= []).push(r);
  return Object.entries(groups).map(([g, rs]) => `
    <div class="picker-group-head" data-group="${esc(g)}">${esc(g)}</div>
    <div class="team-grid">${rs.map(r => `
      <label class="team-card" data-group="${esc(r.group)}">
        <input type="checkbox" name="${name}" value="${esc(r.id)}"${r.enabled ? ' checked' : ''}${r.required ? ' disabled checked' : ''}>
        <span class="head-avatar">${esc(r.icon)}</span>
        <span class="meta"><b>${esc(r.title)}${r.custom ? ' <span class="pill">custom</span>' : ''}${r.required ? ' <span class="pill">always on</span>' : ''}</b><span>${esc(r.tagline)}</span>
          ${editable && r.custom ? `<span class="card-actions"><button type="button" class="link" data-edit-spec="${esc(r.id)}">Edit</button><button type="button" class="link" data-delete-spec="${esc(r.id)}">Delete</button></span>` : ''}</span>
      </label>`).join('')}</div>`).join('');
}
function specialistForm(e) {
  const groups = ['Lead', 'Product', 'Engineering', 'Growth', 'Business', 'Other'];
  return `<form class="form-card" id="specForm">
    <h3>${e.id ? `Edit ${esc(e.title)}` : 'Create a specialist'}</h3>
    <p class="muted small">Anyone your company needs: a community manager, a recruiter, a data analyst, a grant writer, a "music industry insider"… It gets the shared brain, colleagues, memory and tools like every other specialist.</p>
    <div class="form-grid">
      <label class="field">Name<input name="title" value="${esc(e.title || '')}" placeholder="Community manager" required></label>
      <label class="field">Icon (one emoji)<input name="icon" value="${esc(e.icon || '')}" placeholder="🎧" maxlength="4"></label>
      <label class="field">Group<select name="group">${groups.map(g => `<option${(e.group || 'Other') === g ? ' selected' : ''}>${g}</option>`).join('')}</select></label>
    </div>
    <label class="field">One-line description<input name="tagline" value="${esc(e.tagline || '')}" placeholder="Discord, Reddit and fan community, moderation"></label>
    <label class="field">Job description: what it does, how it works, what it never does
      <textarea name="prompt" rows="8" required placeholder="You run our community on Discord and Reddit. You draft announcements, answer recurring questions, spot power users and collect feedback for the product manager. You keep a friendly, honest tone and never promise features or dates.">${esc(e.prompt || '')}</textarea></label>
    <div class="form-actions"><button type="button" class="ghost" data-cancel-spec>Cancel</button><button class="primary">${e.id ? 'Save' : 'Create'}</button></div>
  </form>`;
}
function renderTeam() {
  const d = teamUi.data;
  $('#teamBody').innerHTML = `${teamUi.editing ? specialistForm(teamUi.editing) : ''}
    <p class="intro">Only switched-on specialists appear in the sidebar, in automations and as colleagues. Switching one off keeps its notes, chats and files; switch it back on any time. The Chief of Staff is always on.</p>
    <form id="teamForm">${teamCards(d.roles, { editable: true })}
      <div class="form-actions"><button class="primary">Save team</button></div></form>`;
}
$('#teamBody').addEventListener('click', async e => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.editSpec) { e.preventDefault(); teamUi.editing = teamUi.data.roles.find(r => r.id === t.dataset.editSpec); renderTeam(); $('#teamBody').scrollTop = 0; return; }
  if (t.dataset.deleteSpec) {
    e.preventDefault();
    if (!confirm('Delete this specialist? Its notes and chats stay in the brain folder.')) return;
    teamUi.data.roles = (await api(`/api/team/custom/${t.dataset.deleteSpec}`, { method: 'DELETE' })).roles;
    await refreshRoles(); renderTeam(); return;
  }
  if (t.matches('[data-cancel-spec]')) { teamUi.editing = null; renderTeam(); }
});
$('#teamBody').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    if (e.target.id === 'specForm') {
      const body = Object.fromEntries(new FormData(e.target));
      const out = teamUi.editing.id
        ? await api(`/api/team/custom/${teamUi.editing.id}`, { method: 'PATCH', body: JSON.stringify(body) })
        : await api('/api/team/custom', { method: 'POST', body: JSON.stringify(body) });
      teamUi.data.roles = out.roles;
      toast(teamUi.editing.id ? 'Saved' : `${body.title} joined the team`);
      teamUi.editing = null;
    } else {
      const enabled = [...e.target.querySelectorAll('input[name=team]:checked')].map(i => i.value);
      teamUi.data.roles = (await api('/api/team', { method: 'PUT', body: JSON.stringify({ enabled }) })).roles;
      toast('Team saved');
    }
    await refreshRoles();
    renderTeam();
  } catch (err) { toast(err.message, true); }
});
$('#newSpecialistBtn').addEventListener('click', async () => { if ($('#teamView').hidden) await openTeam(); teamUi.editing = {}; renderTeam(); $('#specForm [name=title]')?.focus(); });
$('#teamBtn').addEventListener('click', openTeam);

// First run: pick the team before anything else.
async function maybeSetup() {
  const d = await api('/api/team');
  if (d.configured) return;
  const modal = $('#setupModal');
  const render = selected => {
    modal.innerHTML = `<div class="modal-card setup-card" data-group="Lead">
      <h2 id="setupTitle">Who's on your team?</h2>
      <p class="muted small">Pick the specialists you actually need. The Chief of Staff (your right hand) is always there. You can change this or create your own specialists any time under 👥 Team.</p>
      <div class="preset-row">${d.presets.map(p => `<button class="ghost" data-preset="${esc(p.key)}" title="${esc(p.blurb)}">${esc(p.label)}</button>`).join('')}</div>
      <form id="setupForm">${teamCards(d.roles.map(r => ({ ...r, enabled: selected.includes(r.id) })), { name: 'setup' })}
        <div class="modal-actions"><button class="primary">Start with this team</button></div></form>
    </div>`;
    modal.hidden = false;
  };
  render(d.roles.map(r => r.id));
  modal.onclick = e => {
    const p = e.target.closest('[data-preset]');
    if (p) render(d.presets.find(x => x.key === p.dataset.preset).roles);
  };
  modal.onsubmit = async e => {
    e.preventDefault();
    const enabled = [...modal.querySelectorAll('input[name=setup]:checked')].map(i => i.value);
    await api('/api/team', { method: 'PUT', body: JSON.stringify({ enabled }) });
    modal.hidden = true;
    await refreshRoles();
    toast('Team ready');
  };
}

// ------------------------------------------------------------- Pipeline
const pipe = { data: null, editing: null };
async function openPipeline() {
  if (!(await confirmLeaveBrain())) return;
  showView('pipeline');
  document.body.classList.remove('nav-open');
  pipe.data = await api('/api/pipeline');
  renderPipeline();
}
function renderPipeline() {
  const { items, stages, kinds } = pipe.data;
  const todayIso = new Date().toISOString().slice(0, 10);
  const e = pipe.editing;
  const form = e ? `<form class="form-card" id="dealForm">
    <h3>${e.id ? `Edit ${esc(e.name)}` : 'Add a contact or deal'}</h3>
    <div class="form-grid">
      <label class="field">Name<input name="name" value="${esc(e.name || '')}" required></label>
      <label class="field">Organisation<input name="org" value="${esc(e.org || '')}"></label>
      <label class="field">Type<select name="kind">${kinds.map(k => `<option${(e.kind || 'partner') === k ? ' selected' : ''}>${k}</option>`).join('')}</select></label>
      <label class="field">Stage<select name="stage">${stages.map(k => `<option${(e.stage || 'lead') === k ? ' selected' : ''}>${k}</option>`).join('')}</select></label>
      <label class="field">Next step<input name="next" value="${esc(e.next || '')}"></label>
      <label class="field">Follow up on<input name="followUp" type="date" value="${esc(e.followUp || '')}"></label>
    </div>
    <label class="field">Notes<textarea name="notes" rows="3">${esc(e.notes || '')}</textarea></label>
    <div class="form-actions">${e.id ? '<button type="button" class="ghost danger-text" data-remove-deal>Remove</button>' : ''}<button type="button" class="ghost" data-cancel-deal>Cancel</button><button class="primary">Save</button></div>
  </form>` : '';
  const cols = stages.map(st => {
    const its = items.filter(i => i.stage === st);
    if (!its.length && ['lost', 'paused'].includes(st)) return '';
    return `<div class="stage-col"><h3>${esc(st[0].toUpperCase() + st.slice(1))}<span>${its.length}</span></h3>
      ${its.map(i => `<button class="deal${i.followUp && i.followUp <= todayIso && !['won', 'lost'].includes(i.stage) ? ' due' : ''}" data-deal="${esc(i.id)}">
        <b>${esc(i.name)}</b><span class="muted">${esc(i.kind)}${i.org ? `, ${esc(i.org)}` : ''}</span>
        ${i.next ? `<span class="small">${esc(i.next)}</span>` : ''}
        ${i.followUp ? `<span class="muted">Follow up ${esc(i.followUp)}</span>` : ''}</button>`).join('') || '<div class="empty-line muted small">–</div>'}
    </div>`;
  }).join('');
  $('#pipelineBody').innerHTML = `${form}
    <p class="intro">Specialists add and update these as you talk (for example "Equals agreed to a one-week banner swap"). Follow-ups that are due show on Today and in the morning brief.</p>
    ${items.length ? `<div class="stage-cols">${cols}</div>` : '<div class="list"><div class="empty-state">No contacts yet. Click Add, or tell a specialist about a partner, journalist or sponsor.</div></div>'}`;
}
$('#addDealBtn').addEventListener('click', () => { pipe.editing = {}; renderPipeline(); $('#dealForm [name=name]')?.focus(); });
$('#pipelineBody').addEventListener('click', async e => {
  const d = e.target.closest('[data-deal]');
  if (d) { pipe.editing = pipe.data.items.find(i => i.id === d.dataset.deal); renderPipeline(); $('#pipelineBody').scrollTop = 0; return; }
  if (e.target.closest('[data-cancel-deal]')) { pipe.editing = null; return renderPipeline(); }
  if (e.target.closest('[data-remove-deal]')) {
    if (!confirm(`Remove ${pipe.editing.name}?`)) return;
    await api(`/api/pipeline/${pipe.editing.id}`, { method: 'DELETE' });
    pipe.editing = null; pipe.data = await api('/api/pipeline'); renderPipeline();
  }
});
$('#pipelineBody').addEventListener('submit', async e => {
  e.preventDefault();
  const fd = Object.fromEntries(new FormData(e.target));
  try {
    await api('/api/pipeline', { method: 'POST', body: JSON.stringify({ ...fd, id: pipe.editing.id }) });
    toast('Saved'); pipe.editing = null; pipe.data = await api('/api/pipeline'); renderPipeline();
  } catch (err) { toast(err.message, true); }
});
$('#pipelineBtn').addEventListener('click', openPipeline);

// ----------------------------------------------------------- Automations
const auto = { data: null, editing: null };
async function openAutomations() {
  if (!(await confirmLeaveBrain())) return;
  showView('auto');
  document.body.classList.remove('nav-open');
  auto.data = await api('/api/automations');
  renderAutomations();
}
function scheduleFields(s = { kind: 'daily', time: '09:00' }) {
  const days = s.days || [];
  return `<div class="form-grid">
    <label class="field">How often<select name="kind"><option value="daily"${s.kind === 'daily' ? ' selected' : ''}>Daily</option><option value="weekly"${s.kind === 'weekly' ? ' selected' : ''}>Weekly</option><option value="hourly"${s.kind === 'hourly' ? ' selected' : ''}>Every N minutes</option><option value="monthly"${s.kind === 'monthly' ? ' selected' : ''}>Monthly</option></select></label>
    <label class="field">Day of month (monthly)<input name="dayOfMonth" type="number" min="1" max="28" value="${esc(s.dayOfMonth || 1)}"></label>
    <label class="field">At (daily/weekly)<input name="time" type="time" value="${esc(s.time || '09:00')}"></label>
    <label class="field">Every (minutes)<input name="every" type="number" min="15" step="15" value="${esc(s.every || 60)}"></label>
    <label class="field">Between<input name="from" type="time" value="${esc(s.from || '09:00')}"></label>
    <label class="field">and<input name="to" type="time" value="${esc(s.to || '23:00')}"></label>
  </div>
  <div class="field">Days <div class="picker-items">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((n, i) => `<label class="picker-item" data-group="Engineering"><input type="checkbox" name="days" value="${i + 1}"${days.includes(i + 1) ? ' checked' : ''}>${n}</label>`).join('')}</div><span class="muted small">None ticked = every day.</span></div>`;
}
function renderAutomations() {
  const d = auto.data;
  if (d.engine !== 'agent') { $('#autoBody').innerHTML = '<div class="form-card"><p>Automations need the Claude engine.</p></div>'; return; }
  const e = auto.editing;
  const form = e ? `<form class="form-card" id="autoForm">
    <h3>${e.id ? `Edit ${esc(e.name)}` : 'New automation'}</h3>
    <div class="form-grid">
      <label class="field">Name<input name="name" value="${esc(e.name || '')}" required></label>
      <label class="field">Specialist<select name="role">${state.roles.map(r => `<option value="${r.id}"${e.role === r.id ? ' selected' : ''}>${r.icon} ${esc(r.title)}</option>`).join('')}</select></label>
      <label class="field">Stop after (optional)<input name="until" type="date" value="${esc(e.until || '')}"></label>
    </div>
    <label class="field">What should it do each time?<textarea name="prompt" rows="5" required>${esc(e.prompt || '')}</textarea></label>
    ${scheduleFields(e.schedule)}
    <div class="form-actions"><button type="button" class="ghost" data-cancel-auto>Cancel</button><button class="primary">Save</button></div>
  </form>` : '';
  const used = new Set(d.items.map(a => a.template).filter(Boolean));
  const gallery = d.templates.filter(t => !used.has(t.key)).map(t => `
    <button class="add-card" data-template="${esc(t.key)}"><span class="row-icon">${t.icon}</span><span><b>${esc(t.name)}</b><span class="muted">${esc(t.blurb)} ${roleChip(t.role)}</span></span></button>`).join('');
  const items = d.items.map(a => `
    <div class="row" data-auto="${esc(a.id)}">
      <span class="row-icon">${esc(a.icon || '⏱')}</span>
      <div class="row-main">
        <div class="row-title">${esc(a.name)} ${roleChip(a.role)} ${a.enabled ? '' : '<span class="pill">Paused</span>'}${a.running ? '<span class="pill safe"><span class="spinner"></span> Running</span>' : ''}</div>
        <div class="muted small">${esc(a.scheduleText)}${a.until ? `, until ${esc(a.until)}` : ''}. ${a.nextRunAt && a.enabled ? `Next: ${new Date(a.nextRunAt).toLocaleString([], { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}.` : ''}</div>
        ${a.lastRunAt ? `<div class="small"><span class="status-dot ${a.lastStatus}"></span> ${ago(a.lastRunAt)}: ${esc((a.lastSummary || '').slice(0, 180))} <button class="link" data-open-thread="${esc(a.role)}|auto-${esc(a.id)}">Open</button></div>` : ''}
      </div>
      <div class="row-actions">
        <button class="ghost" data-run-auto ${a.running ? 'disabled' : ''}>Run now</button>
        <button class="ghost" data-toggle-auto>${a.enabled ? 'Pause' : 'Resume'}</button>
        <button class="ghost" data-edit-auto>Edit</button>
        <button class="ghost danger-text" data-delete-auto>Delete</button>
      </div>
    </div>`).join('');
  const spend = d.runs.reduce((n, r) => n + (r.cost || 0), 0);
  $('#autoBody').innerHTML = `${form}
    <p class="intro">Each run starts fresh (cheap) and posts its result in the specialist's own chat for that automation. Anything that needs approval waits for you on Today. Runs only happen while solo-crew is running on this computer; missed runs happen once when it starts again.${d.runs.length ? ` Last ${d.runs.length} runs cost about ${money(spend)}.` : ''}</p>
    <div class="list">${items || '<div class="empty-state">No automations yet. Pick one below.</div>'}</div>
    <h2>Add an automation</h2>
    <div class="add-grid">${gallery}<button class="add-card" data-custom-auto><span class="row-icon">✳️</span><span><b>Custom</b><span class="muted">Any specialist, any instructions, any schedule.</span></span></button></div>`;
}
function readScheduleForm(f) {
  const fd = new FormData(f);
  return { kind: fd.get('kind'), time: fd.get('time'), every: Number(fd.get('every')), from: fd.get('from'), to: fd.get('to'), days: fd.getAll('days').map(Number), dayOfMonth: Number(fd.get('dayOfMonth')) };
}
$('#autoBody').addEventListener('click', async e => {
  const t = e.target.closest('button');
  if (!t) return;
  const reload = async () => { auto.data = await api('/api/automations'); renderAutomations(); };
  try {
    if (t.dataset.template) { await api('/api/automations', { method: 'POST', body: JSON.stringify({ template: t.dataset.template }) }); toast('Automation added'); return reload(); }
    if (t.matches('[data-custom-auto]')) { auto.editing = { role: state.current || 'chief-of-staff', schedule: { kind: 'daily', time: '09:00' } }; renderAutomations(); return; }
    if (t.matches('[data-cancel-auto]')) { auto.editing = null; return renderAutomations(); }
    if (t.dataset.openThread) { const [role, thread] = t.dataset.openThread.split('|'); await loadThreads(role); return openChat(role, thread); }
    const row = t.closest('[data-auto]');
    if (!row) return;
    const a = auto.data.items.find(x => x.id === row.dataset.auto);
    if (t.matches('[data-run-auto]')) { await api(`/api/automations/${a.id}/run`, { method: 'POST' }); toast(`${a.name} started`); return reload(); }
    if (t.matches('[data-toggle-auto]')) { await api(`/api/automations/${a.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: !a.enabled }) }); return reload(); }
    if (t.matches('[data-edit-auto]')) { auto.editing = a; renderAutomations(); $('#autoBody').scrollTop = 0; return; }
    if (t.matches('[data-delete-auto]')) { if (!confirm(`Delete "${a.name}"? Its past results stay in the chat.`)) return; await api(`/api/automations/${a.id}`, { method: 'DELETE' }); return reload(); }
  } catch (err) { toast(err.message, true); }
});
$('#autoBody').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  const fd = new FormData(f);
  const body = { name: fd.get('name'), role: fd.get('role'), prompt: fd.get('prompt'), until: fd.get('until') || null, schedule: readScheduleForm(f) };
  try {
    if (auto.editing.id) await api(`/api/automations/${auto.editing.id}`, { method: 'PATCH', body: JSON.stringify(body) });
    else await api('/api/automations', { method: 'POST', body: JSON.stringify(body) });
    toast('Saved'); auto.editing = null; auto.data = await api('/api/automations'); renderAutomations();
  } catch (err) { toast(err.message, true); }
});
$('#autoBtn').addEventListener('click', openAutomations);

// ------------------------------------------------------- live events
// One stream for approvals, alerts and automation results from anywhere.
async function connectEvents() {
  try {
    const res = await fetch('/api/events', { headers: HEADERS });
    if (!res.ok) throw new Error(res.statusText);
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
        if (line) handleLiveEvent(JSON.parse(line.slice(6)));
      }
    }
  } catch { /* reconnect below */ }
  setTimeout(connectEvents, 3000);
}
function desktopNotify(title, body) {
  if (!('Notification' in window) || Notification.permission !== 'granted' || !document.hidden) return;
  try { new Notification(title, { body, tag: title }); } catch { /* ignore */ }
}
function handleLiveEvent(ev) {
  if (ev.type === 'approval_request') {
    showApproval(ev);
    desktopNotify(`${state.byId[ev.role]?.title || ev.role} needs your approval`, ev.summary || ev.tool);
  } else if (ev.type === 'approval_done') closeApproval(ev.id);
  else if (ev.type === 'autonomy') setAutonomyPill(ev.on);
  else if (ev.type === 'echo' || ev.type === 'echo_learned') loadTwin().then(() => { if (!$('#twinView').hidden) renderTwin(); });
  else if (ev.type === 'project') {
    if (ev.project?.id !== state.projects?.active) { toast(`Switched to ${ev.project?.name} in another window; reloading…`); setTimeout(() => location.reload(), 1200); }
  } else if (ev.type === 'alert') {
    toast(`🔔 ${ev.title}`, Boolean(ev.urgent));
    desktopNotify(ev.title, ev.message || '');
  } else if (ev.type === 'automation_done') {
    toast(`${ev.status === 'ok' ? '✓' : '✗'} ${ev.name} finished`, ev.status !== 'ok');
    if (state.threads[ev.role]) loadThreads(ev.role).then(renderRoles);
    if (!$('#autoView').hidden) openAutomations();
  } else if (ev.type === 'lawpack' && ev.done) {
    const p = ev.progress || {};
    toast(`⚖️ Law library: ${p.total - (p.failed?.length || 0)} of ${p.total} laws ready${p.failed?.length ? `, ${p.failed.length} failed` : ''}`, Boolean(p.failed?.length));
  }
  if (!$('#todayView').hidden && (['alert', 'automation_done', 'approval_request', 'approval_done'].includes(ev.type) || (ev.type === 'lawpack' && (ev.done || ev.progress?.done % 5 === 0)))) renderToday();
  else if (['alert', 'approval_request', 'approval_done'].includes(ev.type)) api('/api/today').then(updateTodayBadge).catch(() => {});
}

// ------------------------------------------------------- shared memory
const mem = { data: null, poll: null };
async function openMemory() {
  if (!(await confirmLeaveBrain())) return;
  state.brainDirty = false;
  showView('memory');
  document.body.classList.remove('nav-open');
  await reloadMemory();
}
async function reloadMemory() {
  mem.data = await api('/api/memory');
  renderMemory();
  updateMemoryBadge();
  clearTimeout(mem.poll);
  if (mem.data.backfill.running && !$('#memoryView').hidden) mem.poll = setTimeout(reloadMemory, 2000);
}
function updateMemoryBadge(d = mem.data) {
  if (!d) return;
  const n = (d.pendingBackfill.length ? 1 : 0) + (d.pendingUploads.length ? 1 : 0);
  $('#memoryBadge').hidden = !n;
  $('#memoryBadge').textContent = n;
}
const ago = iso => {
  if (!iso) return 'never';
  const s = (Date.now() - new Date(iso)) / 1000;
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(iso).toLocaleDateString();
};
function renderMemory() {
  const d = mem.data;
  const roleName = id => state.byId[id]?.title || id;
  const steps = [];
  if (d.pendingBackfill.length || d.backfill.running) {
    const total = d.pendingBackfill.reduce((n, r) => n + r.messages - r.captured, 0);
    steps.push(`<div class="form-card">
      <h3>Learn from your past chats</h3>
      <p class="muted small">Reads your existing chats once and copies the durable facts, decisions and open questions into <code>facts.md</code>, so every role knows them. Things on your private list are skipped. Your chats themselves are not changed. Every addition shows up in the changelog below with Undo.</p>
      ${d.backfill.running
        ? `<p><span class="spinner"></span> Reading past chats: ${d.backfill.done} of ${d.backfill.total} parts, ${d.backfill.added} facts added so far.</p>`
        : `<div class="access-summary">${d.pendingBackfill.map(r => `<span class="role-pill" data-group="${esc(state.byId[r.role]?.group || 'Other')}">${state.byId[r.role]?.icon || ''} ${esc(roleName(r.role))}: ${r.messages - r.captured} messages</span>`).join('')}</div>
           <div class="form-actions"><button class="primary" data-backfill>Extract facts from ${total} past messages</button></div>`}
      ${d.backfill.error ? `<p class="form-error">Stopped: ${esc(d.backfill.error)}. Click again to continue where it stopped.</p>` : ''}
    </div>`);
  }
  if (d.pendingUploads.length) {
    steps.push(`<div class="form-card">
      <h3>Share your existing uploads</h3>
      <p class="muted small">New uploads are shared with every role automatically. These ${d.pendingUploads.length} were uploaded before, so they're still private to one role. Ticked files will be shared. Files that look like a private topic start unticked.</p>
      <div class="list">${d.pendingUploads.map(f => `
        <label class="row"><input type="checkbox" data-share-file="${esc(f.path)}"${f.suggestPrivate ? '' : ' checked'}>
          <span class="row-icon">${fileIcon(f.type)}</span>
          <span class="row-main"><span class="row-title">${esc(f.name)} <span class="role-pill" data-group="${esc(state.byId[f.role]?.group || 'Other')}">${esc(roleName(f.role))}</span></span>
            <span class="muted small">${f.context ? `"${esc(f.context)}"` : 'no description'}${f.suggestPrivate ? ` <span class="pill write">${esc(f.suggestPrivate)}</span>` : ''}</span></span>
        </label>`).join('')}</div>
      <div class="form-actions"><button class="primary" data-apply-uploads>Apply</button></div>
    </div>`);
  }
  const changes = d.changes.map(c => `
    <div class="row">
      <span class="row-icon">${c.by === 'founder' ? '👤' : state.byId[c.by]?.icon || '🧠'}</span>
      <div class="row-main"><div class="row-title">${esc(c.summary)}</div>
        <div class="muted small">${esc(roleName(c.by))}, <code>${esc(c.file)}</code>, ${ago(c.at)}</div></div>
      <div class="row-actions">${c.undoes ? '<span class="pill">Undo</span>' : c.undone ? '<span class="pill">Undone</span>' : `<button class="ghost" data-undo="${esc(c.id)}">Undo</button>`}</div>
    </div>`).join('');
  $('#memoryBody').innerHTML = `
    <div class="tabs"><span class="muted small">Auto-capture ${d.capture.enabled ? 'is <b>on</b>' : 'is <b>off</b>'}: ${d.facts} shared facts. Last capture ${ago(d.capture.last)}.${d.capture.errors ? ` ${d.capture.errors} capture errors (see the terminal).` : ''}</span></div>
    ${steps.join('')}
    <div class="add-grid">
      <button class="add-card" data-open-brain="facts.md"><span class="row-icon">📒</span><span><b>Shared facts</b><span class="muted">Everything durable, from every role</span></span></button>
      <button class="add-card" data-open-brain="private.md"><span class="row-icon">🔒</span><span><b>Private list</b><span class="muted">What is never shared</span></span></button>
      <button class="add-card" data-open-brain="decisions.md"><span class="row-icon">🧭</span><span><b>Decisions</b><span class="muted">Cross-role decision log</span></span></button>
      <button class="add-card" data-open-brain="changelog.md"><span class="row-icon">🗒️</span><span><b>Changelog file</b><span class="muted">The same list as plain text</span></span></button>
    </div>
    <h2>Recent changes</h2>
    <p class="intro">Every write to the shared brain, newest first. Undo puts the file back exactly as it was before that change (later changes to the same file are undone with it).</p>
    <div class="list">${changes || '<div class="empty-state">No changes yet.</div>'}</div>`;
}
$('#memoryBody').addEventListener('click', async e => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.openBrain) return openBrain(t.dataset.openBrain);
  if (t.matches('[data-backfill]')) {
    t.disabled = true;
    try { await api('/api/memory/backfill', { method: 'POST' }); } catch (err) { toast(err.message, true); }
    return reloadMemory();
  }
  if (t.matches('[data-apply-uploads]')) {
    const boxes = [...document.querySelectorAll('[data-share-file]')];
    const share = boxes.filter(b => b.checked).map(b => b.dataset.shareFile);
    const keepPrivate = boxes.filter(b => !b.checked).map(b => b.dataset.shareFile);
    await api('/api/memory/uploads', { method: 'POST', body: JSON.stringify({ share, keepPrivate }) });
    toast(`Shared ${share.length} file${share.length === 1 ? '' : 's'}`);
    return reloadMemory();
  }
  if (t.dataset.undo) {
    try { await api(`/api/memory/undo/${t.dataset.undo}`, { method: 'POST' }); toast('Undone'); }
    catch (err) { toast(err.message, true); }
    return reloadMemory();
  }
});
$('#memoryBtn').addEventListener('click', openMemory);
$('#backBtn3').addEventListener('click', () => selectRole(state.current));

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
    <div class="modal-head"><span class="head-avatar">${r.icon}</span><div><div class="muted small">${a.project ? `<b>${esc(a.project.name)}</b> · ` : ''}${esc(r.title)} ${icon} ${esc(verb.toLowerCase())}</div>
      <h2 id="approvalTitle">${esc(a.summary || a.tool)}</h2></div>
      ${approvalQueue.length > 1 ? `<span class="badge">${approvalQueue.length}</span>` : ''}</div>
    ${a.warning ? `<p class="warn-text">⚠️ ${esc(a.warning)}</p>` : ''}
    ${a.detail ? `<pre class="detail">${esc(a.detail)}</pre>` : ''}
    <p class="muted small">Tool: <code>${esc(a.tool)}</code>. Only approve what you expected this specialist to do.</p>
    <div class="modal-actions">
      ${a.upgrade ? `<button class="ghost" data-decide="deny">Keep read-only</button><button class="primary" data-decide="always">Allow editing</button>` : `<button class="ghost" data-decide="deny">Deny</button>
      ${a.grantKey ? `<button class="ghost" data-decide="always" title="${esc(a.grantLabel)}">${esc(a.grantLabel)}</button>` : ''}
      <button class="primary" data-decide="allow">Allow once</button>`}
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
        ${scopeLine(it)}
        <div class="test-result" data-test-out></div>
      </div>
      <div class="row-actions"><button class="ghost" data-act="test">Test</button>${it.scopeKind ? '<button class="ghost" data-act="scope">Limit to…</button>' : ''}<button class="ghost" data-act="edit">Edit</button><button class="ghost danger-text" data-act="remove">Remove</button></div>
    </div>`).join('');
  const form = integ.adding ? integrationForm(integ.adding) : '';
  const adders = `<div class="add-grid">${Object.entries(d.types).map(([k, t]) => `
    <button class="add-card" data-add="${k}"><span class="row-icon">${t.icon}</span><span><b>${esc(t.label)}</b><span class="muted">${esc(ADD_BLURB[k] || '')}</span></span></button>`).join('')}</div>`;
  return `<p class="intro">Keys stay on this computer in <code>${esc(state.config.configDir)}</code>, readable only by you. Specialists never see them; they're only used to connect.</p>
    ${d.integrations.length ? `<div class="list">${rows}</div>` : '<div class="list"><div class="empty-state">Nothing connected yet. Pick a service below.</div></div>'}
    ${form || adders}`;
}
// What this integration may touch in the active project (the gate enforces it).
function scopeLine(it) {
  const proj = esc(integ.data.project?.name || 'this project');
  if (!it.scopeKind) return `<div class="scope-line warn">⚠ Not limited to ${proj}: it can reach everything its key allows.</div>`;
  const s = it.scope;
  if (it.scopeKind === 'repos') {
    if (!s?.repos?.length) return `<div class="scope-line warn">⚠ No repos set for ${proj}: every GitHub call is refused. Click "Limit to…".</div>`;
    if (s.confirmed === false) return `<div class="scope-line warn">⚠ Guessed from your brain: is <b>${esc(s.repos.join(', '))}</b> right for ${proj}? <button class="link" data-act="confirm-scope">Yes, use it</button> or click "Limit to…".</div>`;
    return `<div class="scope-line muted">In ${proj}: only ${esc(s.repos.join(', '))}</div>`;
  }
  if (!s?.projectId) return `<div class="scope-line warn">⚠ No ${esc(it.label)} project set for ${proj}: every call is refused. Click "Limit to…".</div>`;
  return `<div class="scope-line muted">In ${proj}: only ${esc(it.label)} project <code>${esc(s.projectId)}</code></div>`;
}
async function editScope(it, confirmOnly = false) {
  let body;
  if (it.scopeKind === 'repos') {
    const v = confirmOnly ? it.scope.repos.join(', ') : prompt(`GitHub repos ${integ.data.project?.name || 'this project'} may use (owner/repo, comma-separated):`, (it.scope?.repos || []).join(', '));
    if (v === null) return;
    body = { repos: v.split(/[,\s]+/).filter(Boolean) };
  } else {
    const v = prompt(`${it.label} project id for ${integ.data.project?.name || 'this project'} (${it.type === 'neon' ? 'e.g. lucky-wildflower-123456' : 'e.g. prj_…'}):`, it.scope?.projectId || '');
    if (v === null) return;
    body = { projectId: v.trim() };
  }
  await api(`/api/integrations/${it.id}/scope`, { method: 'PUT', body: JSON.stringify(body) });
  toast('Saved');
  await reloadIntegrations();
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

// ---- Full autonomy: the master switch for approval cards
function setAutonomyPill(on) {
  if (state.config) state.config.fullAutonomy = Boolean(on);
  $('#autonomyPill').hidden = !on;
}
$('#autonomyPill').addEventListener('click', () => openIntegrations('access'));
function autonomyCard() {
  const on = Boolean(state.config?.fullAutonomy);
  return `<div class="form-card autonomy-card">
    <label class="check"><input type="checkbox" data-autonomy${on ? ' checked' : ''}> <b>Full autonomy (no approval cards)</b></label>
    <p class="muted small">${on
      ? 'On: every specialist, in every project, acts without asking you. Nothing waits for a click. Each action that would have asked is still written to the approvals log. <code>.env</code> files and keys stay blocked for the file tools.'
      : 'Off: specialists ask before risky actions (see below).'}</p>
  </div>`;
}

function accessView(d) {
  const groups = groupedRoles();
  return `${autonomyCard()}<p class="intro">Each folder is <b>read-only</b> or <b>can edit</b> for each specialist. Specialists work on their own: in folders set to edit they change files and run any command without asking. You are only asked before something could harm your computer outside the project (deleting or overwriting files elsewhere, system settings) or touch secrets. <code>.env</code> files, keys and credentials are always blocked.</p>
    <div class="list">${Object.values(groups).flat().map(r => accessRow(r, d)).join('')}</div>
    <div class="list twin-link"><div class="row"><span class="row-icon">◐</span><div class="row-main"><div class="row-title">Twin personality</div><div class="muted small">How ${esc(twinName())} reviews for you</div></div>
      <div class="row-actions"><button class="ghost" data-open-twin>Open in Settings ›</button></div></div></div>`;
}
// ---- folder access mode (spec-folder-access-mode.md): always visible, chosen when linking
const EDIT_BY_DEFAULT = new Set(['engineer', 'devops']);
const folderName = p => String(p).split(/[\\/]/).filter(Boolean).pop() || p;
function folderChip(folders) {
  if (!folders.length) return '';
  const edit = folders.filter(f => f.write).length, ro = folders.length - edit;
  if (edit && ro) return `<span class="pill write">📁 ${edit} can edit</span><span class="pill">${ro} read-only</span>`;
  const n = `📁 ${folders.length} folder${folders.length > 1 ? 's' : ''}`;
  return edit ? `<span class="pill write">${n} · can edit</span>` : `<span class="pill">${n} · read-only</span>`;
}
function modeSwitch(i, write, p) {
  return `<span class="seg" role="radiogroup" aria-label="Access to ${esc(p)}">
    <button type="button" role="radio" aria-checked="${!write}" class="${write ? '' : 'on'}" data-mode="${i}|ro">Read-only</button>
    <button type="button" role="radio" aria-checked="${write}" class="${write ? 'on write' : ''}" data-mode="${i}|edit">Can edit</button></span>`;
}
function linkChoice(r, l) {
  return `<div class="link-choice" data-link-choice>
    <div class="small">Link <code>${esc(l.path)}</code> to ${esc(r.title)} as…</div>
    <label class="check"><input type="radio" name="mode-${r.id}" value="ro"${l.write ? '' : ' checked'}> <b>Read-only</b> <span class="muted small">Can read and search files. Can't change anything.</span></label>
    <label class="check"><input type="radio" name="mode-${r.id}" value="edit"${l.write ? ' checked' : ''}> <b>Can edit</b> <span class="muted small">Can also change files and run commands there.</span></label>
    <div class="form-actions"><button type="button" class="ghost" data-link-cancel>Cancel</button><button type="button" class="primary" data-link-confirm>Link folder</button></div>
  </div>`;
}

function accessRow(r, d) {
  const a = d.access[r.id] || { folders: [], commands: false };
  const ints = d.integrations.filter(it => it.roles.includes(r.id));
  const summary = [
    folderChip(a.folders),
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
          ${modeSwitch(i, f.write, f.path)}
          <button class="link" data-unlink="${i}">Remove</button></div>`).join('') || '<div class="muted small">No folders linked.</div>'}
      ${integ.linking?.role === r.id ? linkChoice(r, integ.linking) : `<div class="folder-add"><input type="text" placeholder="Full path, e.g. C:\\Users\\you\\code\\my-app or /home/you/my-app" data-newfolder aria-label="Folder path for ${esc(r.title)}"><button class="ghost" data-link>Link folder</button></div>`}
      <label class="check"><input type="checkbox" data-commands${a.commands ? ' checked' : ''}> Can run commands${state.config?.fullAutonomy ? '' : ' (risky ones ask you first)'}</label>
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
  const label = (kind, v) => kind === 'domains' ? `Open ${v}` : v.startsWith('edit:') ? `Edit files in ${v.slice(5)}` : v.startsWith('cmd:') ? `Run "${v.slice(4)}"` : v.replace(/^mcp__(.+?)__/, '$1: ').replace(/_/g, ' ');
  return `<p class="intro">Things you approved with "always". Remove one and that specialist will ask again next time.</p>
    <div class="list">${rows.map(([r, kind, v]) => `
      <div class="row" data-group="${esc(r.group)}"><span class="row-icon">${r.icon}</span>
        <div class="row-main"><div class="row-title">${esc(label(kind, v))}</div><div class="muted small">${esc(r.title)}</div></div>
        <div class="row-actions"><button class="ghost" data-revoke="${esc(r.id)}|${esc(kind)}|${esc(v)}">Remove</button></div></div>`).join('')
      || '<div class="empty-state">Nothing here. Most actions no longer need approval.</div>'}</div>`;
}

$('#integrationsBody').addEventListener('click', async e => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.matches('[data-open-twin]')) return openTwin();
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
    } else if (t.dataset.act === 'scope' || t.dataset.act === 'confirm-scope') {
      try { await editScope(it, t.dataset.act === 'confirm-scope'); } catch (err) { toast(err.message, true); }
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
    integ.linking = { role, path: v, write: EDIT_BY_DEFAULT.has(role) };
    integ.open.add(role);
    renderIntegrations();
    $(`[data-role-access="${role}"] [data-link-choice] input:checked`)?.focus();
    return;
  }
  if (t.matches('[data-link-cancel]')) { integ.linking = null; renderIntegrations(); return; }
  if (t.matches('[data-link-confirm]')) {
    const write = row.querySelector('[data-link-choice] input:checked')?.value === 'edit';
    a.folders.push({ path: integ.linking.path, write });
    integ.linking = null;
    return saveAccess(role, a, row, `Linked ${folderName(a.folders.at(-1).path)} to ${state.byId[role].title} · ${write ? 'can edit' : 'read-only'}`);
  }
  if (t.dataset.mode) {
    const [i, mode] = t.dataset.mode.split('|');
    const f = a.folders[Number(i)];
    if (!f || f.write === (mode === 'edit')) return;
    f.write = mode === 'edit';
    return saveAccess(role, a, row, `${folderName(f.path)} is now ${f.write ? 'can edit' : 'read-only'} for ${state.byId[role].title}`);
  }
  if (t.dataset.unlink !== undefined) {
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
  if (e.target.matches('[data-autonomy]')) {
    try {
      const r = await api('/api/autonomy', { method: 'PUT', body: JSON.stringify({ on: e.target.checked }) });
      setAutonomyPill(r.on);
      toast(r.on ? 'Full autonomy on: no more approval cards' : 'Full autonomy off: risky actions ask again');
    } catch (err) { e.target.checked = !e.target.checked; toast(err.message); }
    renderIntegrations();
    return;
  }
  const row = e.target.closest('[data-role-access]');
  if (!row) return;
  const role = row.dataset.roleAccess;
  const a = structuredClone(integ.data.access[role]);
  if (e.target.matches('[data-commands]')) a.commands = e.target.checked;
  else return;
  await saveAccess(role, a, row);
});
$('#integrationsBody').addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.matches('[data-newfolder]')) { e.preventDefault(); e.target.nextElementSibling.click(); return; }
  const choice = e.target.closest?.('[data-link-choice]');
  if (choice && e.key === 'Enter') { e.preventDefault(); choice.querySelector('[data-link-confirm]').click(); }
  if (choice && e.key === 'Escape') { e.preventDefault(); choice.querySelector('[data-link-cancel]').click(); }
});
async function saveAccess(role, a, row, message) {
  try {
    integ.data.access[role] = await api(`/api/access/${role}`, { method: 'PUT', body: JSON.stringify(a) });
    integ.open.add(role);
    renderIntegrations();
    toast(message || `Saved access for ${state.byId[role].title}`);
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

// ---------------------------------------------------------------- Twin
// The manager's twin (spec-echo-ui.md; renamed from Echo, API stays /api/echo).
// Reviews a specialist's reply the way the manager would. Advisory only.
const twin = { data: null, drafts: [], draftDesc: '', setup: false, dropped: 0 };
const TWIN_GLYPH = '◐';
async function loadTwin() {
  twin.data = await api('/api/echo').catch(() => null);
  updateTwinPill();
  return twin.data;
}
// "Saba's twin"; "Your twin" when founder.md has no name.
const twinName = () => (twin.data?.managerName ? `${twin.data.managerName}'s twin` : 'Your twin');
function twinOnFor(role) {
  const d = twin.data;
  return Boolean(d?.enabled && d.modelAvailable && !d.forcedOff?.includes(role) && d.roles?.[role] !== false);
}
function updateTwinPill() {
  const pill = $('#twinPill');
  if (!pill) return;
  const on = state.current && twinOnFor(state.current);
  pill.hidden = !on;
  if (!on) return;
  const n = twin.data.needsYou?.length || 0;
  pill.textContent = `${TWIN_GLYPH} ${twinName()} on${n ? ` · ${n} need${n === 1 ? 's' : ''} you` : ''}`;
  pill.classList.toggle('attention', n > 0);
}
$('#twinPill').addEventListener('click', () => openNeedsYou());

// Chat history with Twin's verdicts. Twin's revision request (a user message
// with author 'echo') is shown as Twin's bubble, not as a message from you.
function appendConversation(box, msgs, live) {
  msgs.forEach((m, i) => {
    if (m.role === 'user' && m.author === 'echo') return;
    let el = messageEl(m.pending && !live ? { ...m, interrupted: true } : m);
    if (m.role === 'assistant' && m.echo) {
      const revised = m.echo.verdict === 'changes' && msgs.slice(i + 1).some(x => x.role === 'assistant');
      if (revised) {
        const d = document.createElement('details');
        d.className = 'twin-original';
        d.innerHTML = `<summary>Original reply · revised after ${esc(twinName())}'s feedback</summary>`;
        d.appendChild(el);
        el = d;
      }
      box.appendChild(el);
      box.appendChild(twinEl(m.echo));
    } else box.appendChild(el);
  });
}

const TWIN_VERDICT = { approve: 'Approved', changes: 'Asked for changes', escalate: 'Needs you' };
// What the manager would have said instead (for "I disagree").
const TWIN_OPPOSITE = { approve: 'changes', changes: 'approve', escalate: 'approve' };
function twinRuleLine(v) {
  if (v.forced || !v.rule) return '';
  const isRule = (twin.data?.personality?.rules || []).some(r => r.toLowerCase() === v.rule.toLowerCase());
  return `<div class="twin-rule">── ${isRule ? 'Rule' : 'Style'}: “${esc(v.rule)}”</div>`;
}
function twinWhy(v) {
  return `<div class="twin-why small muted" hidden>${esc(TWIN_VERDICT[v.verdict] || v.verdict)}${v.forced ? ' · always comes to you (decided by a fixed rule, no model call)' : ''}${v.rule ? ` · ${esc(v.rule)}` : ''}${v.round > 1 ? ` · round ${v.round}` : ''}</div>`;
}
const twinDisagreeForm = () => `<form class="twin-disagree inline-form" hidden><input name="note" placeholder="What would you have said? (optional)" maxlength="500"><button class="ghost">Save</button></form>`;
function twinEl(v) {
  const el = document.createElement('div');
  el.dataset.twinId = v.id;
  el.dataset.twinVerdict = v.verdict;
  if (v.verdict === 'approve') {
    el.className = 'twin-approved';
    el.innerHTML = `<button class="link" data-twin-act="why">${TWIN_GLYPH} ${esc(twinName())} approved ✓</button>
      <div class="twin-why small muted" hidden>${esc(v.reason)} · <button class="link" data-twin-act="disagree">I disagree</button></div>${twinDisagreeForm()}`;
    return el;
  }
  const needs = v.verdict === 'escalate';
  const notYou = (twin.data?.agreement?.total ?? 0) < 10 ? ' · not you' : '';
  el.className = `msg twin${needs ? ' needs' : ''}`;
  el.innerHTML = `<div class="twin-label">${esc(twinName())}${needs ? ' · needs you' : notYou}</div>
    <div class="twin-row"><div class="bubble">${esc(v.reason)}${twinRuleLine(v)}</div><span class="twin-avatar" aria-hidden="true">${TWIN_GLYPH}</span></div>
    <div class="twin-foot small">${needs
      ? '<button class="link" data-twin-act="reply">Reply</button> · <button class="link" data-twin-act="notneeded">Not needed</button>'
      : `<span class="muted">${TWIN_VERDICT[v.verdict]}</span> · <button class="link" data-twin-act="disagree">I disagree</button>`}
      · <button class="link" data-twin-act="why">Why?</button></div>
    ${twinWhy(v)}${twinDisagreeForm()}`;
  return el;
}
async function twinDisagree(el, note = '') {
  const founderVerdict = TWIN_OPPOSITE[el.dataset.twinVerdict] || 'approve';
  await api('/api/echo/disagree', { method: 'POST', body: JSON.stringify({ id: el.dataset.twinId, founderVerdict, note }) });
  toast(`Saved. ${twinName()} will learn from it.`);
  el.classList.add('disagreed');
  await loadTwin();
}
$('#messages').addEventListener('click', async e => {
  const b = e.target.closest('[data-twin-act]');
  if (!b) return;
  const el = b.closest('[data-twin-id]');
  const act = b.dataset.twinAct;
  try {
    if (act === 'why') { const w = el.querySelector('.twin-why'); w.hidden = !w.hidden; }
    else if (act === 'disagree') { const f = el.querySelector('.twin-disagree'); f.hidden = false; f.querySelector('input').focus(); }
    else if (act === 'notneeded') { b.disabled = true; await twinDisagree(el, 'Not needed'); }
    else if (act === 'reply') {
      await api(`/api/echo/needs-you/${el.dataset.twinId}/done`, { method: 'POST' }).catch(() => {});
      el.classList.add('resolved');
      await loadTwin();
      $('#input').focus();
    }
  } catch (err) { toast(err.message, true); }
});
$('#messages').addEventListener('submit', async e => {
  const f = e.target.closest('.twin-disagree');
  if (!f) return;
  e.preventDefault();
  try { await twinDisagree(f.closest('[data-twin-id]'), f.note.value.trim()); f.hidden = true; } catch (err) { toast(err.message, true); }
});
// One muted line, once per learned version, under the newest Twin message.
function twinNudge() {
  const cur = twin.data?.style?.current;
  if (!cur || Number(localStorage.getItem('crew.twinNudged') || 0) >= cur.version) return;
  const last = [...document.querySelectorAll('#messages [data-twin-id]')].pop();
  if (!last) return;
  const n = cur.changes?.added?.length || 0;
  const line = document.createElement('div');
  line.className = 'twin-nudge small muted';
  line.innerHTML = `${esc(twinName())} learned ${n || 'some'} new thing${n === 1 ? '' : 's'} about how you review · <button class="link">See</button>`;
  line.querySelector('button').onclick = () => openTwin({ learned: true });
  last.after(line);
  localStorage.setItem('crew.twinNudged', String(cur.version));
}

// Needs-you list (header pill). Reuses the inbox modal.
function openNeedsYou() {
  const m = $('#inboxModal');
  const role = state.current;
  const r = state.byId[role];
  const render = () => {
    const items = twin.data?.needsYou || [];
    m.innerHTML = `<div class="modal-card project-card inbox-card twin-card">
      <div class="modal-head"><span class="twin-avatar">${TWIN_GLYPH}</span><h2 id="inboxTitle">${esc(twinName())}: needs you</h2><button class="ghost icon-only" data-close aria-label="Close">✕</button></div>
      ${items.length ? `<ul class="inbox-list">${items.map(v => `<li>
        <div class="inbox-meta small muted">${roleChip(v.role)} · ${esc(relTime(v.at))}${v.forced ? ' · always comes to you' : ''}</div>
        <div class="inbox-text">${esc(v.reason)}</div>
        <div class="inline-form"><button class="primary" data-open="${esc(v.role)}|${esc(v.thread)}">Open chat</button><button class="ghost" data-done="${esc(v.id)}">Done</button></div>
      </li>`).join('')}</ul>` : `<p class="muted">Nothing needs you. ${esc(twinName())} sends anything about money, legal, security, deploys or deletions here.</p>`}
      ${r ? `<label class="check small"><input type="checkbox" data-twin-role${twinOnFor(role) ? ' checked' : ''}> ${esc(twinName())} reviews ${esc(r.title)}'s replies</label>` : ''}
      <p class="small"><button class="link" data-settings>Twin settings ›</button></p>
    </div>`;
  };
  render();
  m.hidden = false;
  m.onclick = async e => {
    if (e.target === m || e.target.closest('[data-close]')) { m.hidden = true; return; }
    if (e.target.closest('[data-settings]')) { m.hidden = true; return openTwin(); }
    const o = e.target.closest('[data-open]');
    if (o) { const [ro, th] = o.dataset.open.split('|'); m.hidden = true; return openChat(ro, th); }
    const d = e.target.closest('[data-done]');
    if (d) {
      d.disabled = true;
      try { await api(`/api/echo/needs-you/${d.dataset.done}/done`, { method: 'POST' }); await loadTwin(); render(); } catch (err) { toast(err.message, true); }
    }
  };
  m.onchange = async e => {
    if (!e.target.matches('[data-twin-role]')) return;
    try { twin.data = await api('/api/echo/settings', { method: 'PUT', body: JSON.stringify({ roles: { [role]: e.target.checked ? null : false } }) }); updateTwinPill(); }
    catch (err) { toast(err.message, true); }
  };
}

// ---- Settings → Twin (one page, autosave)
async function openTwin({ setup = false, learned = false } = {}) {
  if (!(await confirmLeaveBrain())) return;
  showView('twin');
  document.body.classList.remove('nav-open');
  $('#inboxModal').hidden = true;
  await loadTwin();
  twin.setup = setup || Boolean(twin.data && !twin.data.enabled && !twin.data.ready);
  renderTwin();
  if (learned) openTwinLearned();
}
$('#twinBtn').addEventListener('click', () => openTwin());

function twinSaved(text = 'Saved ✓') { $('#twinSaved').textContent = text; setTimeout(() => { if ($('#twinSaved').textContent === text) $('#twinSaved').textContent = ''; }, 2500); }
const twinReady = () => Boolean($('#twinDesc')?.value.trim() || twin.data?.personality.rules.length);

function renderTwin() {
  const body = $('#twinBody');
  const d = twin.data;
  if (!d) {
    body.innerHTML = '<div class="form-card"><p>Twin needs the <b>Claude engine</b>. This copy of solo-crew runs without it.</p></div>';
    return;
  }
  const name = twinName();
  $('#twinTitle').textContent = twin.setup ? 'Set up Twin' : 'Twin';
  $('#twinSub').textContent = twin.setup ? `Tell ${name} how you judge work. You can change this any time.` : `Reviews specialists' replies the way you would. It can't approve cards, run tools or speak for you anywhere else.`;
  const p = d.personality;
  const rules = p.rules.map((r, i) => `<li class="twin-rule-row" data-rule="${i}"><span class="grow">${esc(r)}</span>
    <span class="row-tools"><button class="ghost icon-only" data-rule-act="edit" title="Edit" aria-label="Edit rule">✎</button><button class="ghost icon-only" data-rule-act="up" title="Move up" aria-label="Move up"${i ? '' : ' disabled'}>↑</button><button class="ghost icon-only" data-rule-act="down" title="Move down" aria-label="Move down"${i < p.rules.length - 1 ? '' : ' disabled'}>↓</button><button class="ghost icon-only" data-rule-act="delete" title="Delete" aria-label="Delete rule">✕</button></span></li>`).join('');
  const drafts = twin.drafts.map((r, i) => `<li class="twin-rule-row draft" data-draft="${i}"><span class="pill">Draft</span><span class="grow">${esc(r)}</span>
    <span class="row-tools"><button class="ghost" data-draft-act="keep">✓ Keep</button><button class="ghost" data-draft-act="drop">✕ Drop</button></span></li>`).join('');
  const draftDesc = twin.draftDesc ? `<div class="twin-draft-desc"><span class="pill">Draft</span> <span class="small">${esc(twin.draftDesc)}</span>
    <div class="inline-form"><button class="ghost" data-draft-desc="keep">✓ Add to description</button><button class="ghost" data-draft-desc="drop">✕ Drop</button></div></div>` : '';
  const style = d.style.current;
  const roles = state.roles;
  const reviewing = roles.filter(r => !d.forcedOff.includes(r.id) && d.roles[r.id] !== false);
  body.innerHTML = `
    ${twin.setup ? '' : `<div class="form-card twin-switch"><label class="check"><input type="checkbox" data-twin-enabled${d.enabled ? ' checked' : ''}${d.ready || d.enabled ? '' : ' disabled'}> <b>${esc(name)} is ${d.enabled ? 'on' : 'off'}</b></label>
      ${d.ready ? '' : '<p class="muted small">Write a description or one rule first.</p>'}
      ${d.modelAvailable ? '' : '<p class="warn-text small">No reviewer model is available in this copy of solo-crew, so nothing gets reviewed.</p>'}</div>`}
    <div class="form-card">
      <h3>Who I am &amp; how I judge work</h3>
      <textarea id="twinDesc" rows="4" maxlength="4000" placeholder="e.g. I ship fast, hate clutter, want things to work like a normal IDE, no hype.">${esc(p.description)}</textarea>
      ${draftDesc}
      <h3 class="twin-h">My rules <span class="muted small">(always win over what ${esc(name)} learns)</span></h3>
      <ol class="twin-rules">${rules}${drafts}</ol>
      <form class="inline-form" data-add-rule><input name="rule" maxlength="300" placeholder="+ Add rule, e.g. Escalate anything that costs money" class="grow"><button class="ghost">Add</button></form>
      <div class="inline-form twin-tools">
        <button class="${twin.setup ? 'primary' : 'ghost'}" data-generate${d.modelAvailable ? '' : ' disabled title="Needs the Claude engine"'}>Generate from my messages</button>
        <button class="ghost" data-import>Import .md</button><input type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" data-import-file hidden>
      </div>
      ${twin.dropped ? `<p class="muted small">${twin.dropped} line${twin.dropped === 1 ? '' : 's'} removed: it matched your private list.</p>` : ''}
      ${twin.setup ? `<div class="form-actions"><button class="ghost" data-setup-cancel>Cancel</button><button class="primary" data-setup-on${twinReady() ? '' : ' disabled'} title="Write a description or one rule first">Turn on ${esc(name)}</button></div>` : ''}
    </div>
    ${twin.setup ? '' : `
    <div class="form-card">
      <div class="twin-h-row"><h3>Learned style</h3><span class="muted small">${style ? `updated ${esc(ago(style.at))} · v${style.version}` : `not learned yet`} · ${twinLearnsLine(d)}</span>
        <span class="grow"></span><button class="link" data-learned>View changes ›</button></div>
      ${style ? twinLearnedHtml(style.sections) : ''}
      <div class="inline-form"><button class="ghost" data-learn-now${d.modelAvailable ? '' : ' disabled'}>Learn from my messages now</button>
        <label class="check small"><input type="checkbox" data-twin-paused${d.paused ? ' checked' : ''}> Pause learning</label></div>
    </div>
    <div class="form-card">
      <details class="twin-roles"><summary><b>Reviewing in</b> <span class="muted small">${reviewing.map(r => esc(r.title)).slice(0, 3).join(', ')}${reviewing.length > 3 ? '…' : ''} (${reviewing.length})</span> <span class="link small">Change ›</span></summary>
        <div class="twin-role-list">${roles.map(r => {
          const forced = d.forcedOff.includes(r.id);
          return `<label class="check small"><input type="checkbox" data-twin-r="${r.id}"${forced ? ' disabled' : d.roles[r.id] !== false ? ' checked' : ''}> ${r.icon} ${esc(r.title)}${forced ? ' <span class="muted">Always comes to you</span>' : ''}</label>`;
        }).join('')}</div></details>
      <label class="check small"><input type="checkbox" data-twin-notify${d.notify ? ' checked' : ''}> Desktop notification when ${esc(name)} needs you</label>
      ${d.agreement.show ? `<p class="small">Agreement: <b>${d.agreement.agreed} / ${d.agreement.total}</b></p>` : `<p class="muted small">Agreement appears after 30 reviews (${d.agreement.total} so far).</p>`}
    </div>`}`;
}

async function saveTwinPersonality({ description = $('#twinDesc')?.value ?? twin.data.personality.description, rules = twin.data.personality.rules } = {}) {
  const r = await api('/api/echo/personality', { method: 'PUT', body: JSON.stringify({ description, rules }) });
  twin.data = r;
  if (r.dropped?.length) twin.dropped = r.dropped.length;
  twinSaved();
  updateTwinPill();
  return r;
}
async function setTwinSettings(patch) {
  twin.data = await api('/api/echo/settings', { method: 'PUT', body: JSON.stringify(patch) });
  updateTwinPill();
  twinSaved();
}
$('#twinBody').addEventListener('focusout', async e => {
  if (!e.target.matches('#twinDesc') || e.target.value === twin.data.personality.description) return;
  // Re-render only when focus didn't move to a button (it would be replaced before its click lands).
  try { await saveTwinPersonality(); if (!e.relatedTarget?.closest?.('button')) renderTwin(); } catch (err) { toast(err.message, true); }
});
$('#twinBody').addEventListener('input', e => {
  if (e.target.matches('#twinDesc') && $('[data-setup-on]')) $('[data-setup-on]').disabled = !twinReady();
});
$('#twinBody').addEventListener('submit', async e => {
  if (!e.target.matches('[data-add-rule]')) return;
  e.preventDefault();
  const v = e.target.rule.value.trim();
  if (!v) return;
  try { await saveTwinPersonality({ rules: [...twin.data.personality.rules, v] }); renderTwin(); $('[data-add-rule] input')?.focus(); } catch (err) { toast(err.message, true); }
});
$('#twinBody').addEventListener('change', async e => {
  const t = e.target;
  try {
    if (t.matches('[data-twin-enabled]')) {
      await setTwinSettings({ enabled: t.checked });
      toast(t.checked ? twinOnToast() : `${twinName()} is off`);
    } else if (t.matches('[data-twin-paused]')) await setTwinSettings({ paused: t.checked });
    else if (t.matches('[data-twin-notify]')) {
      if (t.checked && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission();
      await setTwinSettings({ notify: t.checked });
    } else if (t.matches('[data-twin-r]')) await setTwinSettings({ roles: { [t.dataset.twinR]: t.checked ? null : false } });
    else if (t.matches('[data-import-file]')) {
      const file = t.files[0];
      t.value = '';
      if (file) twinAddDraft(await api('/api/echo/personality/import', { method: 'POST', body: JSON.stringify({ markdown: await file.text() }) }));
      return;
    } else return;
    renderTwin();
  } catch (err) { toast(err.message, true); await loadTwin(); renderTwin(); }
});
function twinOnToast() {
  const n = state.roles.filter(r => twinOnFor(r.id)).length;
  return `${twinName()} is on for ${n} chat${n === 1 ? '' : 's'}. It starts with your next reply.`;
}
// Generate / Import add Draft rows under the existing rules; they never overwrite.
function twinAddDraft(d) {
  const have = new Set([...twin.data.personality.rules, ...twin.drafts].map(r => r.toLowerCase()));
  twin.drafts.push(...(d.rules || []).filter(r => !have.has(r.toLowerCase())));
  const cur = ($('#twinDesc')?.value || '').trim();
  if (d.description && d.description.trim() !== cur) {
    if (!cur) { $('#twinDesc').value = d.description; } else twin.draftDesc = d.description;
  }
  twin.dropped = d.dropped?.length || 0;
  const desc = $('#twinDesc')?.value;
  renderTwin();
  if (desc !== undefined) $('#twinDesc').value = desc;
  if ($('[data-setup-on]')) $('[data-setup-on]').disabled = !(twinReady() || twin.drafts.length);
  if (!(d.rules || []).length && !d.description) toast('Nothing new found');
}
$('#twinBody').addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (!b) return;
  const rules = [...twin.data.personality.rules];
  try {
    if (b.matches('[data-generate]')) {
      b.disabled = true; b.textContent = 'Reading your messages…';
      try { twinAddDraft(await api('/api/echo/personality/generate', { method: 'POST' })); } finally { b.disabled = false; b.textContent = 'Generate from my messages'; }
    } else if (b.matches('[data-import]')) $('[data-import-file]').click();
    else if (b.dataset.draftAct) {
      const i = Number(b.closest('[data-draft]').dataset.draft);
      const [rule] = twin.drafts.splice(i, 1);
      if (b.dataset.draftAct === 'keep') await saveTwinPersonality({ rules: [...rules, rule] });
      renderTwin();
    } else if (b.dataset.draftDesc) {
      const desc = ($('#twinDesc').value.trim() + '\n\n' + twin.draftDesc).trim();
      twin.draftDesc = '';
      if (b.dataset.draftDesc === 'keep') await saveTwinPersonality({ description: desc });
      renderTwin();
    } else if (b.dataset.ruleAct) {
      const i = Number(b.closest('[data-rule]').dataset.rule);
      const act = b.dataset.ruleAct;
      if (act === 'edit') {
        const v = prompt('Edit rule', rules[i]);
        if (v === null || !v.trim()) return;
        rules[i] = v.trim();
      } else if (act === 'up' || act === 'down') {
        const j = act === 'up' ? i - 1 : i + 1;
        [rules[i], rules[j]] = [rules[j], rules[i]];
      } else if (act === 'delete') {
        const [gone] = rules.splice(i, 1);
        await saveTwinPersonality({ rules });
        renderTwin();
        TOAST_ACTIONS.twinRule = a => saveTwinPersonality({ rules: [...twin.data.personality.rules.slice(0, a.i), a.rule, ...twin.data.personality.rules.slice(a.i)] }).then(renderTwin);
        return actionToast('Rule deleted.', [{ label: 'Undo', act: 'twinRule', i, rule: gone }]);
      }
      await saveTwinPersonality({ rules });
      renderTwin();
    } else if (b.matches('[data-setup-cancel]')) {
      twin.setup = false; twin.drafts = []; twin.draftDesc = '';
      selectRole(state.current);
    } else if (b.matches('[data-setup-on]')) {
      // Kept drafts count as rules once you turn it on.
      await saveTwinPersonality({ rules: [...rules, ...twin.drafts] });
      twin.drafts = [];
      await setTwinSettings({ enabled: true });
      twin.setup = false;
      toast(twinOnToast());
      renderTwin();
    } else if (b.matches('[data-learned]')) openTwinLearned();
    else if (b.matches('[data-learn-now]')) {
      b.disabled = true; b.textContent = 'Learning…';
      try { twin.data = await api('/api/echo/style/refresh', { method: 'POST' }); renderTwin(); } finally { b.disabled = false; }
    }
  } catch (err) { toast(err.message, true); }
});

// What Twin learned, in three parts. Samples are your own words, shown as typed.
function twinLearnedHtml(sec) {
  if (!sec) return '';
  const part = (title, items) => items.length ? `<div class="twin-sec"><b class="small">${title}</b><ul>${items.join('')}</ul></div>` : '';
  return `<div class="twin-style small">${part('Voice', sec.voice.map(v => `<li>${esc(v)}</li>`))}${part('Priorities', sec.priorities.map(p => `<li>${esc(p.text)}${p.n ? ` <span class="muted" title="How often this came up in your corrections and messages">(${p.n})</span>` : ''}</li>`))}${part('In your words', sec.samples.map(t => `<li class="twin-sample">“${esc(t)}”</li>`))}</div>`;
}
const twinLearnsLine = d => `learns after every ${d.style.every} of your messages (${d.style.seen} so far) or ${d.style.correctionsEvery || 5} corrections (${d.style.corrections || 0} so far)`;
// ---- "What Twin learned": style versions with +/− diffs, undo, redo, pause
function openTwinLearned() {
  const panel = $('#twinPanel');
  const d = twin.data;
  const name = twinName();
  const versions = d.style.versions; // newest first
  const current = d.style.current?.version;
  const lines = (arr, cls, sign) => (arr || []).map(l => `<div class="${cls}">${sign} ${esc(l.replace(/^[-*]\s+/, ''))}</div>`).join('');
  panel.innerHTML = `<div class="files-head"><b>What ${esc(name)} learned</b><button class="ghost" data-close-learned aria-label="Close">✕</button></div>
    <div class="files-list twin-versions">${versions.length ? versions.map(v => `<div class="twin-version${v.undone ? ' undone' : ''}">
      <div class="small"><b>v${v.version}</b> · ${esc(ago(v.at))}${v.basedOn ? ` · ${v.basedOn} of your messages` : ''}${v.signals ? ` · ${v.signals} correction${v.signals === 1 ? '' : 's'}` : ''}${v.version === current ? ' <span class="pill safe">current</span>' : ''}</div>
      ${lines(v.changes?.added, 'add', '+')}${lines(v.changes?.removed, 'del', '−')}
      ${!(v.changes?.added?.length || v.changes?.removed?.length) ? '<div class="muted small">No changes</div>' : ''}
      <div class="inline-form">${v.undone ? `<button class="ghost" data-redo="${v.version}">Redo v${v.version}</button>`
        : v.version === current ? `<button class="ghost" data-undo="${v.version}">Undo v${v.version}</button>`
        : `<button class="ghost" data-back="${v.version}">Go back to v${v.version}</button>`}</div>
    </div>`).join('') : `<p class="muted small">Nothing learned yet. ${esc(name)} ${twinLearnsLine(d)}.</p>`}
    <label class="check small"><input type="checkbox" data-learned-pause${d.paused ? ' checked' : ''}> Pause learning (your rules still apply)</label></div>`;
  panel.hidden = false;
}
TOAST_ACTIONS.twinRedo = a => api('/api/echo/style/redo', { method: 'POST', body: JSON.stringify({ version: a.v }) }).then(r => { twin.data = r; renderTwin(); if (!$('#twinPanel').hidden) openTwinLearned(); });
$('#twinPanel').addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.matches('[data-close-learned]')) { $('#twinPanel').hidden = true; return; }
  const d = twin.data;
  try {
    if (b.dataset.undo || b.dataset.back) {
      // Undo every live version newer than the one to go back to.
      const target = b.dataset.back ? Number(b.dataset.back) : null;
      const undo = d.style.versions.filter(v => !v.undone && (target === null ? v.version === Number(b.dataset.undo) : v.version > target));
      for (const v of undo) twin.data = await api('/api/echo/style/undo', { method: 'POST', body: JSON.stringify({ version: v.version }) });
      const now = twin.data.style.current?.version;
      actionToast(`${twinName()}'s style is back to ${now ? `v${now}` : 'nothing learned'}.`, undo.length === 1 ? [{ label: 'Redo', act: 'twinRedo', v: undo[0].version }] : []);
    } else if (b.dataset.redo) twin.data = await api('/api/echo/style/redo', { method: 'POST', body: JSON.stringify({ version: Number(b.dataset.redo) }) });
    renderTwin();
    openTwinLearned();
  } catch (err) { toast(err.message, true); }
});
$('#twinPanel').addEventListener('change', async e => {
  if (!e.target.matches('[data-learned-pause]')) return;
  try { await setTwinSettings({ paused: e.target.checked }); renderTwin(); } catch (err) { toast(err.message, true); }
});

(async function init() {
  await loadConfig();
  await loadProjects();
  await refreshRoles();
  loadPendingApprovals().catch(() => {});
  await loadTwin();
  api('/api/memory').then(d => { mem.data = d; updateMemoryBadge(d); }).catch(() => {});
  const saved = localStorage.getItem('crew.role');
  state.current = state.byId[saved] ? saved : 'chief-of-staff';
  if (state.current) await loadThreads(state.current).catch(() => {});
  connectEvents();
  openToday(); // start on the overview
  showFlash(); // "New project from …", "Opened …" after a switch
  if ($('#welcome').hidden) maybeSetup().catch(() => {}); // first run: open a folder first
  setInterval(() => { if (!document.hidden) renderRoles(); }, 60000); // keep "5m ago" fresh
})().catch(e => {
  document.body.innerHTML = `<p class="fatal">Could not start: ${esc(e.message)}</p>`;
});
