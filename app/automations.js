// Automations: specialists doing recurring work on a schedule while the
// founder is away (morning brief, health checks, numbers, post drafts…).
// Each automation has its own chat ("auto-<id>") so every run is visible, and
// each run starts a fresh session to keep it cheap. Anything that needs
// approval waits for the founder (long timeout) and shows up on Today.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TEMPLATES = [
  {
    key: 'morning-brief', name: 'Morning brief', role: 'chief-of-staff', icon: '☀️',
    schedule: { kind: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] },
    blurb: 'Weekdays at 9: what changed, what is due, your top 3 for today.',
    prompt: "Give me today's brief. 1) What changed since yesterday: new facts, decisions and key numbers (with the trend). 2) What's due: pipeline follow-ups, open inbox tasks, anything waiting for my approval. 3) My top 3 things to do today, and what to skip. Max 15 lines.",
  },
  {
    key: 'health-check', name: 'Production health check', role: 'devops', icon: '🩺',
    schedule: { kind: 'daily', time: '08:30' },
    blurb: 'Every morning: deploys, build errors and anything broken.',
    prompt: 'Check production health with the tools you have (latest deployments and their state, failed builds and their logs, error logs). Record numbers like failed deployments in the last 24h with record_metric. If something is broken or degrading, notify me with a one-line cause and fix. If you lack the access to check, say exactly what to connect.',
  },
  {
    key: 'daily-numbers', name: 'Daily numbers', role: 'engineer', icon: '📈',
    schedule: { kind: 'daily', time: '23:30' },
    blurb: 'Every night: collect the key numbers so the dashboard has trends.',
    prompt: "Collect today's key numbers from the tools you have, for example read-only database counts (total signups, signups today, active users, matches, emails sent) and analytics. Record each with record_metric using the SAME names every day. Mention anything unusual (big jumps or drops). If you lack access, say what you'd need.",
  },
  {
    key: 'post-drafts', name: "Tomorrow's social posts", role: 'content', icon: '✍️',
    schedule: { kind: 'daily', time: '18:00' },
    blurb: "Every evening: draft tomorrow's posts from the latest news and numbers.",
    prompt: "Draft tomorrow's social posts for our channels (see the company brief) in our voice, based on recent facts, decisions and numbers. Be honest; no invented stats. If you have a scheduling tool, schedule them (this will ask for my approval); otherwise give me ready-to-paste drafts.",
  },
  {
    key: 'triage', name: 'Feedback triage', role: 'support', icon: '📥',
    schedule: { kind: 'daily', time: '10:00', days: [1, 2, 3, 4, 5] },
    blurb: 'Weekdays: sort new feedback into bugs, requests and junk.',
    prompt: 'Go through new user feedback you can reach (GitHub issues, your inbox tasks, uploaded reports). Sort into bugs, feature requests and junk; hand confirmed bugs to qa and requests to product-manager with handoff; save durable facts. Reply with a short summary: counts per group and the 3 most important items.',
  },
  {
    key: 'weekly-costs', name: 'Weekly costs and runway', role: 'finance', icon: '💸',
    schedule: { kind: 'weekly', time: '09:30', days: [1] },
    blurb: 'Mondays: costs, AI spend, donations or revenue, what is growing too fast.',
    prompt: 'Weekly money check: review costs (hosting, tools, AI spend), donations or revenue, from key numbers and facts. Update the cost metrics with record_metric. Flag anything growing faster than users and suggest one concrete saving.',
  },
  {
    key: 'weekly-review', name: 'Weekly review', role: 'chief-of-staff', icon: '🗓️',
    schedule: { kind: 'weekly', time: '17:00', days: [5] },
    blurb: 'Fridays: what shipped, trends, deals that moved, stale tasks.',
    prompt: 'Weekly review: what got done, decisions made, key number trends, pipeline movement and overdue follow-ups, inbox tasks older than 14 days (recommend do, delegate or drop for each). End with next week\'s top 3.',
  },
  {
    key: 'compliance-check', name: 'Monthly compliance check', role: 'legal', icon: '🛡️',
    schedule: { kind: 'monthly', time: '10:00', dayOfMonth: 1 },
    blurb: 'Monthly: policy versions, data map, vendors and IP gaps, so a buyer or regulator finds nothing.',
    prompt: 'Monthly trust & compliance check. Compare the compliance/ files with what you know from the shared brain (facts, decisions, pipeline, new vendors, features, contributors). Update the files with what is now known, add missing rows, and list the gaps in order of risk (anything that could block an acquisition or break GDPR first) each with the legal basis (law and article) and one concrete next step. Update due-diligence.md checkboxes that are now true.',
  },
  {
    key: 'launch-mode', name: 'Launch mode: hourly post', role: 'content', icon: '🚀',
    schedule: { kind: 'hourly', every: 60, from: '09:00', to: '23:00' }, untilDays: 7,
    blurb: 'For a hype week: one fresh post idea every hour, 9 to 23, for 7 days.',
    prompt: "Launch mode. Write the single best social post for RIGHT NOW in our voice, using the latest numbers and anything new in the shared brain. One post, ready to publish, plus a one-line reason why now. If you have a scheduling tool, queue it (asks for my approval).",
  },
];

const AUTOMATION_FOOTER = (a, when) => `

---
(This is the scheduled automation "${a.name}", running ${when} while the founder is away. Do the job with your tools, then reply with a short result: what you found, what you did, and what needs the founder. Record numbers with record_metric, deals with update_pipeline and durable facts with add_fact. Use notify_founder only if something needs attention today. Actions that need approval will wait for the founder, so prefer proposing them in your result.)`;

const hm = s => { const [h, m] = String(s || '00:00').split(':').map(Number); return h * 60 + (m || 0); };
const isoDay = d => d.getDay() === 0 ? 7 : d.getDay(); // Monday = 1 … Sunday = 7

// Next run strictly after `after` (local time of this computer).
function nextRun(a, after = new Date()) {
  const s = a.schedule || {};
  const until = a.until ? new Date(`${a.until}T23:59:59`) : null;
  const okDay = d => !s.days || !s.days.length || s.days.includes(isoDay(d));
  let t = null;
  if (s.kind === 'hourly') {
    const every = Math.max(15, Number(s.every) || 60);
    const from = hm(s.from || '00:00'), to = hm(s.to || '23:59');
    for (let d = 0; d < 9 && !t; d++) {
      const day = new Date(after.getFullYear(), after.getMonth(), after.getDate() + d);
      if (!okDay(day)) continue;
      for (let slot = from; slot <= to && slot < 1440; slot += every) {
        const c = new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(slot / 60), slot % 60, 0, 0);
        if (c > after) { t = c; break; }
      }
    }
  } else if (s.kind === 'monthly') {
    const [h, m] = String(s.time || '09:00').split(':').map(Number);
    const dom = Math.min(28, Math.max(1, Number(s.dayOfMonth) || 1));
    let c = new Date(after.getFullYear(), after.getMonth(), dom, h, m || 0, 0, 0);
    if (c <= after) c = new Date(after.getFullYear(), after.getMonth() + 1, dom, h, m || 0, 0, 0);
    t = c;
  } else {
    const [h, m] = String(s.time || '09:00').split(':').map(Number);
    const c = new Date(after.getTime());
    c.setHours(h, m || 0, 0, 0);
    if (c <= after) c.setDate(c.getDate() + 1);
    for (let i = 0; i < 8 && !okDay(c); i++) c.setDate(c.getDate() + 1);
    t = c;
  }
  if (!t || (until && t > until)) return null;
  return t;
}

function describeSchedule(s = {}) {
  const days = s.days && s.days.length && s.days.length < 7
    ? (s.days.join() === '1,2,3,4,5' ? 'weekdays' : s.days.map(d => ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][d]).join(', '))
    : 'every day';
  if (s.kind === 'hourly') return `every ${s.every || 60} min, ${s.from || '00:00'} to ${s.to || '23:59'}, ${days}`;
  if (s.kind === 'monthly') return `monthly on day ${s.dayOfMonth || 1} at ${s.time || '09:00'}`;
  return `${days} at ${s.time || '09:00'}`;
}

class Automations {
  // project: the project id these automations belong to (each project has its
  // own list and run log). Without one, the old single-project files are used.
  constructor({ config, brain, crew, roles, project = null, log = () => {}, onEvent = () => {} }) {
    Object.assign(this, { config, brain, crew, roles, project, log, onEvent });
    const suffix = project ? `-${project}` : '';
    this.file = path.join(config.dir, `automations${suffix}.json`);
    this.logFile = path.join(config.dir, `automation-runs${suffix}.jsonl`);
    this.running = new Set();
    this.queue = Promise.resolve();
    this.timer = null;
  }

  load() {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return { items: [] }; }
  }
  save(data) {
    fs.mkdirSync(this.config.dir, { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(data, null, 2), { mode: 0o600 });
  }
  list() {
    return this.load().items.map(a => ({ ...a, scheduleText: describeSchedule(a.schedule), running: this.running.has(a.id) }));
  }
  runs(limit = 50) {
    try {
      return fs.readFileSync(this.logFile, 'utf8').trim().split('\n').filter(Boolean).slice(-limit).reverse().map(l => JSON.parse(l));
    } catch { return []; }
  }

  validate(input, existing = {}) {
    const a = { ...existing };
    if (input.name !== undefined) a.name = String(input.name).replace(/\s+/g, ' ').trim().slice(0, 60);
    if (input.role !== undefined) { if (!this.roles[input.role]) throw new Error('unknown specialist'); a.role = input.role; }
    if (input.prompt !== undefined) a.prompt = String(input.prompt).trim().slice(0, 4000);
    if (input.icon !== undefined) a.icon = String(input.icon).slice(0, 4);
    if (input.enabled !== undefined) a.enabled = Boolean(input.enabled);
    if (input.until !== undefined) {
      if (input.until && !/^\d{4}-\d\d-\d\d$/.test(input.until)) throw new Error('end date must look like 2026-12-31');
      a.until = input.until || null;
    }
    if (input.schedule) {
      const s = input.schedule;
      const kind = ['daily', 'weekly', 'hourly', 'monthly'].includes(s.kind) ? s.kind : 'daily';
      const time = s.time && /^\d\d:\d\d$/.test(s.time) ? s.time : '09:00';
      const days = Array.isArray(s.days) ? [...new Set(s.days.map(Number).filter(d => d >= 1 && d <= 7))].sort() : undefined;
      a.schedule = kind === 'hourly'
        ? { kind, every: Math.max(15, Math.min(720, Number(s.every) || 60)), from: /^\d\d:\d\d$/.test(s.from) ? s.from : '09:00', to: /^\d\d:\d\d$/.test(s.to) ? s.to : '23:00', ...(days?.length ? { days } : {}) }
        : kind === 'monthly' ? { kind, time, dayOfMonth: Math.min(28, Math.max(1, Number(s.dayOfMonth) || 1)) }
        : { kind, time, ...(days?.length ? { days } : {}) };
    }
    if (!a.name || !a.role || !a.prompt || !a.schedule) throw new Error('name, specialist, instructions and schedule are required');
    return a;
  }

  create(input) {
    const tpl = input.template ? TEMPLATES.find(t => t.key === input.template) : null;
    if (input.template && !tpl) throw new Error('unknown template');
    const base = tpl ? {
      name: tpl.name, role: tpl.role, prompt: tpl.prompt, icon: tpl.icon, schedule: tpl.schedule, template: tpl.key,
      until: tpl.untilDays ? new Date(Date.now() + tpl.untilDays * 86400000).toISOString().slice(0, 10) : null,
    } : {};
    const a = this.validate({ ...base, ...input, schedule: input.schedule || base.schedule }, { enabled: true });
    a.id = crypto.randomBytes(4).toString('hex');
    a.createdAt = new Date().toISOString();
    a.nextRunAt = a.enabled ? nextRun(a)?.toISOString() || null : null;
    const data = this.load();
    data.items.push(a);
    this.save(data);
    return a;
  }

  update(id, input) {
    const data = this.load();
    const i = data.items.findIndex(x => x.id === id);
    if (i < 0) throw new Error('automation not found');
    const a = this.validate(input, data.items[i]);
    a.nextRunAt = a.enabled ? nextRun(a)?.toISOString() || null : null;
    data.items[i] = a;
    this.save(data);
    return a;
  }

  remove(id) {
    const data = this.load();
    data.items = data.items.filter(x => x.id !== id);
    this.save(data);
  }

  // Run now (manual) or when due. One run at a time to keep cost and load predictable.
  run(id, { manual = false } = {}) {
    const a = this.load().items.find(x => x.id === id);
    if (!a) return Promise.reject(new Error('automation not found'));
    if (this.running.has(id)) return Promise.reject(new Error('already running'));
    this.running.add(id);
    this.onEvent({ type: 'automation_started', id, name: a.name, role: a.role });
    const job = this.queue.then(() => this.execute(a, manual));
    this.queue = job.catch(() => {});
    return job;
  }

  async execute(a, manual) {
    const thread = `auto-${a.id}`;
    const started = new Date();
    let status = 'ok', summary = '', cost = 0;
    try {
      if (!this.brain.threadExists(a.role, thread)) {
        this.brain.saveConversation(a.role, { title: `${a.icon || '⏱'} ${a.name}`, created: started.toISOString(), updated: started.toISOString(), messages: [], automation: a.id }, thread);
      }
      const when = `${manual ? 'manually' : 'on schedule'} at ${started.toLocaleString()}`;
      let doneEv = null;
      const emit = ev => {
        if (ev.type === 'done') doneEv = ev;
        if (ev.type === 'approval_request' || ev.type === 'approval_done') this.onEvent(ev);
      };
      const text = await this.crew.chat(a.role, a.prompt + AUTOMATION_FOOTER(a, when), emit, undefined, [], thread, { fresh: true, kind: 'automation' });
      summary = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 400);
      cost = doneEv?.cost || 0;
    } catch (e) {
      status = 'error';
      summary = e.message;
      this.onEvent({ type: 'alert', role: a.role, title: `Automation failed: ${a.name}`, message: e.message, urgent: false });
    } finally {
      this.running.delete(a.id);
    }
    const data = this.load();
    const cur = data.items.find(x => x.id === a.id);
    if (cur) {
      Object.assign(cur, { lastRunAt: started.toISOString(), lastStatus: status, lastSummary: summary, nextRunAt: cur.enabled ? nextRun(cur)?.toISOString() || null : null });
      if (!cur.nextRunAt && cur.until) cur.enabled = false; // ended
      this.save(data);
    }
    const entry = { id: a.id, name: a.name, role: a.role, thread, at: started.toISOString(), ms: Date.now() - started, status, summary, cost: Math.round(cost * 10000) / 10000, manual };
    fs.appendFileSync(this.logFile, JSON.stringify(entry) + '\n', { mode: 0o600 });
    this.onEvent({ type: 'automation_done', ...entry });
    this.log(`  ⏱ ${a.name}: ${status}`);
    return entry;
  }

  // Called every 30 s. Missed runs (app was closed) run once on start-up,
  // never repeatedly.
  tick(now = new Date()) {
    const data = this.load();
    let changed = false;
    for (const a of data.items) {
      if (!a.enabled) continue;
      if (!a.nextRunAt) { a.nextRunAt = nextRun(a, now)?.toISOString() || null; changed = true; continue; }
      if (new Date(a.nextRunAt) <= now && !this.running.has(a.id)) {
        a.nextRunAt = nextRun(a, now)?.toISOString() || null;
        changed = true;
        this.save(data);
        this.run(a.id).catch(e => this.log(`  ⚠ automation ${a.name}: ${e.message}`));
      }
    }
    if (changed) this.save(data);
  }

  start(intervalMs = 30000) {
    if (this.timer) return;
    this.timer = setInterval(() => { try { this.tick(); } catch (e) { this.log(`  ⚠ scheduler: ${e.message}`); } }, intervalMs);
    this.timer.unref?.();
  }
  stop() { clearInterval(this.timer); this.timer = null; }
}

module.exports = { Automations, TEMPLATES, nextRun, describeSchedule };
