// Company scoreboard: metrics (numbers over time) and the pipeline (contacts
// and deals with follow-ups). Stored as JSON in the brain with a readable
// markdown twin, written through shared memory (changelog + undo + privacy).
const crypto = require('crypto');

const STAGES = ['lead', 'contacted', 'talking', 'negotiating', 'won', 'lost', 'paused'];
const KINDS = ['partner', 'press', 'sponsor', 'investor', 'customer', 'contributor', 'vendor', 'other'];
const slug = s => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
const today = () => new Date().toISOString().slice(0, 10);
const num = v => {
  const raw = typeof v === 'number' ? null : String(v).replace(/[, _]/g, '').replace(/^[^\d+-.]+|[^\d.]+$/g, '');
  if (raw !== null && !/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(raw)) throw new Error(`"${v}" is not a number`);
  const n = typeof v === 'number' ? v : Number(raw);
  if (!Number.isFinite(n)) throw new Error(`"${v}" is not a number`);
  return n;
};
const fmt = (v, unit = '') => {
  const s = Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : Math.abs(v) >= 1e4 ? `${(v / 1e3).toFixed(1)}k` : String(Math.round(v * 100) / 100);
  return unit === '$' || unit === '€' ? `${unit}${s}` : unit ? `${s} ${unit}` : s;
};

class Business {
  constructor(brain, memory) {
    this.brain = brain;
    this.memory = memory;
  }

  // ---------------------------------------------------------------- metrics
  loadMetrics() {
    try { return JSON.parse(this.brain.read('metrics.json', '{"metrics":{}}')); } catch { return { metrics: {} }; }
  }

  recordMetric({ name, value, unit, note, by = 'founder', at }) {
    const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!clean) throw new Error('metric name is required');
    const why = this.memory.check(`${clean} ${note || ''}`);
    if (why) throw new Error(`not recorded: ${why}`);
    const v = num(value);
    const data = this.loadMetrics();
    const key = slug(clean);
    const m = (data.metrics[key] ||= { name: clean, unit: '', description: '', points: [] });
    if (unit !== undefined && unit !== null && unit !== '') m.unit = String(unit).slice(0, 12);
    m.points.push({ at: at || new Date().toISOString(), value: v, ...(note ? { note: String(note).slice(0, 160) } : {}), by });
    m.points.sort((a, b) => a.at.localeCompare(b.at));
    if (m.points.length > 2000) m.points = m.points.slice(-2000);
    this.saveMetrics(data, by, `${clean} = ${fmt(v, m.unit)}${note ? ` (${note})` : ''}`);
    return { key, ...this.metricSummary(key, m) };
  }

  deleteMetric(key) {
    const data = this.loadMetrics();
    if (!data.metrics[key]) throw new Error('metric not found');
    const name = data.metrics[key].name;
    delete data.metrics[key];
    this.saveMetrics(data, 'founder', `removed metric ${name}`);
  }

  saveMetrics(data, by, summary) {
    this.memory.write('metrics.json', JSON.stringify(data, null, 2), { by, summary: `metric: ${summary}` });
    this.brain.write('metrics.md', this.metricsMarkdown(data));
  }

  // Latest value per day, for charts and trends.
  daily(m, days = 30) {
    const byDay = new Map();
    for (const p of m.points) byDay.set(p.at.slice(0, 10), p.value);
    return [...byDay.entries()].slice(-days).map(([day, value]) => ({ day, value }));
  }

  metricSummary(key, m) {
    const pts = m.points;
    const latest = pts.at(-1);
    const days = this.daily(m, 30);
    // With several days of history, trend by day; on the first day, by value.
    const byDay = days.length > 1;
    const series = byDay ? days : pts.slice(-30).map(p => ({ day: p.at, value: p.value }));
    const prev = byDay ? days.at(-2).value : pts.length > 1 ? pts.at(-2).value : null;
    return {
      key, name: m.name, unit: m.unit, description: m.description || '',
      latest: latest ? latest.value : null, latestAt: latest ? latest.at : null, latestNote: latest?.note || '',
      previous: prev, change: prev !== null && latest ? latest.value - prev : null,
      changeLabel: byDay ? 'vs previous day' : 'vs previous value',
      series,
    };
  }

  metrics() {
    const data = this.loadMetrics();
    return Object.entries(data.metrics).map(([k, m]) => this.metricSummary(k, m))
      .sort((a, b) => String(b.latestAt).localeCompare(String(a.latestAt)));
  }

  metricsMarkdown(data = this.loadMetrics()) {
    const rows = Object.entries(data.metrics).map(([k, m]) => {
      const s = this.metricSummary(k, m);
      return `| ${m.name} | ${s.latest === null ? '' : fmt(s.latest, m.unit)} | ${s.change === null ? '' : (s.change >= 0 ? '+' : '') + fmt(s.change, m.unit)} | ${(s.latestAt || '').slice(0, 16).replace('T', ' ')} |`;
    });
    return `# Key numbers\n\n> Generated from metrics.json. Specialists record numbers with record_metric; history is kept for trends.\n\n| Metric | Latest | Change vs previous day | Updated |\n|---|---|---|---|\n${rows.join('\n')}\n`;
  }

  // --------------------------------------------------------------- pipeline
  loadPipeline() {
    try { return JSON.parse(this.brain.read('pipeline.json', '{"items":[]}')); } catch { return { items: [] }; }
  }

  // Create or update a contact / deal. Matches by id, else by name (case-insensitive).
  upsert(input, by = 'founder') {
    const data = this.loadPipeline();
    const name = String(input.name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    let item = input.id ? data.items.find(i => i.id === input.id) : null;
    if (!item && name) item = data.items.find(i => i.name.toLowerCase() === name.toLowerCase());
    if (!item && !name) throw new Error('name is required');
    const fields = {};
    if (name && (!item || input.id)) fields.name = name; // matching by name never renames
    for (const k of ['org', 'next', 'notes', 'contact', 'link']) if (input[k] !== undefined) fields[k] = String(input[k]).slice(0, k === 'notes' ? 1500 : 200).trim();
    if (input.kind !== undefined) { if (!KINDS.includes(input.kind)) throw new Error(`kind must be one of ${KINDS.join(', ')}`); fields.kind = input.kind; }
    if (input.stage !== undefined) { if (!STAGES.includes(input.stage)) throw new Error(`stage must be one of ${STAGES.join(', ')}`); fields.stage = input.stage; }
    if (input.owner !== undefined) fields.owner = String(input.owner).slice(0, 40);
    if (input.followUp !== undefined) {
      if (input.followUp && !/^\d{4}-\d\d-\d\d$/.test(input.followUp)) throw new Error('follow-up date must look like 2026-12-31');
      fields.followUp = input.followUp || '';
    }
    const why = this.memory.check(Object.values(fields).join(' '));
    if (why) throw new Error(`not saved: ${why}`);
    const now = new Date().toISOString();
    if (item) {
      const changed = Object.keys(fields).filter(k => fields[k] !== item[k]);
      Object.assign(item, fields, { updated: now });
      this.savePipeline(data, by, `${item.name}: ${changed.map(k => `${k} → ${String(fields[k]).slice(0, 50)}`).join(', ') || 'touched'}`);
    } else {
      item = { id: crypto.randomBytes(4).toString('hex'), kind: 'other', stage: 'lead', org: '', next: '', followUp: '', notes: '', owner: by, ...fields, created: now, updated: now };
      data.items.push(item);
      this.savePipeline(data, by, `added ${item.name} (${item.kind}, ${item.stage})`);
    }
    return item;
  }

  removeFromPipeline(id) {
    const data = this.loadPipeline();
    const item = data.items.find(i => i.id === id);
    if (!item) throw new Error('not found');
    data.items = data.items.filter(i => i.id !== id);
    this.savePipeline(data, 'founder', `removed ${item.name}`);
  }

  savePipeline(data, by, summary) {
    this.memory.write('pipeline.json', JSON.stringify(data, null, 2), { by, summary: `pipeline: ${summary}` });
    this.brain.write('pipeline.md', this.pipelineMarkdown(data));
  }

  pipeline() { return this.loadPipeline().items; }
  active() { return this.pipeline().filter(i => !['won', 'lost'].includes(i.stage)); }
  due(date = today()) { return this.active().filter(i => i.followUp && i.followUp <= date).sort((a, b) => a.followUp.localeCompare(b.followUp)); }

  pipelineMarkdown(data = this.loadPipeline()) {
    const parts = STAGES.map(st => {
      const items = data.items.filter(i => i.stage === st);
      if (!items.length) return '';
      return `## ${st[0].toUpperCase() + st.slice(1)}\n${items.map(i => `- **${i.name}**${i.org ? ` (${i.org})` : ''}, ${i.kind}${i.next ? `. Next: ${i.next}` : ''}${i.followUp ? `. Follow up ${i.followUp}` : ''}${i.notes ? `\n  ${i.notes.replace(/\n/g, ' ')}` : ''}`).join('\n')}`;
    }).filter(Boolean);
    return `# Pipeline\n\n> Contacts and deals: partners, press, sponsors, investors, contributors. Generated from pipeline.json.\n\n${parts.join('\n\n') || '_(empty)_'}\n`;
  }

  // ------------------------------------------------------- prompt context
  contextSection() {
    const metrics = this.metrics().slice(0, 20);
    const active = this.active();
    const due = this.due();
    const lines = [];
    if (metrics.length) {
      lines.push(`<key numbers (latest)>\n${metrics.map(m => `- ${m.name}: ${m.latest === null ? '?' : fmt(m.latest, m.unit)}${m.change ? ` (${m.change > 0 ? '+' : ''}${fmt(m.change, m.unit)} ${m.changeLabel})` : ''}, ${String(m.latestAt).slice(0, 10)}`).join('\n')}\n</key numbers>`);
    }
    if (active.length) {
      lines.push(`<pipeline (active contacts and deals)>\n${active.slice(0, 30).map(i => `- ${i.name}${i.org ? ` (${i.org})` : ''}: ${i.kind}, ${i.stage}${i.next ? `; next: ${i.next}` : ''}${i.followUp ? `; follow up ${i.followUp}${due.includes(i) ? ' (DUE)' : ''}` : ''}`).join('\n')}\n</pipeline>`);
    }
    return lines.join('\n\n');
  }
}

module.exports = { Business, STAGES, KINDS, fmt };
