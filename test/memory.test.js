const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Brain } = require('../app/brain');
const { Memory } = require('../app/memory');
const { Capture } = require('../app/capture');
const { handleBrainTool, brainContext, loadRoles } = require('../app/agents');
const attachments = require('../app/attachments');

const ROOT = path.resolve(__dirname, '..');
const roles = loadRoles(path.join(ROOT, 'agents'));
function fresh() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-mem-')));
  const brain = new Brain(dir, path.join(ROOT, 'templates', 'company'));
  brain.seed();
  const memory = new Memory(brain);
  memory.init();
  return { brain, memory };
}
const tool = (ctx, role, name, input) => handleBrainTool(name, input, { ...ctx, roles, roleId: role, record: () => {} });

test('init creates the new files and never touches existing ones', () => {
  const { brain, memory } = fresh();
  for (const f of ['private.md', 'facts.md', 'changelog.md']) assert.ok(brain.read(f));
  brain.write('private.md', 'mine');
  assert.deepStrictEqual(memory.init(), []);
  assert.strictEqual(brain.read('private.md'), 'mine');
  assert.match(brain.read('roles/legal.md'), /Legal notes/); // role files untouched
});

test('private list: amounts and retention terms blocked, employment constraints allowed', () => {
  const { memory } = fresh();
  assert.match(memory.check('Saba earns a gross pay of 80k'), /Salary/);
  assert.match(memory.check('His salary is 75000 EUR'), /Salary/);
  assert.match(memory.check('The EDB retention letter pays 20k if he stays'), /retention letter/);
  assert.match(memory.check('Key: sk-ant-api03-abcdefghijklmnopqrstuv'), /API key/);
  assert.match(memory.check('IBAN ES91 2100 0418 4502 0005 1332'), /bank account/);
  assert.match(memory.check('His DNI is 12345678Z'), /ID number/);
  assert.strictEqual(memory.check('Saba is employed through Deel (previously EDB, then Altinity during the migration)'), null);
  assert.strictEqual(memory.check('Saba has employment constraints on side projects'), null);
  assert.strictEqual(memory.check('Audio Twin keeps 60-day data retention for old cards'), null); // "retention" alone is fine
  const { similar } = require('../app/memory');
  assert.ok(similar('Hosting costs 300 USD per month', 'Hosting costs 300 USD per month.'));
  assert.ok(!similar('Hosting costs 300 USD per month', 'Hosting costs 500 USD per month'));
});

test('add_fact: dedup, privacy refusal, changelog and undo', () => {
  const { brain, memory } = fresh();
  const ctx = { brain, memory };
  assert.match(tool(ctx, 'legal', 'add_fact', { kind: 'fact', text: 'Saba is employed through Deel since November 2026' }), /Saved/);
  assert.match(tool(ctx, 'marketing', 'add_fact', { kind: 'fact', text: 'Saba is employed through Deel since November 2026.' }), /Already/);
  assert.match(tool(ctx, 'legal', 'add_fact', { kind: 'fact', text: 'Retention letter terms: 30k after 12 months' }), /Not saved: private topic/);
  assert.match(brain.read('facts.md'), /- \d{4}-\d\d-\d\d \[legal\] \(fact\) Saba is employed through Deel/);
  assert.doesNotMatch(brain.read('facts.md'), /30k/);
  assert.match(brain.read('changelog.md'), /\[legal\] facts.md: added 1 item/);
  const before = brain.read('facts.md');
  tool(ctx, 'finance', 'add_fact', { kind: 'decision', text: 'Audio Twin stays free until 1k paying-interest signups' });
  const change = memory.changes(1)[0];
  memory.undo(change.id);
  assert.strictEqual(brain.read('facts.md'), before);
  assert.ok(memory.changes(5).find(c => c.id === change.id).undone);
  assert.throws(() => memory.undo(change.id), /already undone/);
});

test('add_note appends under a section; save_my_notes checks only new lines', () => {
  const { brain, memory } = fresh();
  const ctx = { brain, memory };
  tool(ctx, 'legal', 'add_note', { text: 'Contract reviews go through Deel HR first', section: 'Process' });
  tool(ctx, 'legal', 'add_note', { text: 'Ask for a DPA with every processor', section: 'Process' });
  const notes = brain.read('roles/legal.md');
  assert.match(notes, /## Process\n- \d{4}-\d\d-\d\d Contract reviews go through Deel HR first\n- \d{4}-\d\d-\d\d Ask for a DPA/);
  assert.match(notes, /# Legal notes/); // original content kept
  assert.match(tool(ctx, 'legal', 'save_my_notes', { content: notes + '\n- His payslip shows 5k\n' }), /Not saved/);
  assert.match(tool(ctx, 'legal', 'save_my_notes', { content: notes + '\n- Prefers short contracts\n' }), /saved/);
});

test('every role sees facts, decisions, private list and other roles\' notes', () => {
  const { brain, memory } = fresh();
  const ctx = { brain, memory };
  tool(ctx, 'legal', 'add_fact', { kind: 'fact', text: 'Saba is employed through Deel; side projects need care' });
  tool(ctx, 'legal', 'add_note', { text: 'Non-compete review pending' });
  tool(ctx, 'legal', 'log_decision', { decision: 'No paid sponsorships while employed via Deel' });
  const cos = brainContext(brain, 'chief-of-staff', roles);
  assert.match(cos, /employed through Deel/);
  assert.match(cos, /No paid sponsorships/);
  assert.match(cos, /### legal\n[\s\S]*Non-compete review pending/);
  assert.match(cos, /Never share[\s\S]*Salary figures/);
});

test('search_brain finds things across roles, never raw chats', () => {
  const { brain, memory } = fresh();
  const ctx = { brain, memory };
  tool(ctx, 'legal', 'add_fact', { kind: 'fact', text: 'Saba is employed through Deel' });
  tool(ctx, 'finance', 'add_note', { text: 'Hosting costs about 300 USD per month on Vercel Pro' });
  memory.addSummary('legal', 'Discussed the EDB merger and the move to Deel');
  brain.saveConversation('legal', { messages: [{ role: 'user', text: 'my salary is 90k and the code word is PINEAPPLE' }] });
  const r = tool(ctx, 'marketing', 'search_brain', { query: 'Deel employment' });
  assert.match(r, /facts\.md/);
  assert.match(r, /summaries\/legal\.md/);
  assert.match(tool(ctx, 'marketing', 'search_brain', { query: 'hosting vercel' }), /roles\/finance\.md/);
  assert.match(tool(ctx, 'marketing', 'search_brain', { query: 'PINEAPPLE' }), /No matches/);
});

test('read policy: own chats yes, other roles\' chats and private uploads no', () => {
  const { brain, memory } = fresh();
  const ctx = { brain, memory };
  brain.saveConversation('legal', { messages: [{ role: 'user', text: 'secret stuff' }] });
  assert.match(tool(ctx, 'marketing', 'read_brain_file', { path: 'conversations/legal.json' }), /Not readable/);
  assert.match(tool(ctx, 'legal', 'read_brain_file', { path: 'conversations/legal.json' }), /secret stuff/);
  assert.match(tool(ctx, 'legal', 'read_brain_file', { path: '.history/log.jsonl' }), /Not readable/);
  const shared = attachments.saveUpload(brain, 'legal', 'policy.txt', Buffer.from('policy'));
  const priv = attachments.saveUpload(brain, 'legal', 'letter.txt', Buffer.from('confidential'));
  const legacy = attachments.saveUpload(brain, 'legal', 'old.txt', Buffer.from('old'));
  attachments.noteUploads(brain, 'legal', [shared], 'our privacy policy draft', { memory });
  attachments.noteUploads(brain, 'legal', [priv], 'the letter', { privatePaths: [priv.path], memory });
  const pol = p => attachments.brainReadPolicy(brain, 'marketing', brain.resolve(p));
  assert.strictEqual(pol(shared.path), null);
  assert.match(pol(priv.path), /private/);
  assert.match(pol(legacy.path), /private/); // not reviewed yet
  assert.strictEqual(attachments.brainReadPolicy(brain, 'legal', brain.resolve(priv.path)), null); // own role can
  // file named after a private topic is kept private automatically
  const ret = attachments.saveUpload(brain, 'legal', 'EDB retention letter.pdf', Buffer.from('%PDF'));
  const [noted] = attachments.noteUploads(brain, 'legal', [ret], 'here it is', { memory });
  assert.strictEqual(noted.shared, false);
  attachments.rebuildSharedIndex(brain, Object.keys(roles));
  const index = brain.read('files/INDEX.md');
  assert.match(index, /policy\.txt: "our privacy policy draft"/);
  assert.doesNotMatch(index, /letter|old\.txt/);
});

test('facts.md is archived and summarised when long, nothing lost', async () => {
  const { brain, memory } = fresh();
  const items = Array.from({ length: 320 }, (_, i) => ({ kind: 'fact', text: `Distinct durable fact number ${i} about topic ${i * 7919}` }));
  memory.addFacts(items, { role: 'qa' });
  const r = await memory.compactFacts(async old => `- Summary of ${old.length} old QA facts`);
  assert.strictEqual(r.archived, 150);
  assert.strictEqual(memory.factEntries().length, 170);
  assert.strictEqual(memory.archivedEntries().length, 150);
  assert.match(brain.read('facts.md'), /## Earlier \(summary\)\n### .* \(full list in facts-archive\/.*\.md\)\n- Summary of 150 old QA facts/);
  // archived facts still count for dedup and search
  assert.strictEqual(memory.addFacts([{ kind: 'fact', text: 'Distinct durable fact number 3 about topic 23757' }], { role: 'qa' }).skipped.duplicate, 1);
  assert.ok(memory.search('topic 23757').some(h => h.source.startsWith('facts-archive/')));
});

test('auto-capture stores facts + summary and still filters private items', async () => {
  const { brain, memory } = fresh();
  let seenPrompt = '';
  const model = async (sys, prompt) => {
    seenPrompt = prompt;
    return '```json\n' + JSON.stringify({
      summary: 'Saba explained his employment situation',
      items: [
        { kind: 'fact', text: 'Saba is employed through Deel after the EDB merger on 2 November' },
        { kind: 'fact', text: 'His salary is 70k gross' },
        { kind: 'question', text: 'Does the Deel contract allow paid side projects?' },
      ],
    }) + '\n```';
  };
  const cap = new Capture({ memory, model });
  const r = await cap.enqueue('legal', { userText: 'EDB merged Nov 2, now under Deel', reply: 'Noted.', events: [] });
  assert.strictEqual(r.added.length, 2);
  assert.strictEqual(r.skipped.private.length, 1);
  assert.match(seenPrompt, /Never share[\s\S]*Salary/);
  assert.match(brain.read('facts.md'), /\[legal\] \(open question\) Does the Deel contract allow paid side projects/);
  assert.doesNotMatch(brain.read('facts.md'), /70k/);
  assert.match(brain.read('summaries/legal.md'), /employment situation/);
  // broken model output never throws
  const bad = new Capture({ memory, model: async () => 'not json', log: () => {} });
  assert.strictEqual(await bad.enqueue('legal', { userText: 'x', reply: 'y' }), null);
  assert.strictEqual(bad.stats.errors, 1);
});
