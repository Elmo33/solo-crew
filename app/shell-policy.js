// Which shell commands may run without asking the founder.
//
//   safe      read-only commands on the project's own folders: run, no card
//   grantable everything ordinary (git commit, npm test, node scripts/x.js…):
//             asks once, with an "always" button for that exact command name
//   danger    deletes, pushes, installs, network, inline code, system changes:
//             asks every time, never "always"
//   unclear   anything the parser can't read with certainty ($(…), redirects
//             into files, paths outside the folders…): asks, never "always"
//
// The parser is deliberately strict: when in doubt it returns "unclear", which
// only means the founder gets asked, as before.
const os = require('os');
const path = require('path');
const fs = require('fs');

// ---- tokenizer: segments split on && || ; | (no subshells, no redirects into files)
function parse(cmd) {
  if (/[\r\n]/.test(cmd)) return null;
  const segs = [[]];
  let tok = null;
  const push = () => { if (tok !== null) { segs[segs.length - 1].push(tok); tok = null; } };
  const split = () => { push(); segs.push([]); };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === "'") {
      const j = cmd.indexOf("'", i + 1);
      if (j < 0) return null;
      tok = (tok ?? '') + cmd.slice(i + 1, j); i = j; continue;
    }
    if (c === '"') {
      const j = cmd.indexOf('"', i + 1);
      if (j < 0) return null;
      const s = cmd.slice(i + 1, j);
      if (/[$`%]|\\$/.test(s)) return null; // expansion, or an escaped quote
      tok = (tok ?? '') + s; i = j; continue;
    }
    if (c === ' ' || c === '\t') { push(); continue; }
    if (c === ';') { split(); continue; }
    if (c === '|') { if (cmd[i + 1] === '|') i++; split(); continue; }
    if (c === '&') { if (cmd[i + 1] !== '&') return null; i++; split(); continue; }
    if (c === '>') {
      if (tok === '1' || tok === '2') tok = null; // fd number
      push();
      if (cmd[i + 1] === '>') i++;
      if (cmd[i + 1] === '&') { const m = cmd.slice(i + 2).match(/^\d+/); if (!m) return null; i += 1 + m[0].length; continue; }
      let j = i + 1;
      while (cmd[j] === ' ') j++;
      const m = cmd.slice(j).match(/^[^\s;&|]+/);
      if (!m || !['/dev/null', 'nul', '$null'].includes(m[0].toLowerCase())) return null; // writes a file
      i = j + m[0].length - 1; continue;
    }
    if ('<$`(){}\\%#'.includes(c)) return null;
    tok = (tok ?? '') + c;
  }
  push();
  return segs.filter(s => s.length);
}

// ---- paths
const fold = p => (process.platform === 'win32' ? p.toLowerCase() : p); // Windows paths ignore case
const inside = (p, root) => {
  if (!root) return false;
  p = fold(p); root = fold(root);
  return p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
};
function realish(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...rest.reverse()); } catch { /* not there */ }
    const parent = path.dirname(cur);
    if (parent === cur) return path.resolve(p);
    rest.push(path.basename(cur));
    cur = parent;
  }
}
// Scratch folders every program uses (logs, test output). Writing and deleting
// there never asks. Git Bash's /tmp is %TEMP% on Windows.
function tempRoots() {
  const list = [os.tmpdir(), process.env.TEMP, process.env.TMP, process.env.TMPDIR];
  if (process.platform !== 'win32') list.push('/tmp', '/var/tmp');
  return [...new Set(list.filter(Boolean).map(p => path.resolve(p)))];
}
function toAbs(v, cwd, platform = process.platform) {
  if (v === '~' || /^~[\\/]/.test(v)) v = os.homedir() + v.slice(1);
  else if (platform === 'win32' && /^\/tmp(\/|$)/i.test(v)) v = os.tmpdir() + v.slice(4); // Git Bash /tmp → %TEMP%
  else if (platform === 'win32' && /^\/[a-z](\/|$)/i.test(v)) v = `${v[1].toUpperCase()}:/${v.slice(3)}`; // Git Bash /c/Users → C:/Users
  return path.resolve(cwd, v);
}
// 'ok' | 'outside' (an existing path outside the roots, a .., a UNC or D:foo path)
function checkPaths(args, cwd, roots, { writes = false } = {}) {
  for (const a of args) {
    for (const v of a.includes('=') ? [a, a.slice(a.indexOf('=') + 1)] : [a]) {
      if (/(^|[\\/])\.\.([\\/]|$)/.test(v) || v === '..') return 'outside';
      if (/^(\\\\|\/\/)/.test(v) || /^[a-z]:(?![\\/])/i.test(v)) return 'outside';
      if (v === '/dev/null' || !/^(~|\/|[a-z]:[\\/])/i.test(v)) continue;
      const abs = toAbs(v, cwd);
      // reading a path that doesn't exist does nothing; writing needs its parent
      if (!fs.existsSync(abs) && !(writes && fs.existsSync(path.dirname(abs)))) continue;
      const real = realish(abs);
      if (!roots.some(r => inside(real, r))) return 'outside';
    }
  }
  return 'ok';
}

// ---- programs
const prog = t => path.basename(t).toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
const positional = args => args.filter(a => !a.startsWith('-'));
const hasFlag = (args, flags) => args.some(a => flags.some(f => a === f || a.startsWith(f + '=') || (f.length === 2 && f[1] !== '-' && a.startsWith(f) && !a.startsWith('--'))));

// Read-only commands. A validator returns true when the arguments keep it read-only.
const any = () => true;
const SAFE = {
  ls: any, dir: any, pwd: any, cat: any, head: any, tail: any, wc: any, echo: any, which: any, where: any,
  file: any, stat: any, du: any, tree: any, basename: any, dirname: any, realpath: any, true: any, date: any, diff: any,
  grep: any, cut: any, tr: any, nl: any,
  rg: a => !hasFlag(a, ['--pre', '--pre-glob', '-z', '--search-zip']),
  find: a => !a.some(x => /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/.test(x)),
  sort: a => !hasFlag(a, ['-o', '--output', '--compress-program']),
  uniq: a => positional(a).length <= 1, // a second name is an output file
  sed: a => a[0] === '-n' && /^\d+(,\d+)?p$/.test(a[1] || ''), // sed -n 10,20p file
  node: a => (a.length === 2 && a[0] === '--check') || (a.length === 1 && ['--version', '-v'].includes(a[0])),
  git: a => {
    const [sub, ...r] = a;
    if (hasFlag(r, ['--output', '--ext-diff', '--textconv'])) return false;
    if (['status', 'diff', 'log', 'show', 'rev-parse', 'ls-files', 'blame', 'shortlog', 'describe'].includes(sub)) return true;
    if (sub === 'branch') return r.every(x => ['-a', '-r', '-v', '-vv', '--list', '--show-current', '--all', '--merged', '--no-merged'].includes(x));
    if (sub === 'remote') return r.every(x => x === '-v');
    if (sub === 'tag') return r.every(x => ['-l', '--list'].includes(x));
    if (sub === 'stash') return r[0] === 'list';
    return false;
  },
};

// Never "always": these can destroy work, leave the machine, or run arbitrary code.
const DANGER_PROGRAMS = new Set([
  'rm', 'rmdir', 'del', 'erase', 'rd', 'mv', 'move', 'cp', 'copy', 'xcopy', 'robocopy', 'dd', 'shred', 'truncate',
  'sudo', 'su', 'runas', 'doas', 'chmod', 'chown', 'icacls', 'takeown', 'attrib',
  'curl', 'wget', 'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm', 'ssh', 'scp', 'sftp', 'rsync', 'ftp', 'nc', 'ncat', 'telnet',
  'docker', 'podman', 'kubectl', 'reg', 'setx', 'schtasks', 'crontab', 'taskkill', 'kill', 'pkill', 'killall', 'shutdown', 'format', 'diskpart',
  'powershell', 'pwsh', 'cmd', 'bash', 'sh', 'zsh', 'wsl', 'eval', 'exec', 'source', 'xargs', 'env', 'start', 'open', 'explorer',
  'remove-item', 'set-content', 'add-content', 'out-file', 'start-process', 'new-item', 'copy-item', 'move-item',
  'vercel', 'netlify', 'fly', 'flyctl', 'heroku', 'firebase', 'wrangler', 'aws', 'gcloud', 'az', 'terraform',
]);
const IN_PLACE_EDITORS = new Set(['sed', 'awk', 'gawk', 'tee', 'perl', 'patch', 'ed', 'ex', 'vi', 'vim', 'nano', 'touch']);
const INTERPRETERS = new Set(['node', 'python', 'python3', 'py', 'deno', 'bun', 'ruby', 'perl', 'php']);
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'pip', 'pip3', 'pipx', 'cargo', 'gem', 'composer', 'go', 'dotnet']);
const PM_DANGER = new Set(['install', 'i', 'ci', 'add', 'update', 'up', 'upgrade', 'exec', 'x', 'dlx', 'link', 'publish', 'unpublish', 'uninstall', 'remove', 'rm', 'un', 'login', 'logout', 'adduser', 'token', 'config', 'set', 'get', 'owner', 'access', 'deprecate', 'dist-tag', 'cache', 'prune', 'audit']);
const GIT_DANGER = new Set(['push', 'reset', 'clean', 'checkout', 'restore', 'rebase', 'config', 'submodule', 'filter-branch', 'filter-repo', 'update-ref', 'gc', 'prune', 'reflog', 'worktree', 'am', 'apply', 'clone', 'fetch', 'pull', 'remote', 'tag', 'branch', 'stash', 'credential', 'daemon', 'replace']);
const GH_READ = new Set(['view', 'list', 'status', 'diff', 'checks']);
// Programs that do nothing on their own: a grant must name the sub-command.
const NEEDS_SUB = new Set([...INTERPRETERS, ...PACKAGE_MANAGERS, 'git', 'npx', 'gh', 'make']);

// -> { kind: 'safe' | 'grant' | 'danger' | 'unclear', key?, why? }
function classifySegment(seg) {
  const [first, ...args] = seg;
  if (!/^[\w.\-/:]+$/.test(first)) return { kind: 'unclear' }; // VAR=x cmd, odd names
  const p = prog(first);
  if (SAFE[p] && SAFE[p](args)) return { kind: 'safe' };
  // A read-only tool used with a writing/executing flag (find -delete, sort -o…): ask, no "always find".
  if (SAFE[p] && p !== 'git' && p !== 'node') return { kind: 'unclear' };
  if (DANGER_PROGRAMS.has(p)) return { kind: 'danger', why: `${p} can delete files, reach the network or change your system` };
  // Edit files in place, around the per-file rules: asked each time, specialists should use Edit instead.
  if (IN_PLACE_EDITORS.has(p)) return { kind: 'unclear' };
  if (INTERPRETERS.has(p) && hasFlag(args, ['-e', '-p', '-c', '--eval', '--print', '-r'])) return { kind: 'danger', why: 'runs inline code' };
  const sub = args.find(a => !a.startsWith('-'));
  if (p === 'git') {
    if (args[0]?.startsWith('-')) return { kind: 'danger', why: 'git with global options' };
    if (hasFlag(args, ['--output', '--ext-diff', '--textconv', '--exec', '--upload-pack', '--receive-pack'])) return { kind: 'unclear' };
    if (GIT_DANGER.has(sub) || hasFlag(args, ['--force', '-f', '--force-with-lease', '--hard', '-D'])) return { kind: 'danger', why: `git ${sub} can lose work or change the remote` };
  }
  if (PACKAGE_MANAGERS.has(p) && PM_DANGER.has(sub)) return { kind: 'danger', why: `${p} ${sub} installs or publishes packages, or changes their settings` };
  if (p === 'npx' && !hasFlag(args, ['--no-install', '--no'])) return { kind: 'danger', why: 'npx can download and run packages' };
  if (p === 'gh') {
    const verb = positional(args)[1];
    if (!GH_READ.has(verb)) return { kind: 'danger', why: `gh ${sub || ''} can change GitHub` };
  }
  if (!sub && NEEDS_SUB.has(p)) return { kind: 'unclear' };
  let key = p;
  if (NEEDS_SUB.has(p)) {
    const pos = positional(args);
    key = `${p} ${pos[0]}`;
    if (pos[0] === 'run' && pos[1]) key += ` ${pos[1]}`;
    if (p === 'npx' || p === 'gh') key = `${p} ${pos.slice(0, 2).join(' ')}`;
    if (INTERPRETERS.has(p)) key = `${p} ${pos[0].replace(/\\/g, '/')}`;
  }
  return { kind: 'grant', key };
}

// Whole command. roots: folders the role may read; writeRoots: folders it may
// edit (anything but a read-only command must stay inside those).
// granted: command keys already allowed "always".
function classifyCommand(cmd, { cwd, roots, writeRoots = roots }, granted = []) {
  const segs = parse(cmd);
  if (!segs || !segs.length) return { kind: 'unclear' };
  roots = roots.map(realish);
  writeRoots = writeRoots.map(realish);
  let here = realish(cwd);
  let blocked = null; // first reason no "always" can be offered
  const need = [];
  for (const seg of segs) {
    if (prog(seg[0]) === 'cd') {
      const to = seg.length === 2 ? realish(toAbs(seg[1], here)) : null;
      if (!to || !roots.some(r => inside(to, r))) { blocked ||= { kind: 'outside' }; continue; }
      here = to;
      continue;
    }
    const c = classifySegment(seg);
    if (c.kind === 'danger') return c; // danger wins, whatever comes before it
    if (c.kind === 'unclear') { blocked ||= c; continue; }
    const writes = c.kind !== 'safe';
    const ok = writes
      ? writeRoots.some(r => inside(here, r)) && checkPaths(seg.slice(1), here, writeRoots, { writes }) === 'ok'
      : checkPaths(seg.slice(1), here, roots) === 'ok';
    if (!ok) { blocked ||= { kind: 'outside' }; continue; }
    if (c.kind === 'grant' && !granted.includes(c.key) && !need.includes(c.key)) need.push(c.key);
  }
  if (blocked) return blocked;
  return need.length ? { kind: 'grant', keys: need } : { kind: 'safe' };
}

// ---- hands-off mode (Saba, 2026-12-06): specialists build without asking.
// Inside the project everything runs. A command asks only when it could damage
// the computer outside the project:
//   - deletes / moves / overwrites something outside the folders the role may edit
//   - wipes a whole project folder (rm -rf . , *, or the folder itself)
//   - system-level changes (registry, services, scheduled tasks, disks, shutdown, admin rights)
// Secrets, solo-crew's own data and its approval API are checked in gate.js.
// This is a guardrail against mistakes, not a sandbox: a script can still do anything.
const AT = String.raw`(?:^|[;&|(\x60{]\s*|\$\(\s*)`; // program position
const SYSTEM = new RegExp(`${AT}(?:sudo|runas|doas|reg|regedit|setx|schtasks|sc|bcdedit|diskpart|format|mkfs|fdisk|shutdown|restart-computer|stop-computer|takeown|icacls|cipher|vssadmin|wmic|netsh|net|crontab|systemctl|launchctl|set-executionpolicy|set-itemproperty|new-service|remove-service)(?:\\.exe)?(?=[\\s;&|)]|$)`, 'i');
const DESTRUCTIVE = /(^|[\s;&|(`])(rm|rmdir|rd|del|erase|remove-item|ri|mv|move|move-item|cp|copy|xcopy|robocopy|copy-item|set-content|add-content|out-file|new-item|tee|dd|shred|truncate|chmod|chown|attrib|ln|mklink|rename-item|ren)(\.exe)?(?=[\s;&|)]|$)/i;
const DELETES = /(^|[\s;&|(`])(rm|rmdir|rd|del|erase|remove-item|ri)(?=[\s;&|)]|$)/i;
const ENV_PATH = /\$HOME\b|\$\{HOME\}|%[a-z_]+%|\$env:[a-z_]+/i;

function looseTokens(cmd) {
  return cmd.split(/[\s;&|()<>`'",]+/).filter(Boolean)
    .flatMap(t => (t.includes('=') && !/^[a-z]:/i.test(t) ? [t.slice(t.indexOf('=') + 1)] : [t]));
}
const isPathToken = t => /^(~|\/|[a-z]:[\\/]?|\\\\)/i.test(t) || /(^|[\\/])\.\.([\\/]|$)/.test(t);

// -> { kind: 'safe' } | { kind: 'ask', why }
function handsOff(cmd, { cwd, writeRoots }) {
  if (SYSTEM.test(cmd)) return { kind: 'ask', why: 'it changes your computer\'s system settings' };
  if (!DESTRUCTIVE.test(cmd) && !/>/.test(cmd)) return { kind: 'safe' };
  const roots = writeRoots.map(realish);
  const here = realish(cwd);
  // targets: path-like arguments, plus anything written with > or >>
  const targets = looseTokens(cmd).filter(t => isPathToken(t) && !/^\/dev\/(null|stdout|stderr)$/i.test(t));
  for (const m of cmd.matchAll(/>>?\s*("[^"]+"|'[^']+'|[^\s;&|]+)/g)) {
    const t = m[1].replace(/^["']|["']$/g, '');
    if (!/^(&\d|\/dev\/null|nul|\$null)$/i.test(t)) targets.push(t);
  }
  const outside = (DESTRUCTIVE.test(cmd) && ENV_PATH.test(cmd)) || !roots.some(r => inside(here, r)) && DESTRUCTIVE.test(cmd)
    || targets.some(t => {
      if (/^(\\\\|\/\/)/.test(t) || /^[a-z]:$/i.test(t)) return true;
      const real = realish(toAbs(t, here));
      return !roots.some(r => inside(real, r));
    });
  if (outside) return { kind: 'ask', why: 'it deletes, moves or overwrites something outside the project folders' };
  // only the delete command's own arguments count (not a `cd <project>` before it)
  const wipe = cmd.split(/[;&|]+/).filter(s => DELETES.test(s)).some(s => looseTokens(s).some(t =>
    (['.', '*', './', '.\\', './*', '.\\*'].includes(t) && roots.some(r => fold(r) === fold(here)))
    || (isPathToken(t) && roots.some(r => fold(realish(toAbs(t, here))) === fold(r)))));
  if (wipe) return { kind: 'ask', why: 'it deletes a whole project folder' };
  return { kind: 'safe' };
}

module.exports = { parse, classifyCommand, classifySegment, checkPaths, handsOff, tempRoots, toAbs };
