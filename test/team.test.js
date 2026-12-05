const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Brain } = require('../app/brain');
const { Config } = require('../app/config');
const { Team } = require('../app/team');
const { brainContext } = require('../app/agents');

const ROOT = path.resolve(__dirname, '..');
function fresh() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-team-')));
  const brain = new Brain(path.join(dir, 'brain'), path.join(ROOT, 'templates', 'company'));
  brain.seed();
  return { brain, team: new Team({ agentsDir: path.join(ROOT, 'agents'), brain, config: new Config(path.join(dir, 'cfg')) }) };
}

test('not configured = everyone on; choose a team; chief always on; data kept', () => {
  const { brain, team } = fresh();
  const roles = {};
  team.apply(roles);
  assert.strictEqual(Object.keys(roles).length, 13);
  assert.strictEqual(team.configured(), false);
  brain.write('roles/legal.md', '# Legal notes\n- keep me\n');
  team.setEnabled(['engineer', 'marketing']);
  team.apply(roles);
  assert.deepStrictEqual(Object.keys(roles).sort(), ['chief-of-staff', 'engineer', 'marketing']);
  assert.match(brain.read('roles/legal.md'), /keep me/); // switched off, not deleted
  // other roles' context only lists the team
  assert.doesNotMatch(brainContext(brain, 'engineer', roles), /### legal/);
  assert.strictEqual(team.presets().find(p => p.key === 'everyone').roles.length, 13);
});

test('custom specialists: create, use, edit, delete (archived)', () => {
  const { brain, team } = fresh();
  team.setEnabled(['engineer']);
  const id = team.saveCustom({ title: 'Community manager', icon: '🎧', group: 'Growth', tagline: 'Discord and Reddit', prompt: 'You run our community on Discord and Reddit and collect feedback for the product manager.' });
  assert.strictEqual(id, 'community-manager');
  const roles = team.apply({});
  assert.ok(roles[id], 'new specialist is switched on');
  assert.strictEqual(roles[id].title, 'Community manager');
  assert.strictEqual(roles[id].icon, '🎧');
  assert.strictEqual(roles[id].group, 'Growth');
  assert.match(roles[id].prompt, /^You are the \*\*Community manager\*\*\. You run our community/);
  assert.ok(brain.read(`roles/${id}.md`) && brain.read(`inbox/${id}.md`), 'notes and inbox created');
  assert.throws(() => team.saveCustom({ title: 'Engineer', prompt: 'x'.repeat(40) }, 'engineer'), /Only custom/);
  assert.strictEqual(team.saveCustom({ title: 'Engineer', prompt: 'A second engineer focused on mobile apps only.' }), 'engineer-2'); // no clash with built-ins
  team.saveCustom({ title: 'Community lead', icon: '🎧', group: 'Growth', tagline: 'x', prompt: 'You lead the community and moderate the Discord server.' }, id);
  assert.strictEqual(team.apply({})[id].title, 'Community lead');
  team.removeCustom(id);
  assert.ok(!team.apply({})[id]);
  assert.ok(fs.readdirSync(path.join(brain.root, 'specialists', 'archive')).some(f => f.startsWith(id)));
  assert.throws(() => team.saveCustom({ title: 'x', prompt: 'short' }), /at least 30/);
});
