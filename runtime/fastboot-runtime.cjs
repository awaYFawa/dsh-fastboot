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
 * - Hot reads revalidate on TTL expiry or plugin manager mutation.
 */
const fs = require('node:fs');
let origFs = fs;
try { origFs = require('original-fs'); } catch {}
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { fileURLToPath } = require('node:url');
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
const CACHE_VERSION = 5;

function ensureCacheDir() {
  try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch {}
}

function resolveAsarOuter(p) {
  if (typeof p !== 'string') return null;
  const m = p.match(/^(.+?\.asar)[\\/]/i);
  return m ? m[1] : null;
}

function getAsarOuterStat(asarPath) {
  try { return origFs.statSync(asarPath); } catch { return null; }
}

function statStamp(p) {
  try {
    if (!p) return null;
    const outer = resolveAsarOuter(p);
    if (outer) {
      const oStat = getAsarOuterStat(outer);
      const iStat = fs.statSync(p);
      return oStat ? `asar:${oStat.mtimeMs}:${oStat.ctimeMs}:${oStat.size}:${iStat.size}` : `0:${iStat.size}`;
    }
    const s = fs.statSync(p);
    return `${s.mtimeMs}:${s.ctimeMs}:${s.size}`;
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

function canonical(file) {
  try { return fs.realpathSync.native(file); } catch { return path.resolve(file); }
}

const HOST = [CACHE_VERSION, DSH_HOME, canonical(process.execPath), process.versions.node,
  process.versions.electron, process.versions.v8, process.resourcesPath];

function computeProfileFingerprint(dir, anchor, extra) {
  const profile = canonical(dir);
  const pkg = path.join(profile, 'package.json');
  const parts = [HOST, profile, anchor && canonical(anchor), statStamp(anchor), extra,
    statStamp(pkg), statStamp(path.join(profile, 'compatibility.json')),
    statStamp(path.join(profile, 'cordis.patch.yml')), statStamp(path.join(DSH_HOME, 'cordis.patch.yml')),
    statStamp(path.join(profile, 'node_modules'))];
  // link: and file: paths are relative to the declaring package, never the process cwd.
  if (fs.existsSync(pkg)) {
    const { dependencies } = JSON.parse(fs.readFileSync(pkg, 'utf8'));
    for (const [name, spec] of Object.entries(dependencies || {})) {
      if (typeof spec !== 'string' || !/^(link|file):/.test(spec)) continue;
      const target = canonical(path.resolve(profile, spec.slice(5)));
      parts.push([name, target, statStamp(path.join(target, 'package.json'))]);
    }
  }
  return JSON.stringify(parts);
}

const HOT_MS = 1000;
let generation = 0;
let bundlesL1 = new WeakMap();
let lastBundle;
let profileDirL1;
// Only one manager/profile pair may hydrate a given disk entry in this process.
// Other instances can have different in-memory loader state even at identical paths.
const diskOwners = new Map();

function invalidateBundles({ memoryOnly = false } = {}) {
  generation++;
  bundlesL1 = new WeakMap();
  lastBundle = profileDirL1 = bootCacheMem = null;
  diskOwners.clear();
  metaL1Loaded = metaDirty = false;
  metaL1Map.clear();
  metaProfiles.clear();
  clearTimeout(metaFlushTimer);
  metaFlushTimer = null;
  if (!memoryOnly) {
    for (const file of [BUNDLES_CACHE_FILE, META_CACHE_FILE, BOOT_CACHE_FILE]) {
      try { fs.unlinkSync(file); } catch {}
    }
  }
}

function filterBundles(entry, only) {
  if (only == null) return entry.bundles;
  const out = [];
  for (const name of only) {
    const hit = entry.byName.get(name);
    if (hit !== undefined) out.push(hit);
  }
  return out;
}

function readBundlesCached(self, only, computeFull) {
  const profile = self?.profile;
  if (!profile?.dir || !profile.installAnchor) return computeFull(only);
  const hit = lastBundle;
  if (hit && hit.host === self && hit.profile === profile && hit.name === profile.name && hit.hostId === self.id &&
      hit.dir === profile.dir && hit.anchor === profile.installAnchor &&
      hit.version === profile.version && hit.hostVersion === self.version &&
      performance.now() < hit.until) {
    return only == null ? hit.bundles : filterBundles(hit, only);
  }
  return lookupBundles(self, profile, only, computeFull);
}

function lookupBundles(host, profile, only, computeFull) {
  const { dir, installAnchor: anchor, version, name } = profile;
  const { version: hostVersion, id: hostId } = host;
  let fp, disk, owner, entries;
  try {
    entries = bundlesL1.get(host);
    if (!entries) bundlesL1.set(host, entries = new WeakMap());
    const cached = entries.get(profile);
    if (cached && cached.hostId === hostId && cached.name === name && cached.dir === dir && cached.anchor === anchor &&
        cached.version === version && cached.hostVersion === hostVersion && performance.now() < cached.until) {
      lastBundle = cached;
      return filterBundles(cached, only);
    }
    let count = 0;
    const loader = host.ctx?.loader;
    if (typeof loader?.entries === 'function') {
      for (const _ of loader.entries()) count++;
    }
    fp = computeProfileFingerprint(dir, anchor, [hostId, hostVersion, name, version, count]);
    if (cached?.fp === fp) {
      cached.until = performance.now() + HOT_MS;
      lastBundle = cached;
      return filterBundles(cached, only);
    }
    disk = readV8Safe(BUNDLES_CACHE_FILE)?.byFp || {};
    owner = diskOwners.get(fp);
    if (!owner) {
      owner = { host: new WeakRef(host), profile: new WeakRef(profile) };
      diskOwners.set(fp, owner);
    }
    if (owner.host.deref() !== host || owner.profile.deref() !== profile) disk = null;
  } catch {
    return computeFull(only);
  }

  const fromDisk = Array.isArray(disk?.[fp]);
  const epoch = generation;
  const bundles = fromDisk ? disk[fp] : computeFull(undefined);
  if (!Array.isArray(bundles)) return bundles;
  const byName = new Map();
  for (const b of bundles) byName.set(b.name, b);
  const entry = { host, profile, dir, anchor, version, hostVersion, name, hostId, fp, bundles, byName,
    until: performance.now() + HOT_MS };
  if (generation === epoch) {
    entries.set(profile, entry);
    lastBundle = entry;
    if (disk && !fromDisk) {
      disk[fp] = bundles;
      for (const old of Object.keys(disk).slice(0, -3)) {
        delete disk[old];
        diskOwners.delete(old);
      }
      atomicWriteV8(BUNDLES_CACHE_FILE, { byFp: disk });
    }
  }
  return filterBundles(entry, only);
}

// ============================================================================
// 2. dsh-app-boot readPluginMeta(specifier, parentURL) — L1 RAM + L2 V8 Binary Disk
// ============================================================================
const metaL1Map = new Map();
let metaL1Loaded = false;
let metaDirty = false;
let metaFlushTimer = null;
const metaProfiles = new Map();

function metaFingerprint(parentURL) {
  const now = performance.now();
  const cached = metaProfiles.get(parentURL);
  if (cached && now < cached.until) return cached.fp;
  let dir = path.join(DSH_HOME, 'profiles', 'desktop');
  if (parentURL && String(parentURL).startsWith('file:')) {
    const parent = fileURLToPath(parentURL);
    const relative = path.relative(path.join(DSH_HOME, 'profiles'), parent);
    if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
      dir = path.join(DSH_HOME, 'profiles', relative.split(path.sep)[0]);
    } else {
      dir = path.dirname(parent);
    }
  }
  const fp = computeProfileFingerprint(dir, null, parentURL);
  metaProfiles.set(parentURL, { fp, until: now + HOT_MS });
  return fp;
}

function scheduleMetaFlush() {
  if (metaFlushTimer) return;
  metaFlushTimer = setTimeout(() => {
    metaFlushTimer = null;
    if (!metaDirty) return;
    metaDirty = false;
    atomicWriteV8(META_CACHE_FILE, { entries: metaL1Map });
  }, 150);
  metaFlushTimer.unref?.();
}

function readPluginMetaCached(specifier, parentURL, computeFn) {
  let key, fp;
  try {
    if (!metaL1Loaded) {
      const entries = readV8Safe(META_CACHE_FILE)?.entries;
      if (entries instanceof Map) {
        for (const [k, v] of entries) metaL1Map.set(k, v);
      }
      metaL1Loaded = true;
    }
    key = specifier + '\0' + parentURL;
    fp = metaFingerprint(parentURL);
    const hit = metaL1Map.get(key);
    if (hit?.fp === fp) return hit.value;
  } catch {
    return computeFn(specifier, parentURL);
  }
  const epoch = generation;
  const value = computeFn(specifier, parentURL);
  if (epoch === generation && value?.error === undefined) {
    metaL1Map.set(key, { fp, value });
    metaDirty = true;
    scheduleMetaFlush();
  }
  return value;
}

// ============================================================================
// 3. dsh-app-boot loadProfileDirectory & createRuntimeResolution V8 Binary Cache
// ============================================================================
let bootCacheMem = null;

function readBootCache() {
  if (bootCacheMem) return bootCacheMem;
  bootCacheMem = readV8Safe(BOOT_CACHE_FILE) || {};
  return bootCacheMem;
}

function saveBootCache(next) {
  bootCacheMem = next;
  atomicWriteV8(BOOT_CACHE_FILE, next);
}

function loadProfileDirCached(binName, dir, installAnchor, options, computeFn) {
  if (options?.userLayer === false) return computeFn();
  let fp, cache;
  const key = JSON.stringify([binName, dir, installAnchor]);
  try {
    if (profileDirL1?.key === key && performance.now() < profileDirL1.until) {
      return structuredClone(profileDirL1.data);
    }
    fp = computeProfileFingerprint(dir, installAnchor, binName);
    cache = readBootCache();
    if (cache.profileDir?.fp === fp) {
      profileDirL1 = { key, data: cache.profileDir.data, until: performance.now() + HOT_MS };
      return structuredClone(profileDirL1.data);
    }
  } catch {
    return computeFn();
  }
  const epoch = generation;
  const res = computeFn();
  try {
    if (epoch === generation) {
      const data = structuredClone(res);
      profileDirL1 = { key, data, until: performance.now() + HOT_MS };
      saveBootCache({ ...cache, profileDir: { fp, data } });
    }
  } catch {}
  return res;
}

async function createRuntimeResolutionCached(options, ProfileRuntimeResolution, resolveDshHomeFn, computeFn) {
  if (!options?.profile?.dir) return computeFn();
  let fp;
  try {
    const { installAnchor, profile, home = resolveDshHomeFn() } = options;
    fp = computeProfileFingerprint(profile.dir, installAnchor,
      [canonical(home), profile.name, profile.version, profile.skippedBundles]);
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
  } catch {
    return computeFn();
  }
  const epoch = generation;
  const res = await computeFn();
  if (epoch !== generation) return res;
  try {
    const cache = readBootCache();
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
  } catch {}
  return res;
}

// ============================================================================
// 4. dsh-client-modules: Lazy Bundle + Disk-Cached Combo Script + TTL RAM Release
// ============================================================================
function buildComboScriptCached(resources, sourceMapUrl, computeFn) {
  let cacheFile;
  try {
    const h = crypto.createHash('sha1');
    h.update(JSON.stringify(HOST));
    h.update(`v=${CACHE_VERSION}\0${sourceMapUrl || ''}\0`);
    for (const r of resources) {
      h.update(`${r.id}@${r.rev},`);
    }
    const key = h.digest('hex').slice(0, 16);
    cacheFile = path.join(CACHE_DIR, `combo-${key}.js`);
    try {
      return fs.readFileSync(cacheFile);
    } catch {}
  } catch {
    return computeFn(resources, sourceMapUrl);
  }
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
  i: invalidateBundles, // ASAR change() byte budget
  readBundlesCached,
  readPluginMetaCached,
  loadProfileDirCached,
  createRuntimeResolutionCached,
  buildComboScriptCached,
  lazyBodyTTL,
  captureArtifactBaselineStable,
  bs: captureArtifactBaselineStable,
};
