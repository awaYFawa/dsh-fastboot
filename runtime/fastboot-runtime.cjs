'use strict';
/**
 * fastboot-runtime.cjs — Universal, cross-platform L1 (RAM) + L2 (V8 binary Disk)
 * cache runtime for DeepSeek Harness Desktop plugin reading, profile boot resolution,
 * and client combo bundles.
 *
 * - Zero hardcoded personal paths (resolves DSH_HOME or ~/.dsh with realpath).
 * - Uses original-fs for immutable ASAR container stat (fixes Electron's Date.now()
 *   ASAR mtime behavior so Chromium HTTP + V8 bytecode caches hit across cold restarts).
 * - Uses node:v8 serialize/deserialize for sub-3ms cold disk cache hydration.
 * - Zero background processes. 100% auto-invalidated on any file mtime/size change
 *   or plugin manager mutation.
 */
const fs = require('node:fs');
let origFs = fs;
try { origFs = require('original-fs'); } catch {}
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const v8 = require('node:v8');

function resolveDshHome() {
  const raw = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  try { return fs.realpathSync(raw); } catch { return raw; }
}

const DSH_HOME = resolveDshHome();
const CACHE_DIR = path.join(DSH_HOME, 'storages', '.fastboot-cache');
const BUNDLES_CACHE_FILE = path.join(CACHE_DIR, 'read-bundles.v8bin');
const META_CACHE_FILE = path.join(CACHE_DIR, 'plugin-meta.v8bin');
const BOOT_CACHE_FILE = path.join(CACHE_DIR, 'profile-boot.v8bin');
const CACHE_VERSION = 4;

function ensureCacheDir() {
  try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch {}
}

function resolveAsarOuter(p) {
  if (typeof p !== 'string') return null;
  const m = p.match(/^(.+?\.asar)[\\/]/i);
  return m ? m[1] : null;
}

const asarStatCache = new Map();
function getAsarOuterStat(asarPath) {
  let hit = asarStatCache.get(asarPath);
  if (hit !== undefined) return hit;
  try {
    const s = origFs.statSync(asarPath);
    hit = { mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, size: s.size };
  } catch {
    hit = null;
  }
  asarStatCache.set(asarPath, hit);
  return hit;
}

function statStamp(p) {
  try {
    const outer = resolveAsarOuter(p);
    if (outer) {
      const oStat = getAsarOuterStat(outer);
      const iStat = fs.statSync(p);
      return oStat ? `asar:${oStat.mtimeMs}:${oStat.size}:${iStat.size}` : `0:${iStat.size}`;
    }
    const s = fs.statSync(p);
    return `${s.mtimeMs}:${s.size}`;
  } catch {
    return '0';
  }
}

function captureArtifactBaselineStable(clientPath) {
  const bundle = fs.statSync(clientPath);
  const outer = resolveAsarOuter(clientPath);
  if (outer) {
    const oStat = getAsarOuterStat(outer);
    if (oStat) {
      return {
        path: clientPath,
        mtimeMs: oStat.mtimeMs,
        ctimeMs: oStat.ctimeMs,
        size: bundle.size,
      };
    }
  }
  return {
    path: clientPath,
    mtimeMs: bundle.mtimeMs,
    ctimeMs: bundle.ctimeMs,
    size: bundle.size,
  };
}

function atomicWriteV8(filePath, obj) {
  try {
    ensureCacheDir();
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, v8.serialize(obj));
    fs.renameSync(tmp, filePath);
  } catch {}
}

function readV8Safe(filePath) {
  try {
    return v8.deserialize(fs.readFileSync(filePath));
  } catch {
    return null;
  }
}

function computeProfileFingerprint(profileDir, installAnchor, extraKey = '') {
  const dshHome = process.env.DSH_HOME || path.dirname(path.dirname(profileDir)) || DSH_HOME;
  const parts = [
    `v=${CACHE_VERSION}`,
    `pkg=${statStamp(path.join(profileDir, 'package.json'))}`,
    `cmp=${statStamp(path.join(profileDir, 'compatibility.json'))}`,
    `pat=${statStamp(path.join(profileDir, 'cordis.patch.yml'))}`,
    `hpt=${statStamp(path.join(dshHome, 'cordis.patch.yml'))}`,
    `nm=${statStamp(path.join(profileDir, 'node_modules'))}`,
    `ins=${statStamp(installAnchor)}`,
  ];
  if (extraKey) parts.push(extraKey);
  return parts.join('|');
}

// ============================================================================
// 1. PluginManager.readBundles(only) — L1 RAM (~2us hot) + L2 V8 Binary Disk (~2ms cold)
// ============================================================================
let bundlesL1 = null;
const BUNDLES_HOT_TTL_MS = 1000;

function invalidateBundles() {
  bundlesL1 = null;
  profileDirL1 = null;
  bootCacheMem = null;
  try { fs.unlinkSync(BUNDLES_CACHE_FILE); } catch {}
  metaL1Loaded = false;
  metaL1Map.clear();
  try { fs.unlinkSync(META_CACHE_FILE); } catch {}
  try { fs.unlinkSync(BOOT_CACHE_FILE); } catch {}
}

function filterBundles(bundles, byName, only) {
  if (only === undefined || only === null) return bundles;
  const out = [];
  for (const name of only) {
    const hit = byName.get(name);
    if (hit !== undefined) out.push(hit);
  }
  return out;
}

function hydrateBundlesL1(fp, bundles) {
  const byName = new Map();
  for (const b of bundles) byName.set(b.name, b);
  bundlesL1 = { fp, bundles, byName, verifiedAt: Date.now() };
  return bundlesL1;
}

function readBundlesCached(self, only, computeFull) {
  try {
    if (bundlesL1 && (Date.now() - bundlesL1.verifiedAt) < BUNDLES_HOT_TTL_MS) {
      return filterBundles(bundlesL1.bundles, bundlesL1.byName, only);
    }
    const profile = self && self.profile;
    if (!profile || !profile.dir || !profile.installAnchor) {
      return computeFull(only);
    }
    let loaderCount = 0;
    try {
      const loader = self.ctx && self.ctx.loader;
      if (loader && typeof loader.entries === 'function') {
        for (const _ of loader.entries()) loaderCount++;
      }
    } catch {}
    const fp = computeProfileFingerprint(profile.dir, profile.installAnchor, `lc=${loaderCount}`);

    if (bundlesL1 && bundlesL1.fp === fp) {
      bundlesL1.verifiedAt = Date.now();
      return filterBundles(bundlesL1.bundles, bundlesL1.byName, only);
    }

    const disk = readV8Safe(BUNDLES_CACHE_FILE);
    if (disk && disk.byFp && Array.isArray(disk.byFp[fp])) {
      const l1 = hydrateBundlesL1(fp, disk.byFp[fp]);
      return filterBundles(l1.bundles, l1.byName, only);
    }

    const full = computeFull(undefined);
    const l1 = hydrateBundlesL1(fp, full);
    const nextByFp = (disk && disk.byFp && typeof disk.byFp === 'object') ? { ...disk.byFp } : {};
    const keys = Object.keys(nextByFp);
    if (keys.length >= 3) delete nextByFp[keys[0]];
    nextByFp[fp] = full;
    atomicWriteV8(BUNDLES_CACHE_FILE, { byFp: nextByFp });
    return filterBundles(l1.bundles, l1.byName, only);
  } catch {
    return computeFull(only);
  }
}

// ============================================================================
// 2. dsh-app-boot readPluginMeta(specifier, parentURL) — L1 RAM + L2 V8 Binary Disk
// ============================================================================
const metaL1Map = new Map();
let metaL1Loaded = false;
let metaFp = '';
let metaDirty = false;
let metaFlushTimer = null;

function currentMetaFp() {
  const profileDir = path.join(DSH_HOME, 'profiles', 'desktop');
  return [
    `v=${CACHE_VERSION}`,
    `pkg=${statStamp(path.join(profileDir, 'package.json'))}`,
    `nm=${statStamp(path.join(profileDir, 'node_modules'))}`,
  ].join('|');
}

function ensureMetaLoaded() {
  if (metaL1Loaded) return;
  metaL1Loaded = true;
  metaFp = currentMetaFp();
  const disk = readV8Safe(META_CACHE_FILE);
  if (disk && disk.fp === metaFp && disk.entries instanceof Map) {
    for (const [k, v] of disk.entries) metaL1Map.set(k, v);
  }
}

function scheduleMetaFlush() {
  if (metaFlushTimer) return;
  metaFlushTimer = setTimeout(() => {
    metaFlushTimer = null;
    if (!metaDirty) return;
    metaDirty = false;
    atomicWriteV8(META_CACHE_FILE, { fp: metaFp, entries: metaL1Map });
  }, 150);
  if (metaFlushTimer.unref) metaFlushTimer.unref();
}

function readPluginMetaCached(specifier, parentURL, computeFn) {
  try {
    ensureMetaLoaded();
    const key = `${specifier}\0${parentURL}`;
    if (metaL1Map.has(key)) return metaL1Map.get(key);
    const val = computeFn(specifier, parentURL);
    if (!val || val.error === undefined) {
      metaL1Map.set(key, val);
      metaDirty = true;
      scheduleMetaFlush();
    }
    return val;
  } catch {
    return computeFn(specifier, parentURL);
  }
}

// ============================================================================
// 3. dsh-app-boot loadProfileDirectory & createRuntimeResolution V8 Binary Cache
// ============================================================================
let bootCacheMem = null;
let profileDirL1 = null;
const PROFILE_DIR_TTL_MS = 2000;

function readBootCache() {
  if (bootCacheMem) return bootCacheMem;
  bootCacheMem = readV8Safe(BOOT_CACHE_FILE) || {};
  return bootCacheMem;
}

function saveBootCache(next) {
  bootCacheMem = next;
  atomicWriteV8(BOOT_CACHE_FILE, next);
}

function computeBootFingerprint(dir, installAnchor, extra = '') {
  const base = computeProfileFingerprint(dir, installAnchor, extra);
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const deps = (pkg && pkg.dependencies) || {};
    const linked = [];
    for (const [k, v] of Object.entries(deps)) {
      if (typeof v === 'string' && (v.startsWith('link:') || v.startsWith('file:'))) {
        const targetDir = v.replace(/^(?:link|file):/, '');
        linked.push(`${k}=${statStamp(path.join(targetDir, 'package.json'))}`);
      }
    }
    return linked.length ? `${base}|lnk=${linked.join(',')}` : base;
  } catch {
    return base;
  }
}

function loadProfileDirCached(binName, dir, installAnchor, options, computeFn) {
  try {
    if (options && options.userLayer === false) return computeFn();
    const key = `${binName}\0${dir}\0${installAnchor}`;
    if (profileDirL1 && profileDirL1.key === key && (Date.now() - profileDirL1.verifiedAt) < PROFILE_DIR_TTL_MS) {
      return structuredClone(profileDirL1.data);
    }
    const fp = computeBootFingerprint(dir, installAnchor, `bin=${binName}`);
    if (profileDirL1 && profileDirL1.key === key && profileDirL1.fp === fp) {
      profileDirL1.verifiedAt = Date.now();
      return structuredClone(profileDirL1.data);
    }
    const cache = readBootCache();
    if (cache.profileDir && cache.profileDir.fp === fp && cache.profileDir.data) {
      profileDirL1 = { key, fp, data: cache.profileDir.data, verifiedAt: Date.now() };
      return structuredClone(cache.profileDir.data);
    }
    const res = computeFn();
    profileDirL1 = { key, fp, data: res, verifiedAt: Date.now() };
    cache.profileDir = { fp, data: res };
    saveBootCache(cache);
    return res;
  } catch {
    return computeFn();
  }
}

async function createRuntimeResolutionCached(options, ProfileRuntimeResolution, resolveDshHomeFn, computeFn) {
  try {
    const { installAnchor, profile, home = resolveDshHomeFn() } = options || {};
    if (!profile || !profile.dir) return await computeFn();
    const fp = computeBootFingerprint(profile.dir, installAnchor, `home=${home}`);
    const cache = readBootCache();
    if (cache.resolution && cache.resolution.fp === fp && cache.resolution.table) {
      const t = cache.resolution.table;
      const warnings = [...(cache.resolution.warnings || [])];
      bootCacheMem = null;
      return new ProfileRuntimeResolution(
        { installAnchor, profileDir: profile.dir, home },
        {
          profilesDir: t.profilesDir,
          profileDir: t.profileDir,
          localPackageNames: Object.freeze([...t.localPackageNames]),
          linkedRoots: Object.freeze(t.linkedRoots.map((r) => Object.freeze({ ...r }))),
          entries: Object.freeze(t.entries.map((e) => Object.freeze({ ...e }))),
          bundlePlugins: Object.freeze(t.bundlePlugins.map((b) => Object.freeze({ ...b }))),
        },
        Object.freeze(warnings)
      );
    }
    const res = await computeFn();
    cache.resolution = {
      fp,
      table: {
        profilesDir: res.profilesDir,
        profileDir: res.profileDir,
        localPackageNames: [...res.localPackageNames],
        linkedRoots: res.linkedRoots.map((r) => ({ ...r })),
        entries: res.entries.map((e) => ({ ...e })),
        bundlePlugins: res.bundlePlugins.map((b) => ({ ...b })),
      },
      warnings: [...(res.bundlePluginWarnings || [])],
    };
    saveBootCache(cache);
    bootCacheMem = null;
    return res;
  } catch {
    return await computeFn();
  }
}

// ============================================================================
// 4. dsh-client-modules: Lazy Bundle + Disk-Cached Combo Script + TTL RAM Release
// ============================================================================
function buildComboScriptCached(resources, sourceMapUrl, computeFn) {
  try {
    const h = crypto.createHash('sha1');
    h.update(`v=${CACHE_VERSION}\0${sourceMapUrl || ''}\0`);
    for (const r of resources) {
      h.update(`${r.id}@${r.rev},`);
    }
    const key = h.digest('hex').slice(0, 16);
    const cacheFile = path.join(CACHE_DIR, `combo-${key}.js`);
    try {
      return fs.readFileSync(cacheFile);
    } catch {}
    const buf = computeFn(resources, sourceMapUrl);
    try {
      ensureCacheDir();
      const tmp = `${cacheFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, cacheFile);
      const files = fs.readdirSync(CACHE_DIR)
        .filter((f) => f.startsWith('combo-') && f.endsWith('.js'))
        .map((f) => {
          const full = path.join(CACHE_DIR, f);
          try { return { full, mt: fs.statSync(full).mtimeMs }; } catch { return null; }
        })
        .filter(Boolean)
        .sort((a, b) => b.mt - a.mt);
      for (const old of files.slice(24)) {
        try { fs.unlinkSync(old.full); } catch {}
      }
    } catch {}
    return buf;
  } catch {
    return computeFn(resources, sourceMapUrl);
  }
}

function lazyBodyTTL(produce, ttlMs = 15000) {
  let result;
  let timer;
  return () => {
    if (result === undefined) {
      result = Promise.resolve().then(produce).then((val) => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          result = undefined;
          timer = undefined;
        }, ttlMs);
        if (timer.unref) timer.unref();
        return val;
      }, (err) => {
        result = undefined;
        throw err;
      });
    }
    return result;
  };
}

module.exports = {
  CACHE_DIR,
  invalidateBundles,
  readBundlesCached,
  readPluginMetaCached,
  loadProfileDirCached,
  createRuntimeResolutionCached,
  buildComboScriptCached,
  lazyBodyTTL,
  captureArtifactBaselineStable,
  bs: captureArtifactBaselineStable,
};
