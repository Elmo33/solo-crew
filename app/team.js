// Your team: which specialists are switched on, plus custom specialists you
// create. Built-in roles live in agents/*.md (shipped with solo-crew); custom
// ones in the brain (specialists/<id>.md) because they're part of your company.
// Switching a role off hides it everywhere but keeps its notes, chats and files.
const fs = require('fs');
const path = require('path');
const { loadRoles } = require('./agents');

const GROUPS = ['Lead', 'Product', 'Engineering', 'Growth', 'Business', 'Other'];
const ALWAYS_ON = ['chief-of-staff'];

const PRESETS = {
  essentials: { label: 'Just the essentials', roles: ['chief-of-staff', 'engineer', 'marketing', 'support'], blurb: 'A lean start: build, tell people, answer them.' },
  'solo-saas': { label: 'Solo SaaS / web app', roles: ['chief-of-staff', 'product-manager', 'engineer', 'qa', 'devops', 'marketing', 'content', 'support', 'legal', 'finance'], blurb: 'Shipping and running a product people sign up for.' },
  creator: { label: 'Creator / content business', roles: ['chief-of-staff', 'marketing', 'content', 'designer', 'support', 'legal', 'finance'], blurb: 'Audience, content, brand deals and money.' },
  everyone: { label: 'Everyone', roles: null, blurb: 'All built-in specialists.' },
};

const slug = s => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
const oneLine = s => String(s || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();

class Team {
  constructor({ agentsDir, brain, config }) {
    Object.assign(this, { agentsDir, brain, config });
    this.customDir = path.join(brain.root, 'specialists');
  }

  builtIn() { return loadRoles(this.agentsDir); }

  custom() {
    if (!fs.existsSync(this.customDir)) return {};
    const roles = loadRoles(this.customDir);
    for (const r of Object.values(roles)) r.custom = true;
    return roles;
  }

  all() {
    const b = this.builtIn();
    const c = this.custom();
    for (const id of Object.keys(c)) if (b[id]) delete c[id]; // built-ins win on a clash
    return { ...b, ...c };
  }

  configured() { return Array.isArray(this.config.data.team?.enabled); }

  enabledIds() {
    const all = this.all();
    // Not set up yet: everything on (existing installs keep working as before).
    const list = this.configured() ? this.config.data.team.enabled : Object.keys(all);
    return [...new Set([...ALWAYS_ON, ...list])].filter(id => all[id]);
  }

  // The live roles object everything else uses; mutated in place so the
  // engines, automations and server always see the current team.
  apply(target) {
    const all = this.all();
    const on = new Set(this.enabledIds());
    for (const k of Object.keys(target)) delete target[k];
    for (const [id, r] of Object.entries(all)) if (on.has(id)) target[id] = r;
    // make sure every enabled role has a notes file and an inbox
    for (const id of on) {
      if (!this.brain.read(`roles/${id}.md`)) this.brain.write(`roles/${id}.md`, `# ${all[id].title} notes\n\n> Owned by the \`${id}\` specialist. Durable facts and decisions only.\n\n## Notes\n`);
      if (!this.brain.read(`inbox/${id}.md`)) this.brain.write(`inbox/${id}.md`, `# Inbox: ${id}\n\n<!-- - [ ] YYYY-MM-DD from <role>: task — context -->\n`);
    }
    return target;
  }

  list() {
    const all = this.all();
    const on = new Set(this.enabledIds());
    return Object.values(all).map(r => ({
      id: r.id, title: r.title, icon: r.icon, group: r.group, tagline: r.tagline, custom: Boolean(r.custom),
      enabled: on.has(r.id), required: ALWAYS_ON.includes(r.id), prompt: r.custom ? r.prompt : undefined,
    }));
  }

  setEnabled(ids) {
    const all = this.all();
    const clean = [...new Set([...ALWAYS_ON, ...(ids || []).filter(id => all[id])])];
    this.config.data.team = { ...(this.config.data.team || {}), enabled: clean, updated: new Date().toISOString() };
    this.config.save();
    return clean;
  }

  presets() {
    const all = Object.keys(this.builtIn());
    return Object.entries(PRESETS).map(([key, p]) => ({ key, label: p.label, blurb: p.blurb, roles: (p.roles || all).filter(id => all.includes(id)) }));
  }

  // ----------------------------------------------------------- custom roles
  saveCustom(input, existingId = null) {
    const title = oneLine(input.title || input.name).slice(0, 40);
    if (!title) throw new Error('Give the specialist a name');
    const tagline = oneLine(input.tagline).slice(0, 90) || `Your ${title.toLowerCase()}`;
    const prompt = String(input.prompt || '').trim().slice(0, 6000);
    if (prompt.length < 30) throw new Error('Describe what this specialist does in a few sentences (at least 30 characters)');
    const group = GROUPS.includes(input.group) ? input.group : 'Other';
    const icon = oneLine(input.icon).slice(0, 4) || '🤖';
    let id = existingId;
    if (!id) {
      const base = slug(title) || 'specialist';
      id = base;
      const taken = new Set(Object.keys(this.all()));
      for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
    } else if (!this.custom()[id]) throw new Error('Only custom specialists can be edited');
    const body = prompt.startsWith('You are') ? prompt : `You are the **${title}**. ${prompt}`;
    const md = `---\nname: ${id}\ntitle: ${title}\nicon: ${icon}\ngroup: ${group}\ntagline: ${tagline}\ndescription: ${tagline}\n---\n\n${body}\n`;
    fs.mkdirSync(this.customDir, { recursive: true });
    fs.writeFileSync(path.join(this.customDir, `${id}.md`), md);
    if (!existingId && this.configured()) this.setEnabled([...this.config.data.team.enabled, id]);
    return id;
  }

  removeCustom(id) {
    const file = path.join(this.customDir, `${id}.md`);
    if (!fs.existsSync(file)) throw new Error('Only custom specialists can be deleted');
    const archive = path.join(this.customDir, 'archive');
    fs.mkdirSync(archive, { recursive: true });
    fs.renameSync(file, path.join(archive, `${id}-${Date.now()}.md`));
    if (this.configured()) this.setEnabled(this.config.data.team.enabled.filter(x => x !== id));
  }
}

module.exports = { Team, PRESETS, GROUPS, ALWAYS_ON };
