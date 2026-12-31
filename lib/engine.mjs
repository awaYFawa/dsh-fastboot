/**
 * Core patch & cache engine for @YFawa/dsh-fastboot.
 *
 * Uses `original-fs` (when running inside Electron Host) for raw binary ASAR
 * inspection and patching so Electron's virtual ASAR fs layer never interferes.
 * Strictly read-only unless `applyAll()`, `revertAll()`, or `clearCache()` is
 * explicitly invoked by the user.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePaths } from './paths.mjs';
import { compileCacheStatus } from './launch.mjs';
import { check, raw, stat } from './storage.mjs';
import { scan, prepareArchive, manifestFor, encodeManifest, backupFor } from './archive.mjs';
import { preparePlugins, inspectPlugins, destinations } from './layer-b.mjs';
import { exclusive, Plan } from './transaction.mjs';

export { padSameBytes } from './archive.mjs';
export { sha256File } from './storage.mjs';

const BUNDLED_RUNTIME = fileURLToPath(new URL('../runtime/fastboot-runtime.cjs', import.meta.url));
const CLI_PATH = fileURLToPath(new URL('../cli.mjs', import.meta.url));

function cacheDirectory(dir) {
  const st = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!st) return false;
  check(st.isDirectory(), 'Expected a cache directory: ' + dir, 'ENOTDIR');
  return true;
}

// Do not follow links or descend into subdirectories during inspection or cleanup.
function visitCache(dir, visit, fail) {
  try {
    if (!cacheDirectory(dir)) return false;
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      try {
        const st = fs.lstatSync(file);
        if (st.isFile()) visit(file, st);
        else if (!st.isDirectory()) fail(file, new Error('Not a regular file'));
      } catch (err) {
        fail(file, err);
      }
    }
    return true;
  } catch (err) {
    fail(dir, err);
    return false;
  }
}

export function getCacheStats(cacheDir, warnings = []) {
  const files = [];
  let totalBytes = 0;
  const exists = visitCache(cacheDir, (file, st) => {
    totalBytes += st.size;
    files.push({ name: path.basename(file), bytes: st.size, mtimeMs: st.mtimeMs });
  }, (file, err) => {
    if (err.code !== 'ENOENT') warnings.push(file + ': ' + err.message);
  });
  files.sort((a, b) => b.bytes - a.bytes);
  return {
    dir: cacheDir,
    exists,
    fileCount: files.length,
    totalBytes,
    files: files.slice(0, 20),
  };
}

// Cache only the display scan. Mutations always parse and hash live inputs.
let lastScan;
let lastManifest;
function displayKey(file) {
  const s = stat(file);
  return s && [file, s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('|');
}

function displayPatches(file) {
  if (!file) return scan(null).results;
  const key = displayKey(file);
  if (lastScan?.key !== key) lastScan = { key, results: scan(file).results };
  return lastScan.results.map(p => ({ ...p }));
}

export function inspectStatus() {
  const paths = resolvePaths();
  let manifest;
  const warnings = [];
  if (process.env.DSH_ASAR_PATH && !paths.asarPath && !paths.unpackedAppPath) warnings.push('Invalid DSH_ASAR_PATH: ' + process.env.DSH_ASAR_PATH);
  try {
    const key = displayKey(paths.manifestFile);
    if (key) {
      if (key !== lastManifest?.key || lastManifest.asar !== paths.asarPath) {
        const record = manifestFor(paths, raw.readFileSync(paths.manifestFile));
        lastManifest = { key, asar: paths.asarPath, record };
      }
      manifest = lastManifest.record;
    }
  } catch (err) {
    warnings.push(err.message);
  }
  if (paths.asarPath && raw.existsSync(paths.asarPath + '.fastboot-journal')) {
    warnings.push('Pending transaction. Run apply or revert to recover first.');
  }
  return status(paths, manifest, displayPatches(paths.asarPath), warnings);
}

function status(paths, manifest, asarPatches, warnings, verified = false) {
  const backupPath = manifest?.backupPath ?? paths.backupPath;
  let backupExists = false;
  try {
    backupExists = Boolean(backupPath && stat(backupPath));
    if (manifest && !backupExists) warnings.push('Original backup missing');
  } catch (err) {
    warnings.push(err.message);
  }
  // The recorded digest alone never establishes the current file's integrity.
  const backupSha256 = manifest?.originalSha256 ?? null;
  const pluginPatches = inspectPlugins(paths);
  const allPatches = [...asarPatches, ...pluginPatches];
  const applicable = allPatches.filter((p) => p.state !== 'not-applicable');
  const patchedCount = allPatches.filter((p) => p.state === 'patched').length;
  const legacyCount = allPatches.filter((p) => p.state === 'legacy-patched').length;

  return {
    dshHome: paths.dshHome,
    asarPath: paths.asarPath,
    unpackedAppPath: paths.unpackedAppPath,
    backupPath,
    warnings,
    backupExists,
    backupSha256,
    backupVerified: verified && backupExists && Boolean(backupSha256),
    runtimeInstalled: fs.existsSync(paths.runtimeFile),
    runtimeActiveInHost: Boolean(globalThis.__dshFB),
    nodeCompileCache: compileCacheStatus(paths.dshHome),
    cliCommand: `node "${CLI_PATH}"`,
    summary: {
      total: allPatches.length,
      applicable: applicable.length,
      patched: patchedCount,
      legacyPatched: legacyCount,
      fullyApplied: applicable.length > 0 && patchedCount === applicable.length,
    },
    cache: getCacheStats(paths.cacheDir, warnings),
    patches: asarPatches,
    pluginPatches,
  };
}

function change(apply, only) {
  const paths = resolvePaths();
  check(!paths.unpackedAppPath, 'Unpacked DeepSeek Harness installation: ASAR patching is unavailable.', 'ASAR_UNPACKED');
  check(paths.asarPath, 'DeepSeek Harness app.asar not found. Check DSH_ASAR_PATH.', 'ASAR_NOT_FOUND');
  const allowed = generation => [paths.asarPath, paths.runtimeFile, paths.manifestFile,
    backupFor(paths, generation), ...destinations(paths)];
  try {
    return exclusive(paths, allowed, () => {
      const plan = new Plan();
      const runtime = apply ? fs.readFileSync(BUNDLED_RUNTIME) : null;
      const { manifest, previous, results } = prepareArchive(paths, plan, apply, runtime);
      const applied = results.map(p => p.state === 'patched' ? { id: p.id, action: 'already-patched' }
        : { id: p.id, action: 'patched', bytes: p.origBytes });
      const warnings = [];
      preparePlugins(paths, plan, manifest, apply, only, warnings, applied);
      plan.set(paths.manifestFile, previous, encodeManifest(manifest));
      const pending = plan.commit(paths, manifest.generation);
      if (pending) warnings.push(pending);
      if (!apply) {
        const cleanup = purge(paths);
        if (!cleanup.ok) warnings.push(cleanup.error);
      }
      const patches = results.map(p => ({ ...p, state: apply ? 'patched' : 'original' }));
      const result = { ok: true, restartRequired: true, warnings,
        ...(apply ? { applied } : { restoredSha256: manifest.originalSha256 }) };
      try {
        result.status = status(paths, manifest, patches, warnings, true);
      } catch (err) {
        warnings.push('Committed. Status unavailable: ' + err.message);
      }
      return result;
    });
  } catch (err) {
    if (['EBUSY', 'EPERM', 'EACCES'].includes(err.code)) {
      throw Object.assign(new Error('File locked or access denied. Quit DSH and retry: ' + err.message),
        { code: 'ASAR_LOCKED', cause: err });
    }
    throw err;
  }
}

export function applyAll(only) {
  return change(true, only);
}

export function revertAll(only) {
  return change(false, only);
}

export function clearCache() {
  const result = purge(resolvePaths());
  try {
    result.status = inspectStatus();
  } catch (err) {
    result.statusError = err.message;
  }
  return result;
}

function purge(paths) {
  let removedFiles = 0;
  let freedBytes = 0;
  const failures = [];
  function fail(file, err) {
    failures.push({ path: file, code: err.code || 'CACHE_ERROR', message: err.message });
  }
  function remove(file, st) {
    fs.unlinkSync(file);
    removedFiles++;
    freedBytes += st.size;
  }
  visitCache(paths.cacheDir, remove, fail);
  const cost = paths.costMeterCacheFile;
  try {
    if (cacheDirectory(path.dirname(cost))) {
      const st = fs.lstatSync(cost, { throwIfNoEntry: false });
      if (st) {
        check(st.isFile(), 'Not a regular file: ' + cost);
        remove(cost, st);
      }
    }
  } catch (err) {
    fail(cost, err);
  }
  // Older runtimes also unlink disk entries. Count disk removals ourselves first.
  try {
    const rt = globalThis.__dshFB;
    if (rt && (!rt.CACHE_DIR || rt.CACHE_DIR === paths.cacheDir)) {
      rt.invalidateBundles?.({ memoryOnly: true });
    }
  } catch (err) {
    fail('runtime', err);
  }
  const ok = failures.length === 0;
  return {
    ok,
    removedFiles,
    freedBytes,
    failures,
    ...(!ok && { code: 'CACHE_CLEAR_FAILED',
      error: failures.map(f => f.path + ' (' + f.code + '): ' + f.message).join(' · ') }),
  };
}
