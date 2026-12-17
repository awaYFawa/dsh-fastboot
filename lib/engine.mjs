/**
 * Core patch & cache engine for @dsh-user/dsh-fastboot.
 *
 * Uses `original-fs` (when running inside Electron Host) for raw binary ASAR
 * inspection and patching so Electron's virtual ASAR fs layer never interferes.
 * Strictly read-only unless `applyAll()`, `revertAll()`, or `clearCache()` is
 * explicitly invoked by the user.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolvePaths } from './paths.mjs';
import { ASAR_PATCHES, buildPluginPatches } from './patches.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUNDLED_RUNTIME = path.resolve(__dirname, '..', 'runtime', 'fastboot-runtime.cjs');
const CLI_PATH = path.resolve(__dirname, '..', 'cli.mjs');

const _require = createRequire(import.meta.url);
let rawFs = fs;
try {
  rawFs = _require('original-fs');
} catch {
  rawFs = fs;
}

export function padSameBytes(original, replacement, id) {
  const origBuf = Buffer.from(original, 'utf8');
  const repBuf = Buffer.from(replacement, 'utf8');
  if (repBuf.length > origBuf.length) {
    throw new Error(`Patch ${id}: replacement (${repBuf.length}B) > original (${origBuf.length}B)`);
  }
  const padLen = origBuf.length - repBuf.length;
  return Buffer.concat([repBuf, Buffer.alloc(padLen, 0x20)]);
}

function parseAsarHeader(fd) {
  const hdr = Buffer.alloc(16);
  rawFs.readSync(fd, hdr, 0, 16, 0);
  const jsonLen = hdr.readUInt32LE(12);
  const jsonBuf = Buffer.alloc(jsonLen);
  rawFs.readSync(fd, jsonBuf, 0, jsonLen, 16);
  const header = JSON.parse(jsonBuf.toString('utf8'));
  const baseOffset = 8 + hdr.readUInt32LE(4);
  return { header, baseOffset };
}

function locateFileInAsar(header, baseOffset, relPath) {
  let node = header;
  for (const part of relPath.split('/')) {
    node = node && node.files && node.files[part];
  }
  if (!node || typeof node.size !== 'number') {
    return null;
  }
  return { offset: baseOffset + Number(node.offset), size: node.size };
}

export function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = rawFs.openSync(filePath, 'r');
  const buf = Buffer.alloc(4 * 1024 * 1024);
  try {
    let bytesRead;
    while ((bytesRead = rawFs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
  } finally {
    rawFs.closeSync(fd);
  }
  return hash.digest('hex');
}

function readManifest(paths) {
  try {
    if (fs.existsSync(paths.manifestFile)) {
      return JSON.parse(fs.readFileSync(paths.manifestFile, 'utf8'));
    }
  } catch {
    /* ignore corrupt manifest */
  }
  return null;
}

function writeManifest(paths, data) {
  fs.mkdirSync(paths.runtimeDir, { recursive: true });
  const tmp = `${paths.manifestFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, paths.manifestFile);
}

export function getCacheStats(cacheDir) {
  const files = [];
  let totalBytes = 0;
  try {
    if (fs.existsSync(cacheDir)) {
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
    exists: fs.existsSync(cacheDir),
    fileCount: files.length,
    totalBytes,
    files: files.slice(0, 20),
  };
}

function inspectEnvPatch(paths) {
  const hasBillion = fs.existsSync(path.join(paths.profileDir, 'node_modules', 'billion-context'));
  const hasNodeBin = fs.existsSync(paths.billionNodeCandidate);
  if (!hasBillion || !hasNodeBin) {
    return {
      id: 'env-billion-context-node',
      layer: 'B',
      file: paths.dshEnvPath,
      state: 'not-applicable',
    };
  }
  const expectedLine = `BILLION_CONTEXT_NODE=${paths.billionNodeCandidate}`;
  if (!fs.existsSync(paths.dshEnvPath)) {
    return { id: 'env-billion-context-node', layer: 'B', file: paths.dshEnvPath, state: 'original' };
  }
  const text = fs.readFileSync(paths.dshEnvPath, 'utf8');
  const patched = text.split(/\r?\n/).some((l) => l.trim().startsWith('BILLION_CONTEXT_NODE='));
  return {
    id: 'env-billion-context-node',
    layer: 'B',
    file: paths.dshEnvPath,
    state: patched ? 'patched' : 'original',
    expectedLine,
  };
}

function applyEnvPatch(paths) {
  const info = inspectEnvPatch(paths);
  if (info.state === 'not-applicable' || info.state === 'patched') return info.state;
  const line = `BILLION_CONTEXT_NODE=${paths.billionNodeCandidate}`;
  fs.mkdirSync(path.dirname(paths.dshEnvPath), { recursive: true });
  if (!fs.existsSync(paths.dshEnvPath)) {
    fs.writeFileSync(paths.dshEnvPath, `# dsh-fastboot managed\n${line}\n`, 'utf8');
    return 'patched';
  }
  const text = fs.readFileSync(paths.dshEnvPath, 'utf8');
  const sep = text.endsWith('\n') || text === '' ? '' : '\n';
  fs.writeFileSync(paths.dshEnvPath, `${text}${sep}${line}\n`, 'utf8');
  return 'patched';
}

function revertEnvPatch(paths) {
  if (!fs.existsSync(paths.dshEnvPath)) return;
  const lines = fs
    .readFileSync(paths.dshEnvPath, 'utf8')
    .split(/\r?\n/)
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith('BILLION_CONTEXT_NODE=') && t !== '# dsh-fastboot managed';
    });
  const remaining = lines.join('\n').trim();
  if (!remaining) {
    fs.unlinkSync(paths.dshEnvPath);
  } else {
    fs.writeFileSync(paths.dshEnvPath, `${remaining}\n`, 'utf8');
  }
}

function inspectAsarPatches(asarPath, backupPath) {
  if (!asarPath || !rawFs.existsSync(asarPath)) {
    return ASAR_PATCHES.map((p) => ({
      id: p.id,
      layer: 'A',
      file: p.file,
      state: 'not-applicable',
      origBytes: Buffer.byteLength(p.original, 'utf8'),
      repBytes: Buffer.byteLength(p.replacement, 'utf8'),
      padBytes: Buffer.byteLength(p.original, 'utf8') - Buffer.byteLength(p.replacement, 'utf8'),
    }));
  }

  const fd = rawFs.openSync(asarPath, 'r');
  let bakFd = null;
  let bakParsed = null;
  try {
    const { header, baseOffset } = parseAsarHeader(fd);
    if (backupPath && rawFs.existsSync(backupPath)) {
      try {
        bakFd = rawFs.openSync(backupPath, 'r');
        bakParsed = parseAsarHeader(bakFd);
      } catch {
        bakFd = null;
      }
    }

    const results = [];
    for (const p of ASAR_PATCHES) {
      const origBuf = Buffer.from(p.original, 'utf8');
      const repRawLen = Buffer.byteLength(p.replacement, 'utf8');
      const repBuf = padSameBytes(p.original, p.replacement, p.id);
      const loc = locateFileInAsar(header, baseOffset, p.file);
      if (!loc) {
        results.push({
          id: p.id,
          layer: 'A',
          file: p.file,
          state: 'incompatible',
          origBytes: origBuf.length,
          repBytes: repRawLen,
          padBytes: origBuf.length - repRawLen,
        });
        continue;
      }
      const fileBuf = Buffer.alloc(loc.size);
      rawFs.readSync(fd, fileBuf, 0, loc.size, loc.offset);
      const repAt = fileBuf.indexOf(repBuf);
      const origAt = repAt >= 0 ? -1 : fileBuf.indexOf(origBuf);
      let state = 'incompatible';
      if (repAt >= 0) {
        state = 'patched';
      } else if (origAt >= 0) {
        state = 'original';
      } else if (bakFd && bakParsed) {
        const bakLoc = locateFileInAsar(bakParsed.header, bakParsed.baseOffset, p.file);
        if (bakLoc) {
          const bakBuf = Buffer.alloc(bakLoc.size);
          rawFs.readSync(bakFd, bakBuf, 0, bakLoc.size, bakLoc.offset);
          if (bakBuf.indexOf(origBuf) >= 0) {
            state = 'legacy-patched';
          }
        }
      }
      results.push({
        id: p.id,
        layer: 'A',
        file: p.file,
        state,
        origBytes: origBuf.length,
        repBytes: repRawLen,
        padBytes: origBuf.length - repRawLen,
      });
    }
    return results;
  } finally {
    rawFs.closeSync(fd);
    if (bakFd !== null) rawFs.closeSync(bakFd);
  }
}

export function inspectStatus() {
  const paths = resolvePaths();
  const backupExists = Boolean(paths.backupPath && rawFs.existsSync(paths.backupPath));
  const manifest = readManifest(paths);
  let backupSha256 = manifest && manifest.originalSha256 ? manifest.originalSha256 : null;
  if (!backupSha256 && backupExists) {
    try {
      backupSha256 = sha256File(paths.backupPath);
    } catch {
      backupSha256 = null;
    }
  }

  const asarPatches = inspectAsarPatches(paths.asarPath, paths.backupPath);
  const pluginDefs = buildPluginPatches(paths.profileDir);
  const pluginPatches = [
    inspectEnvPatch(paths),
    ...pluginDefs.map((pp) => {
      if (!fs.existsSync(pp.file)) {
        return { id: pp.id, layer: 'B', file: pp.file, state: 'not-applicable', backupExists: false };
      }
      const src = fs.readFileSync(pp.file, 'utf8');
      let state = 'incompatible';
      if (src.includes(pp.marker)) {
        state = 'patched';
      } else if (pp.transform(src) !== null) {
        state = 'original';
      }
      return {
        id: pp.id,
        layer: 'B',
        file: pp.file,
        state,
        backupExists: fs.existsSync(`${pp.file}.bak-fastboot`),
      };
    }),
  ];

  const allPatches = [...asarPatches, ...pluginPatches];
  const applicable = allPatches.filter((p) => p.state !== 'not-applicable');
  const patchedCount = allPatches.filter((p) => p.state === 'patched').length;
  const legacyCount = allPatches.filter((p) => p.state === 'legacy-patched').length;

  return {
    dshHome: paths.dshHome,
    asarPath: paths.asarPath,
    backupPath: paths.backupPath,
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

function syncRuntimeFile(paths) {
  fs.mkdirSync(paths.runtimeDir, { recursive: true });
  const tmp = `${paths.runtimeFile}.${process.pid}.tmp`;
  fs.copyFileSync(BUNDLED_RUNTIME, tmp);
  fs.renameSync(tmp, paths.runtimeFile);
}

function isLockError(err) {
  const code = err && err.code;
  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
}

export function applyAll() {
  const paths = resolvePaths();
  if (!paths.asarPath || !rawFs.existsSync(paths.asarPath)) {
    const err = new Error('DeepSeek Harness app.asar not found. Set DSH_ASAR_PATH if installed in a custom directory.');
    err.code = 'ASAR_NOT_FOUND';
    throw err;
  }

  const before = inspectStatus();
  const incompatible = before.patches.filter((p) => p.state === 'incompatible');
  if (incompatible.length > 0) {
    const err = new Error(`Incompatible app.asar version for: ${incompatible.map((x) => x.id).join(', ')}`);
    err.code = 'ASAR_INCOMPATIBLE';
    throw err;
  }

  // 1. Deploy universal runtime file to <dshHome>/storages/.fastboot/rt.cjs
  syncRuntimeFile(paths);

  // 2. Ensure verified original backup exists
  if (!rawFs.existsSync(paths.backupPath)) {
    rawFs.copyFileSync(paths.asarPath, paths.backupPath);
  }
  const origSha = sha256File(paths.backupPath);
  writeManifest(paths, {
    createdAt: new Date().toISOString(),
    asarPath: paths.asarPath,
    backupPath: paths.backupPath,
    originalSha256: origSha,
  });

  // 3. If upgrading from legacy prototype patches, restore clean backup first
  const needsCleanBase = before.patches.some((p) => p.state === 'legacy-patched');
  if (needsCleanBase) {
    try {
      rawFs.copyFileSync(paths.backupPath, paths.asarPath);
    } catch (err) {
      if (isLockError(err)) {
        const locked = new Error(
          `app.asar is currently locked by a running DeepSeek Harness process. Quit DeepSeek Harness and run: node "${CLI_PATH}" apply`
        );
        locked.code = 'ASAR_LOCKED';
        throw locked;
      }
      throw err;
    }
  }

  // 4. Apply Layer A in-place byte-length-preserving patches
  let fd;
  try {
    fd = rawFs.openSync(paths.asarPath, 'r+');
  } catch (err) {
    if (isLockError(err)) {
      const locked = new Error(
        `app.asar is currently locked by a running DeepSeek Harness process. Quit DeepSeek Harness and run: node "${CLI_PATH}" apply`
      );
      locked.code = 'ASAR_LOCKED';
      throw locked;
    }
    throw err;
  }

  const applied = [];
  try {
    const { header, baseOffset } = parseAsarHeader(fd);
    for (const p of ASAR_PATCHES) {
      const loc = locateFileInAsar(header, baseOffset, p.file);
      if (!loc) throw new Error(`File missing in app.asar: ${p.file}`);
      const fileBuf = Buffer.alloc(loc.size);
      rawFs.readSync(fd, fileBuf, 0, loc.size, loc.offset);
      const origBuf = Buffer.from(p.original, 'utf8');
      const repBuf = padSameBytes(p.original, p.replacement, p.id);
      if (fileBuf.indexOf(repBuf) >= 0) {
        applied.push({ id: p.id, action: 'already-patched' });
        continue;
      }
      const at = fileBuf.indexOf(origBuf);
      if (at < 0) throw new Error(`Target bytes not found for ${p.id}`);
      rawFs.writeSync(fd, repBuf, 0, repBuf.length, loc.offset + at);
      applied.push({ id: p.id, action: 'patched', bytes: repBuf.length });
    }
    rawFs.fsyncSync(fd);
  } finally {
    rawFs.closeSync(fd);
  }

  // 5. Apply Layer B optional local env & plugin patches
  applyEnvPatch(paths);
  for (const pp of buildPluginPatches(paths.profileDir)) {
    if (!fs.existsSync(pp.file)) continue;
    const src = fs.readFileSync(pp.file, 'utf8');
    if (src.includes(pp.marker)) {
      applied.push({ id: pp.id, action: 'already-patched' });
      continue;
    }
    const next = pp.transform(src);
    if (next === null) continue;
    const bak = `${pp.file}.bak-fastboot`;
    if (!fs.existsSync(bak)) {
      fs.copyFileSync(pp.file, bak);
    }
    fs.writeFileSync(pp.file, next, 'utf8');
    applied.push({ id: pp.id, action: 'patched' });
  }

  return {
    ok: true,
    restartRequired: true,
    applied,
    status: inspectStatus(),
  };
}

export function revertAll() {
  const paths = resolvePaths();
  if (!paths.asarPath || !paths.backupPath || !rawFs.existsSync(paths.backupPath)) {
    const err = new Error('Original app.asar.bak-orig backup not found.');
    err.code = 'BACKUP_NOT_FOUND';
    throw err;
  }

  try {
    rawFs.copyFileSync(paths.backupPath, paths.asarPath);
  } catch (err) {
    if (isLockError(err)) {
      const locked = new Error(
        `app.asar is currently locked by a running DeepSeek Harness process. Quit DeepSeek Harness and run: node "${CLI_PATH}" revert`
      );
      locked.code = 'ASAR_LOCKED';
      throw locked;
    }
    throw err;
  }

  const manifest = readManifest(paths);
  const restoredSha = sha256File(paths.asarPath);
  if (manifest && manifest.originalSha256 && restoredSha !== manifest.originalSha256) {
    throw new Error(`SHA-256 mismatch after revert: expected ${manifest.originalSha256}, got ${restoredSha}`);
  }

  revertEnvPatch(paths);
  for (const pp of buildPluginPatches(paths.profileDir)) {
    const bak = `${pp.file}.bak-fastboot`;
    if (fs.existsSync(bak)) {
      fs.copyFileSync(bak, pp.file);
    }
  }

  try {
    if (fs.existsSync(paths.costMeterCacheFile)) fs.unlinkSync(paths.costMeterCacheFile);
  } catch {
    /* ignore */
  }
  clearCache();
  try {
    if (fs.existsSync(paths.runtimeFile)) fs.unlinkSync(paths.runtimeFile);
  } catch {
    /* ignore */
  }

  return {
    ok: true,
    restartRequired: true,
    restoredSha256: restoredSha,
    status: inspectStatus(),
  };
}

export function clearCache() {
  const paths = resolvePaths();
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
    status: inspectStatus(),
  };
}
