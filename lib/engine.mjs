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
import { check, raw, stat } from './storage.mjs';
import { scan, prepareArchive, manifestFor, encodeManifest, backupFor } from './archive.mjs';
import { preparePlugins, inspectPlugins, destinations } from './layer-b.mjs';
import { exclusive, Plan } from './transaction.mjs';

export { padSameBytes } from './archive.mjs';
export { sha256File } from './storage.mjs';

const BUNDLED_RUNTIME = fileURLToPath(new URL('../runtime/fastboot-runtime.cjs', import.meta.url));
const CLI_PATH = fileURLToPath(new URL('../cli.mjs', import.meta.url));

export function getCacheStats(cacheDir) {
  const files = [];
  const exists = fs.existsSync(cacheDir);
  let totalBytes = 0;
  try {
    if (exists) {
      for (const name of fs.readdirSync(cacheDir)) {
        const full = path.join(cacheDir, name);
        try {
          const st = fs.statSync(full);
          if (st.isFile()) {
            totalBytes += st.size;
            files.push({ name, bytes: st.size, mtimeMs: st.mtimeMs });
          }
        } catch {
          /* skip transient tmp files */
        }
      }
    }
  } catch {
    /* ignore */
  }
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

function status(paths, manifest, asarPatches, warnings) {
  const backupPath = manifest?.backupPath ?? paths.backupPath;
  const backupExists = Boolean(backupPath && raw.existsSync(backupPath));
  const backupSha256 = manifest?.originalSha256 ?? null;
  const pluginPatches = inspectPlugins(paths);
  if (manifest && !backupExists) warnings.push('Original backup missing');
  const allPatches = [...asarPatches, ...pluginPatches];
  const applicable = allPatches.filter((p) => p.state !== 'not-applicable');
  const patchedCount = allPatches.filter((p) => p.state === 'patched').length;
  const legacyCount = allPatches.filter((p) => p.state === 'legacy-patched').length;

  return {
    dshHome: paths.dshHome,
    asarPath: paths.asarPath,
    backupPath,
    warnings,
    backupExists,
    backupSha256,
    runtimeInstalled: fs.existsSync(paths.runtimeFile),
    runtimeActiveInHost: Boolean(globalThis.__dshFB),
    cliCommand: `node "${CLI_PATH}"`,
    summary: {
      total: allPatches.length,
      applicable: applicable.length,
      patched: patchedCount,
      legacyPatched: legacyCount,
      fullyApplied: applicable.length > 0 && patchedCount === applicable.length,
    },
    cache: getCacheStats(paths.cacheDir),
    patches: asarPatches,
    pluginPatches,
  };
}

function change(apply, only) {
  const paths = resolvePaths();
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
      if (!apply) purge(paths);
      const patches = results.map(p => ({ ...p, state: apply ? 'patched' : 'original' }));
      const result = { ok: true, restartRequired: true, warnings,
        ...(apply ? { applied } : { restoredSha256: manifest.originalSha256 }) };
      try {
        result.status = status(paths, manifest, patches, warnings);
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
  return { ...purge(resolvePaths()), status: inspectStatus() };
}

function purge(paths) {
  let removedFiles = 0;
  let freedBytes = 0;
  try {
    if (globalThis.__dshFB && typeof globalThis.__dshFB.invalidateBundles === 'function') {
      globalThis.__dshFB.invalidateBundles();
    }
  } catch {
    /* ignore */
  }
  try {
    if (fs.existsSync(paths.cacheDir)) {
      for (const name of fs.readdirSync(paths.cacheDir)) {
        const full = path.join(paths.cacheDir, name);
        try {
          const st = fs.statSync(full);
          if (st.isFile()) {
            freedBytes += st.size;
            removedFiles += 1;
            fs.unlinkSync(full);
          }
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* ignore */
  }
  try {
    if (fs.existsSync(paths.costMeterCacheFile)) {
      const st = fs.statSync(paths.costMeterCacheFile);
      freedBytes += st.size;
      removedFiles += 1;
      fs.unlinkSync(paths.costMeterCacheFile);
    }
  } catch {
    /* ignore */
  }
  return {
    ok: true,
    removedFiles,
    freedBytes,
  };
}
