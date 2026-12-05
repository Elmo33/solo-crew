// Native "choose a folder" dialog, opened by the local server on the
// founder's own machine (a browser page can't see full folder paths).
// Returns { path } | { cancelled: true } | { unsupported: true, reason }.
const { execFile } = require('child_process');

// Windows: the modern Explorer-style picker via a topmost owner window, so it
// doesn't open behind the browser.
const PS = `
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; WindowState = 'Minimized' }
$d = New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description = 'Open folder in solo-crew'
$d.ShowNewFolderButton = $true
try { $d.UseDescriptionForTitle = $true } catch {}
if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::OutputEncoding = [Text.Encoding]::UTF8; Write-Output $d.SelectedPath }
`;

function commandFor(platform = process.platform) {
  if (platform === 'win32') return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', PS]];
  if (platform === 'darwin') return ['osascript', ['-e', 'POSIX path of (choose folder with prompt "Open folder in solo-crew")']];
  return ['zenity', ['--file-selection', '--directory', '--title=Open folder in solo-crew']];
}

function pickFolder({ platform = process.platform, run = execFile, timeoutMs = 10 * 60_000 } = {}) {
  const [cmd, args] = commandFor(platform);
  return new Promise(resolve => {
    run(cmd, args, { timeout: timeoutMs, windowsHide: false, encoding: 'utf8' }, (err, stdout) => {
      const out = String(stdout || '').trim().replace(/[/\\]$/, (m, i) => (i > 2 ? '' : m));
      if (out) return resolve({ path: out });
      if (err && (err.code === 'ENOENT' || err.killed)) return resolve({ unsupported: true, reason: err.code === 'ENOENT' ? `${cmd} is not available` : 'the folder picker timed out' });
      return resolve({ cancelled: true }); // closed / cancelled (zenity and osascript exit 1)
    });
  });
}

// "Show in Explorer": open a folder in the OS file manager. The caller must
// only pass a project's own folder, never a path from the request.
function revealFolder(folder, { platform = process.platform, run = execFile } = {}) {
  const cmd = platform === 'win32' ? 'explorer.exe' : platform === 'darwin' ? 'open' : 'xdg-open';
  return new Promise(resolve => {
    // explorer.exe exits 1 even when it worked, so errors are not reported back
    run(cmd, [folder], { windowsHide: false }, () => resolve({ ok: true }));
  });
}

module.exports = { pickFolder, revealFolder, commandFor };
