/** Opt-in Windows launcher for the unpacked DSH 0.4 desktop app. */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as nodeModule from 'node:module';
import { resolveDshHome } from './paths.mjs';

export const compileCacheRoot = dshHome => path.join(dshHome, 'storages', '.fastboot-node-cache');

export function compileCacheEnvironment(dir, parent = process.env) {
  const env = { ...parent };
  if (env.NODE_DISABLE_COMPILE_CACHE !== '1' && !env.NODE_COMPILE_CACHE) env.NODE_COMPILE_CACHE = dir;
  return env;
}

export function compileCacheStatus(dshHome) {
  const dir = compileCacheRoot(dshHome);
  const launcherSupported = process.platform === 'win32';
  const activeDir = nodeModule.getCompileCacheDir?.();
  if (!activeDir) return { dir, active: false, managed: false, launcherSupported };
  const relative = path.relative(dir, activeDir);
  const managed = !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..';
  return { dir, active: true, managed, launcherSupported };
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function validateUnpackedDesktop(executable) {
  if (!executable || !path.isAbsolute(executable) || !/\.exe$/i.test(executable) ||
      !fs.statSync(executable, { throwIfNoEntry: false })?.isFile()) {
    throw new Error('Pass the full path to the DeepSeek Harness desktop executable.');
  }
  const resolved = fs.realpathSync.native(executable);
  const app = path.join(path.dirname(resolved), 'resources', 'app');
  const manifestFile = path.join(app, 'package.json');
  const descriptor = path.join(app, 'dsh', 'desktop-runtime.json');
  const entry = path.join(app, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'index.js');
  if (![manifestFile, descriptor, entry].every(file => fs.statSync(file, { throwIfNoEntry: false })?.isFile())) {
    throw new Error('Expected an unpacked DSH 0.4 desktop installation.');
  }
  const manifest = readJson(manifestFile), runtime = readJson(descriptor);
  if (manifest?.name !== '@deepseek-ai/dsh-desktop' || !/^0\.4\./.test(manifest.version) ||
      runtime?.release?.version !== manifest.version || Number(runtime.release.nodeVersion?.split('.')[0]) < 24 ||
      !/^\d+\./.test(runtime.release.nodeVersion ?? '')) {
    throw new Error('Expected an unpacked DSH 0.4 desktop installation with Node 24 or newer.');
  }
  return resolved;
}

export async function launchDesktop(executable, args) {
  if (process.platform !== 'win32') throw new Error('The unpacked desktop launcher currently supports Windows.');
  const file = validateUnpackedDesktop(executable);
  const dir = compileCacheRoot(resolveDshHome());
  const env = compileCacheEnvironment(dir);
  // Always start the GUI, even if this CLI is itself running in Electron's Node mode.
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(file, args, { cwd: path.dirname(file), env, detached: true, stdio: 'ignore', shell: false });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
  child.unref();
  const cache = env.NODE_DISABLE_COMPILE_CACHE === '1' ? 'disabled' : env.NODE_COMPILE_CACHE === dir ? 'managed' : 'external';
  return { launched: true, pid: child.pid, compileCache: cache };
}
