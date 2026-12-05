// Law pack: official texts of the laws a one-person software business runs
// into most, downloaded from the official publishers into the brain as
// readable markdown (legal/laws/<jurisdiction>/<id>.md), one heading per
// article, with source, licence and download date on every file.
//
// Why download instead of bundling: laws change. A frozen copy in the repo
// would quietly go stale. Downloading keeps the repo small, every file says
// when it was fetched, and `update()` refreshes only what changed.
//
// Reuse terms (all allow commercial reuse with attribution):
//   EU    EUR-Lex, Commission Decision 2011/833/EU
//   Spain BOE; laws are excluded from copyright (Ley de Propiedad Intelectual art. 13)
//   UK    legislation.gov.uk, Open Government Licence v3.0
//   US    federal government works are public domain (17 U.S.C. 105); state law under
//         the government edicts doctrine (Georgia v. Public.Resource.Org, 2020)
// Only the official text is downloaded: no commercial annotations or commentary.
'use strict';
const crypto = require('crypto');

const UA = 'solo-crew-law-pack/1.0 (+https://github.com/Elmo33/solo-crew)';
const DIR = 'legal/laws';
const META = `${DIR}/pack.json`;
const STALE_DAYS = 30;

const ATTRIBUTION = {
  eurlex: 'Source: EUR-Lex, https://eur-lex.europa.eu. © European Union. Reused under Commission Decision 2011/833/EU. Only the Official Journal of the European Union is authentic.',
  boe: 'Fuente: Agencia Estatal Boletín Oficial del Estado (BOE), https://www.boe.es. Texto consolidado, sin valor jurídico oficial; para fines jurídicos, la publicación oficial en el BOE.',
  clml: 'Contains public sector information licensed under the Open Government Licence v3.0. © Crown and database right, legislation.gov.uk.',
  ecfr: 'Source: eCFR, https://www.ecfr.gov. U.S. Government work, public domain. The eCFR is an editorial compilation, not an official legal edition of the CFR.',
  leginfo: 'Source: California Legislative Information, https://leginfo.legislature.ca.gov. Official state law text, not subject to copyright (government edicts doctrine).',
};

// optional: true = only downloaded with --all (very large texts).
const CATALOG = [
  // ---- EU
  { id: 'gdpr', j: 'eu', title: 'General Data Protection Regulation (EU) 2016/679', source: 'eurlex', ref: '32016R0679' },
  { id: 'eprivacy', j: 'eu', title: 'ePrivacy Directive 2002/58/EC (cookies, electronic marketing)', source: 'eurlex', ref: '32002L0058' },
  { id: 'dsa', j: 'eu', title: 'Digital Services Act, Regulation (EU) 2022/2065', source: 'eurlex', ref: '32022R2065' },
  { id: 'ai-act', j: 'eu', title: 'Artificial Intelligence Act, Regulation (EU) 2024/1689', source: 'eurlex', ref: '32024R1689' },
  { id: 'data-act', j: 'eu', title: 'Data Act, Regulation (EU) 2023/2854', source: 'eurlex', ref: '32023R2854' },
  { id: 'consumer-rights', j: 'eu', title: 'Consumer Rights Directive 2011/83/EU', source: 'eurlex', ref: '32011L0083' },
  { id: 'digital-content', j: 'eu', title: 'Digital Content and Services Directive (EU) 2019/770', source: 'eurlex', ref: '32019L0770' },
  { id: 'unfair-terms', j: 'eu', title: 'Unfair Contract Terms Directive 93/13/EEC', source: 'eurlex', ref: '31993L0013' },
  { id: 'copyright-dsm', j: 'eu', title: 'Copyright in the Digital Single Market Directive (EU) 2019/790', source: 'eurlex', ref: '32019L0790' },
  { id: 'accessibility-act', j: 'eu', title: 'European Accessibility Act, Directive (EU) 2019/882', source: 'eurlex', ref: '32019L0882' },
  // ---- Spain
  { id: 'constitucion', j: 'es', title: 'Constitución Española', source: 'boe', ref: 'BOE-A-1978-31229' },
  { id: 'lopdgdd', j: 'es', title: 'Ley Orgánica 3/2018, de Protección de Datos Personales y garantía de los derechos digitales (LOPDGDD)', source: 'boe', ref: 'BOE-A-2018-16673' },
  { id: 'lssi', j: 'es', title: 'Ley 34/2002, de servicios de la sociedad de la información y de comercio electrónico (LSSI)', source: 'boe', ref: 'BOE-A-2002-13758' },
  { id: 'estatuto-trabajadores', j: 'es', title: 'Real Decreto Legislativo 2/2015, Estatuto de los Trabajadores', source: 'boe', ref: 'BOE-A-2015-11430' },
  { id: 'trabajo-autonomo', j: 'es', title: 'Ley 20/2007, del Estatuto del trabajo autónomo', source: 'boe', ref: 'BOE-A-2007-13409' },
  { id: 'propiedad-intelectual', j: 'es', title: 'Real Decreto Legislativo 1/1996, Ley de Propiedad Intelectual', source: 'boe', ref: 'BOE-A-1996-8930' },
  { id: 'marcas', j: 'es', title: 'Ley 17/2001, de Marcas', source: 'boe', ref: 'BOE-A-2001-23093' },
  { id: 'consumidores', j: 'es', title: 'Real Decreto Legislativo 1/2007, Ley General para la Defensa de los Consumidores y Usuarios', source: 'boe', ref: 'BOE-A-2007-20555' },
  { id: 'condiciones-generales', j: 'es', title: 'Ley 7/1998, sobre condiciones generales de la contratación', source: 'boe', ref: 'BOE-A-1998-8789' },
  { id: 'publicidad', j: 'es', title: 'Ley 34/1988, General de Publicidad', source: 'boe', ref: 'BOE-A-1988-26156' },
  { id: 'startups', j: 'es', title: 'Ley 28/2022, de fomento del ecosistema de las empresas emergentes (Ley de startups)', source: 'boe', ref: 'BOE-A-2022-21739' },
  { id: 'sociedades-capital', j: 'es', title: 'Real Decreto Legislativo 1/2010, Ley de Sociedades de Capital', source: 'boe', ref: 'BOE-A-2010-10544', optional: true },
  { id: 'codigo-civil', j: 'es', title: 'Código Civil', source: 'boe', ref: 'BOE-A-1889-4763', optional: true },
  // ---- UK
  { id: 'uk-gdpr', j: 'uk', title: 'UK GDPR (retained Regulation (EU) 2016/679, as amended)', source: 'clml', ref: 'eur/2016/679', unit: 'Article' },
  { id: 'dpa-2018', j: 'uk', title: 'Data Protection Act 2018', source: 'clml', ref: 'ukpga/2018/12', unit: 'Section' },
  { id: 'pecr', j: 'uk', title: 'Privacy and Electronic Communications (EC Directive) Regulations 2003 (PECR)', source: 'clml', ref: 'uksi/2003/2426', unit: 'Regulation' },
  { id: 'consumer-rights-act', j: 'uk', title: 'Consumer Rights Act 2015', source: 'clml', ref: 'ukpga/2015/15', unit: 'Section' },
  { id: 'online-safety-act', j: 'uk', title: 'Online Safety Act 2023', source: 'clml', ref: 'ukpga/2023/50', unit: 'Section', optional: true },
  // ---- US
  { id: 'ftc-endorsements', j: 'us', title: '16 CFR Part 255, FTC Guides Concerning Endorsements and Testimonials in Advertising', source: 'ecfr', ref: '16/255' },
  { id: 'ftc-reviews', j: 'us', title: '16 CFR Part 465, FTC Rule on the Use of Consumer Reviews and Testimonials', source: 'ecfr', ref: '16/465' },
  { id: 'coppa-rule', j: 'us', title: "16 CFR Part 312, Children's Online Privacy Protection Rule (COPPA)", source: 'ecfr', ref: '16/312' },
  { id: 'can-spam-rule', j: 'us', title: '16 CFR Part 316, CAN-SPAM Rule', source: 'ecfr', ref: '16/316' },
  { id: 'ccpa', j: 'us', title: 'California Consumer Privacy Act (Cal. Civ. Code §1798.100 et seq., as amended by CPRA)', source: 'leginfo',
    ref: 'https://leginfo.legislature.ca.gov/faces/codes_displayText.xhtml?lawCode=CIV&division=3.&title=1.81.5.&part=4.&chapter=&article=' },
];
const JURISDICTIONS = { eu: 'European Union', es: 'Spain', uk: 'United Kingdom', us: 'United States' };

// ------------------------------------------------------------------ text utils
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', laquo: '«', raquo: '»',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', sect: '§', middot: '·', ordm: 'º', ordf: 'ª', euro: '€', pound: '£',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', uuml: 'ü', Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Ntilde: 'Ñ', ccedil: 'ç' };
function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
    return ENTITIES[e] ?? m;
  });
}
const clean = s => decode(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const attr = (attrs, name) => (attrs.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i')) || attrs.match(new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`, 'i')) || [])[1] || '';
const stripNs = name => name.replace(/^[a-z0-9]+:/i, '');

// Minimal streaming tokenizer: yields {type:'open'|'close'|'text', name, attrs, text}.
function* tokens(src) {
  src = src.replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (m, t) => t.replace(/</g, '&lt;'));
  const re = /<(\/?)([a-zA-Z][\w:.-]*)([^>]*?)(\/?)>|<[!?][^>]*>/g;
  let last = 0, m;
  while ((m = re.exec(src))) {
    if (m.index > last) yield { type: 'text', text: src.slice(last, m.index) };
    last = re.lastIndex;
    if (!m[2]) continue;
    const name = stripNs(m[2]).toLowerCase();
    if (m[1]) yield { type: 'close', name };
    else { yield { type: 'open', name, attrs: m[3] || '' }; if (m[4] || /^(br|img|hr|meta|link|input)$/.test(name)) yield { type: 'close', name, selfClosing: true }; }
  }
  if (last < src.length) yield { type: 'text', text: src.slice(last) };
}

// Markdown builder: collects blocks, merges a heading with a following
// subtitle heading ("Article 6" + "Lawfulness of processing").
class Md {
  constructor() { this.out = []; }
  h(level, text) { text = text.replace(/\s+/g, ' ').trim(); if (text) this.out.push(`${'#'.repeat(level)} ${text}`); }
  sub(text) { // append a subtitle to the previous heading if there is one
    text = text.replace(/\s+/g, ' ').trim(); if (!text) return;
    const i = this.out.length - 1;
    if (i >= 0 && /^#{2,3} /.test(this.out[i]) && !this.out[i].includes(' — ')) this.out[i] += ` — ${text}`;
    else this.p(text);
  }
  p(text) { text = text.replace(/\s+/g, ' ').trim(); if (text) this.out.push(text); }
  toString() { return this.out.join('\n\n') + '\n'; }
}

// Generic block walker for HTML-like sources. classify(name, attrs, ctx) returns
// 'h2' | 'h3' | 'sub' | 'p' | 'skip' | null (null = not a block, keep text in parent).
function walk(src, classify) {
  const md = new Md();
  const stack = []; // {name, kind, buf}
  let skipDepth = 0;
  const top = () => { for (let i = stack.length - 1; i >= 0; i--) if (stack[i].kind) return stack[i]; return null; };
  const flush = b => {
    const t = clean(b.buf.join(' '));
    if (!t) return;
    if (b.kind === 'h2') md.h(2, t); else if (b.kind === 'h3') md.h(3, t); else if (b.kind === 'sub') md.sub(t); else md.p(t);
  };
  for (const tk of tokens(src)) {
    if (tk.type === 'open') {
      if (skipDepth) { if (!tk.selfClosing) skipDepth++; continue; }
      const kind = classify(tk.name, tk.attrs, stack);
      if (kind === 'skip') { skipDepth = 1; continue; }
      if (kind && top()) { flush(top()); top().buf = []; } // nested block: flush parent text so far
      stack.push({ name: tk.name, kind, buf: [] });
    } else if (tk.type === 'close') {
      if (skipDepth) { if (!tk.selfClosing) skipDepth--; continue; }
      if (tk.selfClosing) { const b = top(); if (b && tk.name === 'br') b.buf.push(' '); continue; }
      let i = stack.length - 1;
      while (i >= 0 && stack[i].name !== tk.name) i--;
      if (i < 0) continue;
      while (stack.length > i) {
        const b = stack.pop();
        if (b.kind) flush(b);
        else { const t = top(); if (t) t.buf.push(...b.buf); }
      }
    } else if (!skipDepth) {
      const b = stack[stack.length - 1];
      if (b) b.buf.push(tk.text);
    }
  }
  while (stack.length) { const b = stack.pop(); if (b.kind) flush(b); else { const t = top(); if (t) t.buf.push(...b.buf); } }
  return md.toString();
}

// ------------------------------------------------------------------ converters
const SKIP_HTML = /^(script|style|head|nav|header|footer|noscript|button|form|select|svg)$/;

// EUR-Lex HTML, both the Official Journal layout (oj-*) and consolidated texts.
function eurlexToMd(html) {
  const body = (html.match(/<body[\s\S]*<\/body>/i) || [html])[0];
  return walk(body, (name, attrs) => {
    if (SKIP_HTML.test(name)) return 'skip';
    const cls = attr(attrs, 'class');
    if (/(^|\s)(oj-ti-art|title-article-norm)(\s|$)/.test(cls)) return 'h3';
    if (/(^|\s)(oj-sti-art|stitle-article-norm)(\s|$)/.test(cls)) return 'sub';
    if (/(^|\s)(oj-ti-section-1|title-division-1|title-annex-1|oj-doc-ti|title-doc-first)(\s|$)/.test(cls)) return 'h2';
    if (/(^|\s)(oj-ti-section-2|title-division-2|title-annex-2)(\s|$)/.test(cls)) return 'sub';
    if (/^(p|li|tr|h1|h2|h3|h4|h5|h6)$/.test(name)) return 'p';
    return null;
  });
}

// BOE "legislación consolidada" API XML: <bloque tipo=...><version ...><p class=...>.
// Each bloque keeps every historical version; the last one is the text in force.
function boeToMd(xml) {
  const md = new Md();
  const blocks = xml.match(/<bloque\b[\s\S]*?<\/bloque>/g) || [];
  for (const b of blocks) {
    const versions = b.match(/<version\b[\s\S]*?<\/version>/g) || [];
    const v = versions[versions.length - 1];
    if (!v) continue;
    const paras = v.match(/<p\b[^>]*>[\s\S]*?<\/p>/g) || [];
    let pendingNum = null;
    for (const p of paras) {
      const cls = attr(p.slice(0, p.indexOf('>')), 'class');
      const t = clean(p);
      if (!t) continue;
      if (/^articulo/.test(cls)) { md.h(3, t); continue; }
      if (/_num$/.test(cls)) { pendingNum = t; continue; }
      if (/_tit$/.test(cls)) { md.h(2, pendingNum ? `${pendingNum}. ${t}` : t); pendingNum = null; continue; }
      if (/^(titulo|capitulo|seccion|libro|parte|centro_redonda|centro_negrita|anexo)/.test(cls)) { md.h(2, t); continue; }
      if (pendingNum) { md.h(2, pendingNum); pendingNum = null; }
      md.p(t);
    }
    if (pendingNum) md.h(2, pendingNum);
  }
  return md.toString();
}

// legislation.gov.uk Crown Legislation Markup Language (CLML) XML.
function clmlToMd(xml, unit = 'Section') {
  const md = new Md();
  const body = xml.replace(/<(ukm:Metadata|Metadata|Commentaries|Contents|Versions|Resources)\b[\s\S]*?<\/\1>/g, '');
  const stack = [];
  let groupTitle = '', text = [], numBuf = [], titleBuf = [], schedule = '', headPrefix = '', pnum = '';
  const inside = n => stack.includes(n);
  const flushText = () => { const t = clean(text.join(' ')); if (t) { md.p(pnum ? `${pnum} ${t}` : t); pnum = ''; } text = []; };
  for (const tk of tokens(body)) {
    if (tk.type === 'open') {
      stack.push(tk.name);
      if (tk.name === 'number' || tk.name === 'pnumber') numBuf = [];
      if (tk.name === 'title') titleBuf = [];
      if (tk.name === 'text' && text.length) { flushText(); }
      if (tk.name === 'schedule') schedule = '';
    } else if (tk.type === 'close') {
      if (tk.selfClosing) continue;
      const name = tk.name;
      const i = stack.lastIndexOf(name); if (i >= 0) stack.length = i;
      const parent = stack[stack.length - 1];
      if (name === 'number') {
        const n = clean(numBuf.join(' '));
        if (parent === 'schedule') schedule = n;
        if (/^(part|chapter|schedule|division|euparttitle|eutitle|euchapter|eusection)$/.test(parent)) headPrefix = n;
        continue;
      }
      if (name === 'title') {
        const t = clean(titleBuf.join(' '));
        if (parent === 'p1group') groupTitle = t;
        else if (/^(part|chapter|pblock|psubblock|schedule|titleblock|division|euparttitle|eutitle|euchapter|eusection)$/.test(parent)) { flushText(); md.h(2, headPrefix ? `${headPrefix}. ${t}` : t); headPrefix = ''; }
        titleBuf = [];
        continue;
      }
      if (name === 'pnumber') {
        const n = clean(numBuf.join(' '));
        if (parent === 'p1') {
          flushText();
          const label = /^[a-z]/i.test(n) ? n : `${schedule ? `${schedule}, paragraph` : unit} ${n}`;
          md.h(3, groupTitle ? `${label} — ${groupTitle}` : label);
          groupTitle = '';
        } else { flushText(); pnum = `(${n.replace(/^\(|\)$/g, '')})`; }
        continue;
      }
      if (name === 'text') flushText();
      if (name === 'p1group') groupTitle = '';
    } else {
      if (inside('number') || inside('pnumber')) numBuf.push(tk.text);
      else if (inside('title')) titleBuf.push(tk.text);
      else if (inside('body') || inside('schedules') || inside('eubody') || inside('primary') || inside('secondary') || inside('euretained')) {
        if (inside('text') || inside('listitem') || inside('blockamendment')) text.push(tk.text);
      }
    }
  }
  flushText();
  return md.toString();
}

// eCFR versioner XML: DIV5 (part) / DIV6 (subpart) / DIV8 (section), HEAD, P.
function ecfrToMd(xml) {
  return walk(xml, (name, attrs, stack) => {
    if (name === 'head') {
      const div = [...stack].reverse().find(s => /^div\d$/.test(s.name));
      return div && div.name === 'div8' ? 'h3' : 'h2';
    }
    if (/^(p|fp|note|extract|cita|auth|source)$/.test(name)) return name === 'cita' ? 'skip' : 'p';
    return null;
  });
}

// California leginfo page: sections are <h6>1798.100.</h6> followed by <p>.
function leginfoToMd(html) {
  const main = (html.match(/<div[^>]+id="manylawsections"[\s\S]*$/i) || [html])[0];
  return walk(main, (name) => {
    if (SKIP_HTML.test(name)) return 'skip';
    if (name === 'h6') return 'h3';
    if (/^h[1-5]$/.test(name)) return 'h2';
    if (/^(p|li)$/.test(name)) return 'p';
    return null;
  }).replace(/^### (\d+(?:\.\d+)*)\.?$/gm, '### Section $1');
}

// ------------------------------------------------------------------ fetchers
async function get(fetchImpl, url, accept) {
  const res = await fetchImpl(url, { headers: { 'User-Agent': UA, Accept: accept || '*/*' }, redirect: 'follow' });
  if (!res.ok) throw new Error(`${new URL(url).hostname} answered ${res.status}`);
  return res.text();
}

const FETCHERS = {
  // Picks the latest consolidated version when EUR-Lex has one (0xxxxXxxxx-YYYYMMDD),
  // otherwise the act as published in the Official Journal.
  async eurlex(law, f) {
    let celex = law.ref, versionDate = null;
    try {
      const all = await get(f, `https://eur-lex.europa.eu/legal-content/EN/ALL/?uri=CELEX:${law.ref}`, 'text/html');
      const base = '0' + law.ref.slice(1);
      const found = [...all.matchAll(new RegExp(`${base}-(\\d{8})`, 'g'))].map(m => m[1]).sort();
      if (found.length) { versionDate = found[found.length - 1]; celex = `${base}-${versionDate}`; }
    } catch { /* fall back to the original act */ }
    const url = `https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:${celex}`;
    const md = eurlexToMd(await get(f, url, 'text/html'));
    return { md, url: `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${celex}`,
      version: versionDate ? `consolidated version of ${fmtYmd(versionDate)}` : 'as published in the Official Journal (no consolidated version found)' };
  },
  async boe(law, f) {
    const api = `https://www.boe.es/datosabiertos/api/legislacion-consolidada/id/${law.ref}`;
    let version = 'latest consolidated version';
    try {
      const meta = await get(f, `${api}/metadatos`, 'application/xml');
      const upd = (meta.match(/<fecha_actualizacion>(\d{8})/) || [])[1];
      const outdated = /desactualizad/i.test(meta);
      if (upd) version = `consolidated text updated ${fmtYmd(upd)}${outdated ? ' (BOE marks it as pending a newer amendment)' : ''}`;
    } catch { /* metadata is optional */ }
    const md = boeToMd(await get(f, `${api}/texto`, 'application/xml'));
    return { md, url: `https://www.boe.es/buscar/act.php?id=${law.ref}`, version };
  },
  async clml(law, f) {
    const url = `https://www.legislation.gov.uk/${law.ref}/data.xml`;
    const xml = await get(f, url, 'application/xml');
    const valid = (xml.match(/<dct:valid>([\d-]+)<\/dct:valid>/) || [])[1];
    return { md: clmlToMd(xml, law.unit), url: `https://www.legislation.gov.uk/${law.ref}`, version: valid ? `revised version valid from ${valid}` : 'latest revised version' };
  },
  async ecfr(law, f) {
    const [title, part] = law.ref.split('/');
    const titles = JSON.parse(await get(f, 'https://www.ecfr.gov/api/versioner/v1/titles.json', 'application/json'));
    const t = (titles.titles || []).find(x => String(x.number) === title);
    const date = t && (t.up_to_date_as_of || t.latest_issue_date);
    if (!date) throw new Error(`eCFR has no date for title ${title}`);
    const xml = await get(f, `https://www.ecfr.gov/api/versioner/v1/full/${date}/title-${title}.xml?part=${part}`, 'application/xml');
    return { md: ecfrToMd(xml), url: `https://www.ecfr.gov/current/title-${title}/part-${part}`, version: `eCFR, up to date as of ${date}` };
  },
  async leginfo(law, f) {
    return { md: leginfoToMd(await get(f, law.ref, 'text/html')), url: law.ref, version: 'current text on leginfo' };
  },
};
function fmtYmd(s) { return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`; }

// ------------------------------------------------------------------ search
const STOP = new Set('the and for that with this from are was were has have not but any all its into such shall may which other than where when what does about under upon del las los una por para con que como sus son sin sobre entre este esta estos estas cuando donde tiene tienen será podrá deberá'.split(' '));
const fold = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const words = s => fold(s).match(/[a-z0-9]+/g) || [];
const terms = q => [...new Set(words(q).filter(w => (w.length > 2 || /\d/.test(w)) && !STOP.has(w)))];

function sections(md) {
  const out = [];
  let part = '', cur = null;
  for (const line of md.split('\n')) {
    if (line.startsWith('## ')) { part = line.slice(3); continue; }
    if (line.startsWith('### ')) { cur = { heading: line.slice(4), part, lines: [] }; out.push(cur); continue; }
    if (cur && line.trim() && !line.startsWith('>')) cur.lines.push(line);
  }
  return out;
}

class LawPack {
  constructor({ brain, fetchImpl, log = () => {}, delayMs = 800, now = () => new Date() } = {}) {
    this.brain = brain;
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.log = log;
    this.delayMs = delayMs;
    this.now = now;
    this.running = null;
    this.cache = new Map(); // id -> {checkedAt, sections}
  }

  meta() { try { return JSON.parse(this.brain.read(META, '{}') || '{}'); } catch { return {}; } }
  saveMeta(m) { this.brain.write(META, JSON.stringify(m, null, 2) + '\n'); }

  catalog() { return CATALOG; }

  status() {
    const m = this.meta();
    const laws = CATALOG.map(l => ({ id: l.id, title: l.title, jurisdiction: l.j, optional: Boolean(l.optional), ...(m.laws?.[l.id] || {}) }));
    const got = laws.filter(l => l.file);
    const oldest = got.map(l => l.checkedAt).sort()[0] || null;
    const ageDays = oldest ? (this.now() - new Date(oldest)) / 86400000 : null;
    return { installed: got.length > 0, count: got.length, total: CATALOG.filter(l => !l.optional).length, laws, oldest,
      stale: ageDays !== null && ageDays > STALE_DAYS, running: Boolean(this.running), progress: this.running?.progress || null,
      failed: laws.filter(l => l.error).map(l => ({ id: l.id, error: l.error })) };
  }

  select({ only, laws, all } = {}) {
    const js = only ? String(only).split(',').map(s => s.trim().toLowerCase()).filter(Boolean) : null;
    const ids = laws ? String(laws).split(',').map(s => s.trim().toLowerCase()).filter(Boolean) : null;
    return CATALOG.filter(l => (ids ? ids.includes(l.id) : (all || !l.optional) && (!js || js.includes(l.j))));
  }

  // Download (or refresh) laws. Sequential and polite. Never throws for a
  // single law: failures are recorded per law and the rest continue.
  update(opts = {}) {
    if (this.running) return this.running.promise;
    const list = this.select(opts);
    const progress = { done: 0, total: list.length, current: null, changed: [], failed: [] };
    const run = async () => {
      const m = this.meta(); m.laws = m.laws || {};
      for (const law of list) {
        progress.current = law.title;
        opts.onProgress?.({ ...progress });
        try {
          const r = await FETCHERS[law.source](law, this.fetch);
          const body = r.md.trim();
          if (body.length < 500 || !/^### /m.test(body)) throw new Error('the source returned no recognisable law text (it may be blocking automated downloads or have changed its format)');
          const hash = crypto.createHash('sha256').update(body).digest('hex').slice(0, 16);
          const rel = `${DIR}/${law.j}/${law.id}.md`;
          const at = this.now().toISOString();
          const prev = m.laws[law.id];
          if (!prev || prev.hash !== hash || !this.brain.read(rel)) {
            const head = `# ${law.title}\n\n> ${JURISDICTIONS[law.j]}. Official text: ${r.url}\n> Version: ${r.version}. Downloaded ${at.slice(0, 10)} by solo-crew.\n> ${ATTRIBUTION[law.source]}\n\n`;
            this.brain.write(rel, head + body + '\n');
            if (prev) progress.changed.push(law.id);
            m.laws[law.id] = { file: rel, url: r.url, version: r.version, hash, downloadedAt: at, checkedAt: at, bytes: body.length };
          } else {
            m.laws[law.id] = { ...prev, checkedAt: at, error: undefined };
          }
          this.cache.delete(law.id);
        } catch (e) {
          m.laws[law.id] = { ...(m.laws[law.id] || {}), error: e.message, failedAt: this.now().toISOString() };
          progress.failed.push({ id: law.id, error: e.message });
          this.log(`law pack: ${law.id} failed: ${e.message}`);
        }
        progress.done++;
        this.saveMeta(m);
        opts.onProgress?.({ ...progress });
        if (this.delayMs && progress.done < list.length) await new Promise(r => setTimeout(r, this.delayMs));
      }
      this.writeIndex();
      progress.current = null;
      return progress;
    };
    const promise = run().finally(() => { this.running = null; });
    this.running = { promise, progress };
    return promise;
  }

  writeIndex() {
    const m = this.meta();
    const rows = Object.keys(JURISDICTIONS).map(j => {
      const items = CATALOG.filter(l => l.j === j && m.laws?.[l.id]?.file).map(l => {
        const x = m.laws[l.id];
        return `- [${l.title}](${l.id}.md): ${x.version}, checked ${String(x.checkedAt).slice(0, 10)}${x.error ? ` (last update failed: ${x.error})` : ''}`;
      });
      return items.length ? `## ${JURISDICTIONS[j]}\n${items.map(x => x.replace(/\]\(([^)]+)\.md\)/, `](${j}/$1.md)`)).join('\n')}` : '';
    }).filter(Boolean);
    this.brain.write(`${DIR}/INDEX.md`, `# Law pack\n\n> Official texts downloaded by \`npm run law-pack\`. Search them with search_law; read one article with read_law.\n\n${rows.join('\n\n')}\n`);
  }

  load(law) {
    const x = this.meta().laws?.[law.id];
    if (!x?.file) return null;
    const c = this.cache.get(law.id);
    if (c && c.checkedAt === x.checkedAt && c.hash === x.hash) return c;
    const text = this.brain.read(x.file);
    if (!text) return null;
    const v = { checkedAt: x.checkedAt, hash: x.hash, url: x.url, version: x.version, sections: sections(text) };
    this.cache.set(law.id, v);
    return v;
  }

  search(query, { jurisdiction, limit = 6 } = {}) {
    const ts = terms(query);
    if (!ts.length) return [];
    const phrase = words(query).join(' ');
    const hits = [];
    for (const law of CATALOG) {
      if (jurisdiction && law.j !== String(jurisdiction).toLowerCase()) continue;
      const d = this.load(law);
      if (!d) continue;
      const titleWords = new Set(words(law.title + ' ' + law.id));
      for (const s of d.sections) {
        const head = words(s.heading).join(' ');
        const body = words(s.lines.join(' ')).join(' ');
        let score = 0, matched = 0;
        for (const t of ts) {
          const inBody = body.split(` ${t}`).length - 1 + (body.startsWith(t) ? 1 : 0);
          const inHead = head.includes(t);
          if (inBody || inHead || titleWords.has(t)) matched++;
          score += Math.min(inBody, 6) + (inHead ? 5 : 0) + (titleWords.has(t) ? 2 : 0);
        }
        if (!matched) continue;
        score *= matched / ts.length;
        if (phrase.split(' ').length > 1 && (body.includes(phrase) || head.includes(phrase))) score += 8;
        hits.push({ score, law: law.id, title: law.title, jurisdiction: law.j, heading: s.heading, part: s.part, url: d.url, version: d.version, checkedAt: d.checkedAt, text: s.lines.join('\n') });
      }
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  // Find one article/section by number ("6", "Article 6", "art. 13", "1798.100").
  article(lawId, ref) {
    const law = CATALOG.find(l => l.id === String(lawId).toLowerCase());
    if (!law) return null;
    const d = this.load(law);
    if (!d) return null;
    const num = (String(ref).match(/\d+(?:\.\d+)*(?:\s*(?:bis|ter|quater))?/i) || [String(ref)])[0].toLowerCase().replace(/\s+/g, ' ');
    const re = new RegExp(`^(?:(?:article|artículo|articulo|art\\.?|section|regulation|§|paragraph)\\s*)?${num.replace(/[.]/g, '\\.')}(?![\\d])`, 'i');
    const s = d.sections.find(x => re.test(x.heading.replace(/^(?:[\w ]+, paragraph)\s*/i, '').trim()))
      || d.sections.find(x => new RegExp(`\\b${num.replace(/[.]/g, '\\.')}(?![\\d.])`).test(x.heading));
    return s ? { law: law.id, title: law.title, heading: s.heading, part: s.part, url: d.url, version: d.version, checkedAt: d.checkedAt, text: s.lines.join('\n') } : null;
  }

  // Tool output for agents.
  searchTool(input) {
    if (!this.status().installed) return 'The law pack is not downloaded yet. Use the official links in legal/library.md with WebFetch instead, and tell the founder they can download it from the Law library card on Today (or `npm run law-pack`).';
    const hits = this.search(String(input.query || ''), { jurisdiction: input.jurisdiction });
    if (!hits.length) return `No article matched. Try other words (the Spanish laws are in Spanish), a different jurisdiction, or read legal/laws/INDEX.md.`;
    return hits.map((h, i) => {
      const where = `${h.title} — ${h.heading}${h.part ? ` (${h.part})` : ''}\n${h.url} · ${h.version} · checked ${String(h.checkedAt).slice(0, 10)}`;
      const body = i < 2 ? h.text.slice(0, 2500) + (h.text.length > 2500 ? '\n[…truncated; use read_law for the full article]' : '') : h.text.slice(0, 280) + (h.text.length > 280 ? '…' : '');
      return `[${h.law}] ${where}\n${body}`;
    }).join('\n\n---\n\n');
  }

  readTool(input) {
    if (!this.status().installed) return 'The law pack is not downloaded yet. Use WebFetch on the official source in legal/library.md.';
    const a = this.article(input.law, input.article);
    if (!a) return `Not found. Law ids: ${CATALOG.filter(l => this.meta().laws?.[l.id]?.file).map(l => l.id).join(', ')}. Give the article or section number, e.g. "6".`;
    return `${a.title} — ${a.heading}${a.part ? ` (${a.part})` : ''}\n${a.url} · ${a.version} · checked ${String(a.checkedAt).slice(0, 10)}\n\n${a.text}`;
  }
}

module.exports = { LawPack, CATALOG, JURISDICTIONS, ATTRIBUTION, STALE_DAYS, eurlexToMd, boeToMd, clmlToMd, ecfrToMd, leginfoToMd, sections, terms };
