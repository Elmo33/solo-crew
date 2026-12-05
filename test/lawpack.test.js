'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Brain } = require('../app/brain');
const { LawPack, eurlexToMd, boeToMd, clmlToMd, ecfrToMd, leginfoToMd } = require('../app/lawpack');

// Samples follow the structure of each publisher's real output.
const EURLEX = `<html><head><title>x</title><script>var a=1</script></head><body>
<p class="oj-doc-ti">REGULATION (EU) 2016/679 OF THE EUROPEAN PARLIAMENT AND OF THE COUNCIL</p>
<p class="oj-ti-section-1">CHAPTER II</p><p class="oj-ti-section-2">Principles</p>
<p class="oj-ti-art">Article 6</p><p class="oj-sti-art">Lawfulness of processing</p>
<p class="oj-normal">1.   Processing shall be lawful only if and to the extent that at least one of the following applies:</p>
<table><tr><td><p class="oj-normal">(a)</p></td><td><p class="oj-normal">the data subject has given consent to the processing of his or her personal data for one or more specific purposes;</p></td></tr></table>
<p class="oj-ti-art">Article 7</p><p class="oj-sti-art">Conditions for consent</p>
<p class="oj-normal">1.   Where processing is based on consent, the controller shall be able to demonstrate that the data subject has consented &amp; agreed.</p>
${'<p class="oj-normal">Filler text about data protection and the free movement of personal data.</p>'.repeat(8)}
</body></html>`;

const BOE = `<?xml version="1.0" encoding="utf-8"?><response><status><code>200</code></status><data><texto>
<bloque id="ti" tipo="encabezado" titulo="TÍTULO I"><version id_norma="BOE-A-2018-16673" fecha_publicacion="20181206" fecha_vigencia="20181207">
<p class="titulo_num">TÍTULO I</p><p class="titulo_tit">Disposiciones generales</p></version></bloque>
<bloque id="a7" tipo="precepto" titulo="Artículo 7"><version id_norma="BOE-A-2018-16673" fecha_publicacion="20181206" fecha_vigencia="20181207">
<p class="articulo">Artículo 7. Consentimiento de los menores de edad.</p>
<p class="parrafo">1. El tratamiento de los datos personales de un menor de edad únicamente podrá fundarse en su consentimiento cuando sea mayor de dieciséis años.</p>
</version><version id_norma="BOE-A-2099-1" fecha_publicacion="20990101" fecha_vigencia="20990102">
<p class="articulo">Artículo 7. Consentimiento de los menores de edad.</p>
<p class="parrafo">1. El tratamiento de los datos personales de un menor de edad únicamente podrá fundarse en su consentimiento cuando sea mayor de catorce años.</p>
<p class="parrafo_2">2. Texto de relleno sobre protección de datos personales y garantía de los derechos digitales, repetido para el tamaño mínimo del documento de prueba.</p>
<p class="parrafo_2">3. Texto de relleno sobre protección de datos personales y garantía de los derechos digitales, repetido para el tamaño mínimo del documento de prueba.</p>
<p class="parrafo_2">4. Texto de relleno sobre protección de datos personales y garantía de los derechos digitales, repetido para el tamaño mínimo del documento de prueba.</p>
</version></bloque></texto></data></response>`;

const CLML = `<?xml version="1.0"?><Legislation xmlns="http://www.legislation.gov.uk/namespaces/legislation" xmlns:ukm="x" xmlns:dct="y">
<ukm:Metadata><dct:valid>2025-06-19</dct:valid><dc:title>Should not appear</dc:title></ukm:Metadata>
<Primary><Body>
<Part><Number>PART 1</Number><Title>Preliminary</Title>
<P1group><Title>Overview</Title><P1 id="section-1"><Pnumber>1</Pnumber><P1para>
<P2 id="section-1-1"><Pnumber>1</Pnumber><P2para><Text>This Act makes provision about the processing of personal data.</Text></P2para></P2>
<P2 id="section-1-2"><Pnumber>2</Pnumber><P2para><Text>Most processing of personal data is subject to the UK GDPR.</Text></P2para></P2>
</P1para></P1></P1group>
<P1group><Title>Terms relating to the processing of personal data</Title><P1 id="section-3"><Pnumber>3</Pnumber><P1para><Text>${'In this Act, “personal data” means any information relating to an identified or identifiable living individual. '.repeat(6)}</Text></P1para></P1></P1group>
</Part></Body></Primary>
<Commentaries><Commentary id="c1"><Para><Text>Editorial note F1 should not appear</Text></Para></Commentary></Commentaries>
</Legislation>`;

const ECFR = `<?xml version="1.0"?><DIV5 N="255" TYPE="PART"><HEAD>PART 255—GUIDES CONCERNING USE OF ENDORSEMENTS AND TESTIMONIALS IN ADVERTISING</HEAD>
<AUTH><HED>Authority:</HED><P>15 U.S.C. 41-58.</P></AUTH>
<DIV8 N="255.5" TYPE="SECTION"><HEAD>§ 255.5 Disclosure of material connections.</HEAD>
<P>(a) When there exists a material connection between the endorser and the seller of the advertised product that might materially affect the weight or credibility of the endorsement, the connection should be disclosed clearly and conspicuously.</P>
<P>(b) ${'Filler about advertising endorsements and testimonials. '.repeat(6)}</P>
<CITA>[88 FR 48106, July 26, 2023]</CITA></DIV8></DIV5>`;

const LEGINFO = `<html><body><div id="manylawsections"><h3>TITLE 1.81.5. California Consumer Privacy Act of 2018</h3>
<h6><a href="#">1798.100.</a></h6><p>(a) A business that controls the collection of a consumer's personal information shall, at or before the point of collection, inform consumers of the categories of personal information to be collected.</p>
<h6><a href="#">1798.105.</a></h6><p>(a) A consumer shall have the right to request that a business delete any personal information about the consumer. ${'Filler about consumer privacy rights. '.repeat(6)}</p>
</div></body></html>`;

test('EUR-Lex HTML becomes one heading per article with its title', () => {
  const md = eurlexToMd(EURLEX);
  assert.match(md, /^### Article 6 — Lawfulness of processing$/m);
  assert.match(md, /^### Article 7 — Conditions for consent$/m);
  assert.match(md, /^## CHAPTER II — Principles$/m);
  assert.match(md, /has consented & agreed/);
  assert.match(md, /the data subject has given consent/);
  assert.doesNotMatch(md, /var a=1/);
});

test('BOE XML keeps only the latest version of each article', () => {
  const md = boeToMd(BOE);
  assert.match(md, /^## TÍTULO I\. Disposiciones generales$/m);
  assert.match(md, /^### Artículo 7\. Consentimiento de los menores de edad\.$/m);
  assert.match(md, /mayor de catorce años/);
  assert.doesNotMatch(md, /dieciséis/);
});

test('CLML XML: sections with group titles, no metadata or editorial notes', () => {
  const md = clmlToMd(CLML, 'Section');
  assert.match(md, /^## PART 1\. Preliminary$/m);
  assert.match(md, /^### Section 1 — Overview$/m);
  assert.match(md, /^### Section 3 — Terms relating to the processing of personal data$/m);
  assert.match(md, /\(2\) Most processing of personal data is subject to the UK GDPR\./);
  assert.doesNotMatch(md, /Should not appear|Editorial note/);
});

test('eCFR XML: part and sections', () => {
  const md = ecfrToMd(ECFR);
  assert.match(md, /^## PART 255/m);
  assert.match(md, /^### § 255\.5 Disclosure of material connections\.$/m);
  assert.match(md, /clearly and conspicuously/);
  assert.doesNotMatch(md, /88 FR 48106/);
});

test('California leginfo: numbered sections', () => {
  const md = leginfoToMd(LEGINFO);
  assert.match(md, /^### Section 1798\.100$/m);
  assert.match(md, /right to request that a business delete/);
});

function fakeFetch(map, calls = []) {
  return async (url) => {
    calls.push(url);
    for (const [k, v] of Object.entries(map)) if (url.includes(k)) return { ok: true, status: 200, text: async () => (typeof v === 'function' ? v() : v) };
    return { ok: false, status: 404, text: async () => '' };
  };
}

function setup(map, calls) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lawpack-'));
  const brain = new Brain(dir, path.join(__dirname, '..', 'templates', 'company'));
  brain.seed();
  let t = new Date('2026-12-05T10:00:00Z');
  const pack = new LawPack({ brain, fetchImpl: fakeFetch(map, calls), delayMs: 0, now: () => t });
  return { brain, pack, setNow: d => { t = d; } };
}

test('download, search, read one article, refresh only what changed', async () => {
  let boeText = BOE;
  const calls = [];
  const { brain, pack, setNow } = setup({
    'CELEX:32016R0679': '<a href="?uri=CELEX:02016R0679-20160504">consolidated</a>',
    'TXT/HTML/?uri=CELEX:02016R0679-20160504': EURLEX,
    '/metadatos': '<metadatos><fecha_actualizacion>20240315</fecha_actualizacion><estado_consolidacion>Finalizado</estado_consolidacion></metadatos>',
    'BOE-A-2018-16673/texto': () => boeText,
    'legislation.gov.uk/ukpga/2018/12/data.xml': CLML,
    'titles.json': JSON.stringify({ titles: [{ number: 16, up_to_date_as_of: '2026-12-01' }] }),
    'title-16.xml?part=255': ECFR,
  }, calls);
  const res = await pack.update({ laws: 'gdpr,lopdgdd,dpa-2018,ftc-endorsements' });
  assert.deepStrictEqual(res.failed, []);
  assert.ok(calls.some(u => u.includes('2016/12/01') === false && u.includes('full/2026-12-01/title-16.xml?part=255')));

  const gdpr = brain.read('legal/laws/eu/gdpr.md');
  assert.match(gdpr, /consolidated version of 2016-05-04/);
  assert.match(gdpr, /Commission Decision 2011\/833\/EU/);
  assert.match(gdpr, /Downloaded 2026-12-05/);
  assert.match(brain.read('legal/laws/es/lopdgdd.md'), /consolidated text updated 2024-03-15/);
  assert.match(brain.read('legal/laws/uk/dpa-2018.md'), /Open Government Licence/);
  assert.match(brain.read('legal/laws/INDEX.md'), /\]\(eu\/gdpr\.md\)/);

  const st = pack.status();
  assert.strictEqual(st.count, 4);
  assert.strictEqual(st.stale, false);

  const hits = pack.search('consent conditions');
  assert.strictEqual(hits[0].law, 'gdpr');
  assert.match(hits[0].heading, /Article 7/);
  assert.strictEqual(pack.search('consentimiento menores')[0].law, 'lopdgdd');
  assert.strictEqual(pack.search('material connection endorser', { jurisdiction: 'us' })[0].law, 'ftc-endorsements');
  assert.strictEqual(pack.search('consent', { jurisdiction: 'uk' }).every(h => h.jurisdiction === 'uk'), true);

  assert.match(pack.readTool({ law: 'gdpr', article: 'Article 6' }), /Lawfulness of processing[\s\S]*lawful only if/);
  assert.match(pack.readTool({ law: 'lopdgdd', article: 'art. 7' }), /catorce/);
  assert.match(pack.readTool({ law: 'dpa-2018', article: '3' }), /identifiable living individual/);
  assert.match(pack.readTool({ law: 'ftc-endorsements', article: '255.5' }), /conspicuously/);
  assert.match(pack.readTool({ law: 'gdpr', article: '99' }), /Not found/);

  // 40 days later: unchanged laws are only re-checked; a changed law is rewritten.
  setNow(new Date('2027-01-14T10:00:00Z'));
  assert.strictEqual(pack.status().stale, true);
  boeText = BOE.replace('catorce', 'quince');
  const r2 = await pack.update({ laws: 'gdpr,lopdgdd' });
  assert.deepStrictEqual(r2.changed, ['lopdgdd']);
  assert.match(pack.readTool({ law: 'lopdgdd', article: '7' }), /quince/);
  assert.match(brain.read('legal/laws/eu/gdpr.md'), /Downloaded 2026-12-05/);
});

test('a blocked or failing source is recorded and the rest continue', async () => {
  const { brain, pack } = setup({
    'CELEX:32016R0679': '<html><body>Please enable JavaScript</body></html>',
    'BOE-A-2018-16673/texto': BOE,
  });
  const r = await pack.update({ laws: 'gdpr,lopdgdd,dpa-2018' });
  assert.deepStrictEqual(r.failed.map(f => f.id).sort(), ['dpa-2018', 'gdpr']);
  assert.match(r.failed.find(f => f.id === 'gdpr').error, /no recognisable law text/);
  assert.ok(brain.read('legal/laws/es/lopdgdd.md'));
  assert.strictEqual(brain.read('legal/laws/eu/gdpr.md'), '');
  assert.strictEqual(pack.status().count, 1);
});

test('tools explain what to do before the pack is downloaded', () => {
  const { pack } = setup({});
  assert.match(pack.searchTool({ query: 'consent' }), /not downloaded yet/);
  assert.strictEqual(pack.select({}).some(l => l.optional), false);
  assert.ok(pack.select({ all: true }).some(l => l.id === 'codigo-civil'));
  assert.deepStrictEqual([...new Set(pack.select({ only: 'es' }).map(l => l.j))], ['es']);
});
