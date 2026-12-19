/**
 * Cross-platform path resolution for @YFawa/dsh-fastboot.
 * Zero hardcoded personal paths — resolves everything from environment,
 * Electron host runtime properties, or standard OS install locations.
 */

import { raw as fs } from './storage.mjs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export function resolveDshHome() {
  const raw = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  try {
    return fs.realpathSync.native(raw);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return path.resolve(raw);
  }
}

function probeWindowsUninstallAsar() {
  if (process.platform !== 'win32') return null;
  try {
    const ps =
      "$paths=@('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*');" +
      "Get-ItemProperty -Path $paths -ErrorAction SilentlyContinue | " +
      "Where-Object { $_.DisplayName -like '*DeepSeek Harness*' -and $_.InstallLocation } | " +
      "Select-Object -First 1 -ExpandProperty InstallLocation";
    const loc = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
    }).trim();
    if (loc) {
      const candidate = path.join(loc, 'resources', 'app.asar');
      if (fs.statSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate;
    }
  } catch {
    /* ignore registry probe failure */
  }
  return null;
}

export function resolveAsarPath() {
  const candidates = [];

  if (process.env.DSH_ASAR_PATH) {
    const explicit = process.env.DSH_ASAR_PATH;
    return fs.statSync(explicit, { throwIfNoEntry: false })?.isFile() ? fs.realpathSync.native(explicit) : null;
  }

  if (typeof process.resourcesPath === 'string' && process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'app.asar'));
  }

  if (typeof process.execPath === 'string' && process.execPath) {
    candidates.push(path.join(path.dirname(process.execPath), 'resources', 'app.asar'));
  }

  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) {
      candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'resources', 'app.asar'));
    }
    candidates.push(path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'DeepSeek Harness', 'resources', 'app.asar'));
    if (process.env.ProgramFiles) {
      candidates.push(path.join(process.env.ProgramFiles, 'DeepSeek Harness', 'resources', 'app.asar'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/DeepSeek Harness.app/Contents/Resources/app.asar');
    candidates.push(path.join(os.homedir(), 'Applications', 'DeepSeek Harness.app', 'Contents', 'Resources', 'app.asar'));
  } else {
    candidates.push('/opt/DeepSeek Harness/resources/app.asar');
    candidates.push('/usr/lib/deepseek-harness/resources/app.asar');
    candidates.push(path.join(os.homedir(), '.local', 'share', 'deepseek-harness', 'resources', 'app.asar'));
  }

  for (const c of candidates) {
    try {
      if (fs.statSync(c, { throwIfNoEntry: false })?.isFile()) return fs.realpathSync.native(c);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  const regHit = probeWindowsUninstallAsar();
  if (regHit) return fs.realpathSync.native(regHit);

  return null;
}

export function resolvePaths() {
  const dshHome = resolveDshHome();
  const asarPath = resolveAsarPath();
  const profileDir = path.join(dshHome, 'profiles', 'desktop');
  const runtimeDir = path.join(dshHome, 'storages', '.fastboot');
  const runtimeFile = path.join(runtimeDir, 'rt.cjs');
  const manifestFile = path.join(runtimeDir, 'backup-manifest.json');
  const cacheDir = path.join(dshHome, 'storages', '.fastboot-cache');
  const dshEnvPath = path.join(dshHome, '.env');
  const nodeBinName = process.platform === 'win32' ? 'node.exe' : 'node';
  const billionNodeCandidate = path.join(dshHome, 'tools', 'bin', nodeBinName);
  const costMeterCacheFile = path.join(dshHome, 'storages', 'cost-meter', '.billion-ast-cache.json');

  return {
    dshHome,
    asarPath,
    backupPath: asarPath ? `${asarPath}.bak-orig` : null,
    profileDir,
    runtimeDir,
    runtimeFile,
    manifestFile,
    cacheDir,
    dshEnvPath,
    billionNodeCandidate,
    costMeterCacheFile,
  };
}
