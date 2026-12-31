import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import path from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixture, put } from './fixture.mjs';
import { applyAll, clearCache, inspectStatus, revertAll, sha256File } from '../lib/engine.mjs';
import { ASAR_PATCHES, buildPluginPatches } from '../lib/patches.mjs';
import { encodeManifest, padSameBytes, scan } from '../lib/archive.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { compileCacheEnvironment, compileCacheRoot, validateUnpackedDesktop } from '../lib/launch.mjs';
import { apply as registerRoutes } from '../index.js';

const require = createRequire(import.meta.url);
function runtime() {
  const file = require.resolve('../runtime/fastboot-runtime.cjs');
  delete require.cache[file];
  const rt = require(file);
  assert.equal(rt.CACHE_DIR, resolvePaths().cacheDir);
  return rt;
}

function isolated(name, run) {
  test(name, async t => {
    const f = fixture();
    try {
      await run(f, resolvePaths(), t);
    } finally {
      delete globalThis.__dshFB;
      f.cleanup();
    }
  });
}

isolated('F5 alternating managers and profiles, equal stamps, cold disk and version changes', f => {
  const a = { dir: path.join(f.home, 'a'), installAnchor: path.join(f.home, 'missing') };
  const b = { ...a, dir: path.join(f.home, 'b') };
  const host = { profile: a };
  let rt = runtime();
  let calls = 0;
  function read(manager, name) {
    const out = rt.readBundlesCached(manager, undefined, () => {
      calls++;
      return [{ name }];
    });
    assert.deepEqual(out, [{ name }]);
  }
  for (let i = 0; i < 10; i++) {
    host.profile = a;
    read(host, 'A');
    host.profile = b;
    read(host, 'B');
  }
  assert.equal(calls, 2);
  rt = runtime();
  read(host, 'B');
  host.profile = a;
  read(host, 'A');
  assert.equal(calls, 2);
  read({ profile: a }, 'other manager');
  read({ profile: { ...a } }, 'other profile');
  read(host, 'A');
  assert.equal(calls, 4);
  assert.deepEqual(rt.readBundlesCached(host, new Set(['B']), assert.fail), []);
  a.installAnchor += '-2';
  read(host, 'new anchor');
  a.dir += '-2';
  read(host, 'new dir');
  a.version = 'v2';
  read(host, 'new version');
  host.version = 2;
  read(host, 'new host version');
  assert.equal(calls, 8);
  assert.equal(rt.readBundlesCached({}, null, () => 'uncached'), 'uncached');
});

isolated('F5 relative link/file manifests invalidate bundles, boot and parent metadata', async f => {
  const rt = runtime();
  const profile = { dir: f.profile, installAnchor: f.plugin };
  const host = { profile };
  const pkg = path.join(f.profile, 'package.json');
  put(pkg, JSON.stringify({ dependencies: { a: 'link:../a', b: 'file:../b' } }));
  const linked = name => path.resolve(f.profile, '..', name, 'package.json');
  for (const name of ['a', 'b']) put(linked(name), '{}');
  function check(value) {
    assert.equal(rt.readBundlesCached(host, null, () => [{ name: value }])[0].name, value);
    assert.equal(rt.loadProfileDirCached('dsh', f.profile, f.plugin, {}, () => value), value);
    assert.equal(rt.readPluginMetaCached('a', pathToFileURL(pkg).href, () => value), value);
  }
  check('v1');
  for (const name of ['a', 'b']) {
    put(linked(name), '{"version":"2"}');
    await delay(1050);
    check(name);
  }
  rt.invalidateBundles();
  await delay(180);
  assert.deepEqual(fs.readdirSync(rt.CACHE_DIR), []);
});

isolated('F5 original errors propagate once and uncacheable values survive', async f => {
  const rt = runtime();
  const profile = { dir: f.profile, installAnchor: f.plugin };
  for (const call of [
    fn => rt.readBundlesCached({ profile }, null, fn),
    fn => rt.readBundlesCached({}, null, fn),
    fn => rt.readPluginMetaCached('test', 'parent', fn),
    fn => rt.loadProfileDirCached('dsh', f.profile, f.plugin, {}, fn),
    fn => rt.loadProfileDirCached('dsh', f.profile, f.plugin, { userLayer: false }, fn),
    fn => rt.createRuntimeResolutionCached({ profile, home: f.home }, null, null, fn),
    fn => rt.createRuntimeResolutionCached({}, null, null, fn),
    fn => rt.buildComboScriptCached([], '', fn),
  ]) {
    let calls = 0;
    const error = new Error('source failed');
    await assert.rejects(async () => call(() => { calls++; throw error; }), e => e === error);
    assert.equal(calls, 1);
  }
  let attempts = 0;
  const value = await rt.createRuntimeResolutionCached({ profile, home: f.home }, null, null,
    async () => { attempts++; return 'uncacheable'; });
  assert.equal(value, 'uncacheable');
  assert.equal(attempts, 1);
});

const change = ASAR_PATCHES.find(p => p.id === 'plugin-manager-change-invalidate');
isolated('F5 actual change hook invalidates after fulfillment and rejection', async f => {
  const rt = globalThis.__dshFB = runtime();
  const Manager = Function('randomUUID', 'return class {' + change.replacement +
    'return operation(id,target,version);}}')(() => 'uuid');
  const host = new Manager();
  host.profile = { dir: f.profile, installAnchor: f.plugin };
  const read = name => rt.readBundlesCached(host, null, () => [{ name }])[0].name;
  for (const reject of [false, true]) {
    rt.invalidateBundles();
    const gate = Promise.withResolvers();
    let calls = 0;
    const pending = host.change((...args) => {
      calls++;
      assert.deepEqual(args, ['uuid', 't', 'v']);
      return gate.promise;
    }, {}, 'plugin', { target: 't', version: 'v' });
    assert.equal(read('during'), 'during');
    if (reject) {
      gate.reject(new Error('failed'));
      await assert.rejects(pending, /failed/);
    } else {
      gate.resolve(42);
      assert.equal(await pending, 42);
    }
    assert.equal(read('after'), 'after');
    assert.equal(calls, 1);
  }
});

isolated('F5 verified previous hook upgrades and reverts byte-for-byte', (f, paths) => {
  for (const active of [true, false]) {
    applyAll();
    const bytes = fs.readFileSync(f.asar);
    const offset = bytes.indexOf(change.replacement);
    assert.ok(offset >= 0);
    padSameBytes(change.original, change.previous, change.id).copy(bytes, offset);
    put(f.asar, bytes);
    const { checksum, patchRevision, ...m } = JSON.parse(fs.readFileSync(paths.manifestFile));
    m.patchedSha256 = sha256File(f.asar);
    put(paths.manifestFile, encodeManifest(m));
    assert.equal(inspectStatus().summary.legacyPatched, 1);
    if (!active) revertAll();
    applyAll();
    assert.equal(inspectStatus().patches.filter(p => p.state === 'patched').length, 13);
    revertAll();
    assert.deepEqual(fs.readFileSync(f.asar), f.original);
  }
});

isolated('F6 reject unknown code, extra exports and forged markers without ownership', f => {
  const patch = buildPluginPatches(f.profile).find(p => p.file === f.plugin);
  const original = fs.readFileSync(f.plugin, 'utf8');
  for (const src of [
    original + 'export const other = 1;',
    'export default 42;\n' + original,
    original + 'export { chromium as browser };',
    original + 'register();',
    "/* require('playwright-core') */",
    patch.marker + original,
    patch.transform(original) + 'export const other = true;',
  ]) {
    put(f.plugin, src);
    assert.equal(patch.transform(src), null);
    const result = applyAll([patch.id]);
    const item = result.status.pluginPatches.find(p => p.id === patch.id);
    assert.equal(item.state, 'incompatible');
    assert.match(item.reason, /chromium only/);
    assert.match(result.warnings.join(), /unsupported Playwright.*skipped/);
    assert.ok(!result.applied.some(p => p.id === patch.id));
    assert.ok(!fs.existsSync(f.plugin + '.bak-fastboot'));
    assert.equal(fs.readFileSync(f.plugin, 'utf8'), src);
    revertAll();
    assert.equal(fs.readFileSync(f.plugin, 'utf8'), src);
  }
});

isolated('F6 known ESM revision retains chromium API and loads on first use', async f => {
  const src = "import { createRequire } from 'node:module';\r\nconst require = createRequire(import.meta.url);\r\n" +
    fs.readFileSync(f.plugin, 'utf8');
  put(f.plugin, src);
  const loaded = path.join(f.dir, 'loaded');
  put(path.join(path.dirname(f.plugin), 'node_modules/playwright-core/index.js'),
    "require('node:fs').writeFileSync(" + JSON.stringify(loaded) + ", 'yes');" +
    "exports.chromium = { value: 7, launch() { return this.value; } };");
  applyAll();
  const mod = await import(pathToFileURL(f.plugin));
  assert.deepEqual(Object.keys(mod), ['chromium']);
  assert.ok(!fs.existsSync(loaded));
  assert.equal(mod.chromium.launch(), 7);
  assert.ok(fs.existsSync(loaded));
  revertAll();
  assert.equal(fs.readFileSync(f.plugin, 'utf8'), src);
});

isolated('F7 count only successful unlinks, including runtime caches and cost meter', (f, p, t) => {
  const rt = globalThis.__dshFB = runtime();
  const host = { profile: { dir: f.profile, installAnchor: f.plugin } };
  rt.readBundlesCached(host, null, () => [{ name: 'old' }]);
  const disk = path.join(p.cacheDir, 'read-bundles.v8bin');
  const bytes = fs.statSync(disk).size;
  const readOnly = path.join(p.cacheDir, 'readonly');
  put(readOnly, 'abc');
  put(p.costMeterCacheFile, '12345');
  put(path.join(p.cacheDir, 'other'), '你好');
  fs.chmodSync(readOnly, 0o444);
  // Windows/libuv may remove a read-only file, POSIX checks directory permissions.
  // Inject the denial at unlink, after a successful stat on both platforms.
  const unlink = fs.unlinkSync;
  const denied = t.mock.method(fs, 'unlinkSync', file => {
    if (file === readOnly) throw Object.assign(new Error('read-only'), { code: 'EPERM' });
    if (file === p.costMeterCacheFile) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    unlink(file);
  });
  try {
    const result = clearCache();
    assert.equal(result.ok, false);
    assert.equal(result.removedFiles, 2);
    assert.equal(result.freedBytes, bytes + 6);
    assert.deepEqual(result.failures.map(e => [e.path, e.code]), [[readOnly, 'EPERM'], [p.costMeterCacheFile, 'EBUSY']]);
    assert.equal(result.status.cache.totalBytes, 3);
    assert.equal(fs.readFileSync(p.costMeterCacheFile, 'utf8'), '12345');
    assert.ok(!fs.existsSync(disk));
  } finally {
    denied.mock.restore();
    fs.chmodSync(readOnly, 0o644);
  }
  const retry = clearCache();
  assert.equal(retry.ok, true);
  assert.equal(retry.removedFiles, 2);
  assert.equal(retry.freedBytes, 8);
  assert.deepEqual(retry.failures, []);
  assert.equal(clearCache().removedFiles, 0);
  assert.equal(rt.readBundlesCached(host, null, () => [{ name: 'new' }])[0].name, 'new');
});

isolated('F7 CLI reports partial cleanup with a held file handle and succeeds after release', (f, p) => {
  const file = path.join(p.cacheDir, 'held');
  put(file, 'held');
  put(p.costMeterCacheFile, 'ok');
  const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
  const opts = { cwd: f.dir, encoding: 'utf8', windowsHide: true, timeout: 15000 };
  let result;
  if (process.platform === 'win32') {
    const script = `$ErrorActionPreference = 'Stop'
      [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
      $handle = [IO.File]::Open($env:HELD_FILE, 'Open', 'Read', 'Read')
      try { & $env:TEST_NODE $env:TEST_CLI clear-cache } finally { $handle.Dispose() }
      exit $LASTEXITCODE`;
    result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { ...opts, env: { ...process.env, HELD_FILE: file, TEST_NODE: process.execPath, TEST_CLI: cli } });
  } else {
    // POSIX permits unlink of an open file. Inject the sharing violation in the CLI process.
    const script = `import fs from 'node:fs';
      const fd = fs.openSync(process.env.HELD_FILE, 'r');
      const unlink = fs.unlinkSync;
      fs.unlinkSync = file => {
        if (file === process.env.HELD_FILE) throw Object.assign(new Error('locked'), {code:'EBUSY'});
        unlink(file);
      };
      try { await import(${JSON.stringify(pathToFileURL(cli).href)}); } finally { fs.closeSync(fd); }`;
    result = spawnSync(process.execPath, ['--input-type=module', '-e', script, cli, 'clear-cache'],
      { ...opts, env: { ...process.env, HELD_FILE: file } });
  }
  assert.equal(result.status, 1, result.stderr);
  const failed = JSON.parse(result.stdout);
  assert.equal(failed.ok, false);
  assert.equal(failed.removedFiles, 1);
  assert.equal(failed.freedBytes, 2);
  assert.equal(failed.failures.length, 1);
  assert.equal(failed.failures[0].path, file);
  assert.match(failed.failures[0].code, /^(EBUSY|EPERM|EACCES)$/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'held');
  const retry = spawnSync(process.execPath, [cli, 'clear-cache'], opts);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(JSON.parse(retry.stdout).freedBytes, 4);
  assert.ok(!fs.existsSync(file));
});

isolated('F7 invalid paths, non-files and status errors preserve cleanup results', (f, p) => {
  process.env.DSH_ASAR_PATH = f.dir;
  assert.equal(inspectStatus().asarPath, null);
  assert.ok(inspectStatus().warnings.some(w => w.includes('DSH_ASAR_PATH')));
  assert.throws(() => applyAll(), { code: 'ASAR_NOT_FOUND' });
  process.env.DSH_ASAR_PATH = f.asar;
  put(p.cacheDir, 'not a directory');
  fs.mkdirSync(p.costMeterCacheFile, { recursive: true });
  const invalid = clearCache();
  assert.equal(invalid.ok, false);
  assert.equal(invalid.freedBytes, 0);
  assert.equal(invalid.removedFiles, 0);
  assert.deepEqual(invalid.failures.map(e => e.path), [p.cacheDir, p.costMeterCacheFile]);
  assert.equal(invalid.failures[0].code, 'ENOTDIR');
  assert.ok(invalid.status.warnings.length);
  fs.unlinkSync(p.cacheDir);
  fs.rmdirSync(p.costMeterCacheFile);
  put(p.costMeterCacheFile, 'ok');
  put(f.asar, 'broken');
  const result = clearCache();
  assert.equal(result.freedBytes, 2);
  assert.match(result.statusError, /archive/);
});

isolated('F7 denied directory listing is visible after a committed revert', (f, p, t) => {
  applyAll();
  const file = path.join(p.cacheDir, 'retained');
  put(file, 'data');
  const list = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (dir, ...args) => {
    if (dir === p.cacheDir) throw Object.assign(new Error('access denied'), { code: 'EACCES' });
    return list(dir, ...args);
  });
  const result = revertAll();
  assert.ok(result.ok);
  assert.deepEqual(fs.readFileSync(f.asar), f.original);
  assert.match(result.warnings.join(), /EACCES/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'data');
  const cleanup = clearCache();
  assert.equal(cleanup.ok, false);
  assert.equal(cleanup.failures[0].path, p.cacheDir);
  assert.equal(cleanup.freedBytes, 0);
});

isolated('F7 backup existence, manifest digest and verification are independent', (f, p) => {
  assert.equal(inspectStatus().backupExists, false);
  put(p.backupPath, 'legacy');
  const legacy = inspectStatus();
  assert.equal(legacy.backupExists, true);
  assert.equal(legacy.backupSha256, null);
  assert.equal(legacy.backupVerified, false);
  fs.unlinkSync(p.backupPath);
  const applied = applyAll().status;
  assert.equal(applied.backupVerified, true);
  assert.equal(applied.backupSha256, sha256File(applied.backupPath));
  assert.equal(inspectStatus().backupVerified, false);
  assert.equal(revertAll().status.backupVerified, true);
  put(applied.backupPath, 'broken');
  assert.equal(inspectStatus().backupVerified, false);
  assert.throws(() => applyAll(), /SHA-256 mismatch/);
  fs.unlinkSync(applied.backupPath);
  const missing = inspectStatus();
  assert.equal(missing.backupExists, false);
  assert.equal(missing.backupVerified, false);
  assert.equal(missing.backupSha256, applied.backupSha256);
  assert.ok(missing.warnings.some(w => w.includes('backup missing')));
  fs.mkdirSync(applied.backupPath);
  assert.equal(inspectStatus().backupExists, false);
  assert.match(inspectStatus().warnings.join(), /regular file/);
});

isolated('F7 repeated bad backup parses and hash read errors close every descriptor', (f, p, t) => {
  const backup = applyAll().status.backupPath;
  put(backup, Buffer.alloc(140000));
  const open = fs.openSync, close = fs.closeSync, read = fs.readSync;
  const live = new Set();
  let opened = 0;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    const fd = open(file, ...args);
    if (file === backup) { live.add(fd); opened++; }
    return fd;
  });
  t.mock.method(fs, 'closeSync', fd => {
    close(fd);
    live.delete(fd);
  });
  for (let i = 0; i < 16; i++) {
    assert.equal(inspectStatus().backupVerified, false);
    assert.throws(() => scan(backup), /Invalid ASAR/);
    assert.equal(live.size, 0);
  }
  t.mock.method(fs, 'readSync', (fd, ...args) => {
    if (live.has(fd)) throw Object.assign(new Error('read failure'), { code: 'EIO' });
    return read(fd, ...args);
  });
  for (let i = 0; i < 16; i++) {
    assert.throws(() => revertAll(), { code: 'EIO' });
    assert.equal(live.size, 0);
  }
  assert.equal(opened, 32);
});

// Drive the registered settings component with a tiny in-memory host and hook
// state. No browser, real DSH connection, or network access is involved.
function settings(fetch, lang = 'zh') {
  let section, mount, cursor, tree;
  const state = [];
  const react = {
    Component: class {},
    Fragment: 'fragment',
    createElement: (type, props, ...children) => ({ type, props, children }),
    useCallback: fn => fn,
    useEffect: fn => { mount = fn; },
    useRef: initial => state[cursor++] ??= { current: initial },
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = initial;
      return [state[index], value => { state[index] = value; }];
    },
  };
  const slots = {
    inject: (_, fn) => fn(),
    register(info, fn) {
      if (info.name === 'settings.section') section = fn().children[0].type;
    },
  };
  const ctx = {
    get: key => key === 'slots' ? slots : { lang },
    effect(fn, name) { if (name.includes('settings.section')) fn(); },
  };
  const loader = { load: ({ factory }) => factory(() => react).apply(ctx) };
  runInNewContext(fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: loader }, fetch, setTimeout, clearTimeout,
    setInterval: fn => fn(), clearInterval() {},
  });
  const render = () => { cursor = 0; tree = section(); };
  function* nodes(node) {
    if (Array.isArray(node)) {
      for (const item of node) yield* nodes(item);
    } else if (node != null) {
      yield node;
      if (node.children) yield* nodes(node.children);
    }
  }
  render();
  mount();
  return {
    async settle() { await delay(0); render(); },
    text: () => [...nodes(tree)].filter(n => typeof n === 'string').join(' '),
    button: label => [...nodes(tree)].find(n => n.type === 'button' && n.children.includes(label))?.props,
  };
}

isolated('Unpacked launcher validates the desktop layout, and cache environment is opt-in and scoped', (f, p) => {
  const exe = path.join(f.dir, 'DeepSeek Harness.exe');
  const app = path.join(f.dir, 'resources', 'app');
  put(exe, '');
  assert.throws(() => validateUnpackedDesktop('relative.exe'), /full path/);
  assert.throws(() => validateUnpackedDesktop(exe), /unpacked DSH 0.4/);
  put(path.join(app, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-desktop', version: '0.4.0-rc.1' }));
  put(path.join(app, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'index.js'), '');
  const descriptor = path.join(app, 'dsh', 'desktop-runtime.json');
  put(descriptor, JSON.stringify({ release: { version: '0.4.0-rc.1', nodeVersion: '20.0.0' } }));
  assert.throws(() => validateUnpackedDesktop(exe), /Node 24 or newer/);
  put(descriptor, JSON.stringify({ release: { version: '0.4.0-rc.1', nodeVersion: '24.22.3' } }));
  assert.equal(validateUnpackedDesktop(exe), fs.realpathSync.native(exe));
  assert.deepEqual(fs.readFileSync(f.asar), f.original);
  const dir = compileCacheRoot(p.dshHome);
  const parent = { KEEP: 'yes' };
  assert.deepEqual(compileCacheEnvironment(dir, parent), { KEEP: 'yes', NODE_COMPILE_CACHE: dir });
  assert.deepEqual(parent, { KEEP: 'yes' });
  for (const own of [{ NODE_COMPILE_CACHE: 'custom' }, { NODE_DISABLE_COMPILE_CACHE: '1' }]) {
    assert.deepEqual(compileCacheEnvironment(dir, own), own);
  }
  assert.equal(fs.existsSync(dir), false);
  assert.equal(fs.existsSync(p.manifestFile), false);
});

isolated('Windows launcher starts a fresh process with a scoped cache and forwards arguments', async (f, p, t) => {
  if (process.platform !== 'win32') return t.skip('Windows launcher');
  const exe = path.join(f.dir, 'DeepSeek Harness.exe');
  const app = path.join(f.dir, 'resources', 'app');
  const result = path.join(f.dir, 'launch-result.json');
  const script = path.join(f.dir, 'inspect-launched.cjs');
  fs.copyFileSync(process.execPath, exe);
  put(path.join(app, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-desktop', version: '0.4.0-rc.1' }));
  put(path.join(app, 'dsh', 'desktop-runtime.json'), JSON.stringify({ release: { version: '0.4.0-rc.1', nodeVersion: '24.22.3' } }));
  put(path.join(app, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'index.js'), '');
  put(script, `const fs = require('node:fs');
    const [out, ...args] = process.argv.slice(2);
    const data = { args, env: process.env.NODE_COMPILE_CACHE, active: require('node:module').getCompileCacheDir?.(),
      runAsNode: Boolean(process.env.ELECTRON_RUN_AS_NODE) };
    fs.writeFileSync(out + '.tmp', JSON.stringify(data));
    fs.renameSync(out + '.tmp', out);`);
  const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  for (const key of Object.keys(env)) {
    if (/^node_(compile_cache|disable_compile_cache|options)/i.test(key)) delete env[key];
  }
  const run = spawnSync(process.execPath, [cli, 'launch', exe, script, result, '--arg=with space'], {
    env, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).compileCache, 'managed');
  for (let i = 0; i < 100 && !fs.existsSync(result); i++) await delay(30);
  const observed = JSON.parse(fs.readFileSync(result));
  assert.deepEqual(observed.args, ['--arg=with space']);
  assert.equal(observed.env, compileCacheRoot(p.dshHome));
  if (Number(process.versions.node.split('.')[0]) >= 24) assert.ok(observed.active);
  assert.equal(observed.runAsNode, false);
  // Allow the detached child to flush Node's cache before fixture cleanup.
  const { pid } = JSON.parse(run.stdout);
  for (let i = 0; i < 100; i++) {
    try { process.kill(pid, 0); } catch (err) { if (err.code === 'ESRCH') break; throw err; }
    await delay(30);
  }
});

const response = (body, status = 200) => ({ status, ok: status < 400, json: async () => body });
isolated('DSH 0.4 unpacked app wins over stale ASAR; patch routes are blocked but cache remains manageable', async (f, p) => {
  const app = path.join(path.dirname(f.asar), 'app');
  const manifest = path.join(app, 'package.json');
  const desktopManifest = JSON.stringify({ name: '@deepseek-ai/dsh-desktop', version: '0.4.0-rc.1' });
  put(manifest, desktopManifest);
  put(path.join(p.cacheDir, 'old.v8'), 'old');
  const status = inspectStatus();
  assert.equal(status.asarPath, null);
  assert.equal(status.unpackedAppPath, fs.realpathSync.native(app));
  assert.deepEqual(status.warnings, []);
  assert.ok(status.patches.every(patch => patch.state === 'not-applicable'));
  assert.equal(status.cache.fileCount, 1);
  assert.throws(() => applyAll(), { code: 'ASAR_UNPACKED' });
  assert.throws(() => revertAll(), { code: 'ASAR_UNPACKED' });
  assert.deepEqual(fs.readFileSync(f.asar), f.original);
  assert.equal(fs.readFileSync(manifest, 'utf8'), desktopManifest);
  assert.equal(fs.existsSync(p.manifestFile), false);
  fs.unlinkSync(f.asar);
  assert.equal(inspectStatus().unpackedAppPath, status.unpackedAppPath);

  const routes = new Map();
  const web = { register(route) { assert.equal(route.auth, 'required'); routes.set(route.path, route.handler); } };
  const scope = { get: name => name === 'webServer' ? web : undefined, effect() {} };
  registerRoutes({ inject: (_, fn) => fn(scope) });
  function invoke(name, principal) {
    let code, payload;
    routes.get('/fastboot/' + name)({ method: name === 'status' ? 'GET' : 'POST', resume() {} }, {
      writeHead(value) { code = value; },
      end(body) { payload = JSON.parse(body); },
    }, principal && { principal: { kind: principal } });
    return { statusCode: code, ...payload };
  }
  assert.equal(invoke('apply', 'guest').statusCode, 403);
  assert.equal(invoke('clear-cache').statusCode, 403);
  assert.equal(invoke('status', 'owner').unpackedAppPath, status.unpackedAppPath);
  for (const op of ['apply', 'revert']) {
    const result = invoke(op, 'owner');
    assert.equal(result.statusCode, 409);
    assert.equal(result.code, 'ASAR_UNPACKED');
    assert.equal(result.ok, false);
  }
  const cleared = invoke('clear-cache', 'owner');
  assert.equal(cleared.removedFiles, 1);
  assert.equal(cleared.status.cache.fileCount, 0);
  const ui = settings(async () => response({ ok: true, ...inspectStatus() }));
  await ui.settle();
  assert.match(ui.text(), /当前 DSH 使用解包安装/);
  assert.match(ui.text(), /检测到的旧补丁/);
  assert.match(ui.text(), /旧版磁盘缓存/);
  if (process.platform === "win32") assert.match(ui.text(), /Node 编译缓存未启用/);
  assert.equal(ui.button('应用优化').disabled, true);
  assert.equal(ui.button('无损还原').disabled, true);
  assert.equal(ui.button('清理缓存').disabled, false);
  const active = settings(async () => response({ ok: true, ...inspectStatus(), nodeCompileCache: { active: true, managed: true } }));
  await active.settle();
  assert.match(active.text(), /Node 编译缓存已启用/);
});
isolated('F7 initial JSON, HTTP and network errors exit loading and retry only status', async () => {
  for (const [error, message] of [
    [() => response({ ok: false, error: 'status unavailable' }), 'status unavailable'],
    [() => response({ ok: true }), 'Invalid status JSON'],
    [() => response(null, 503), 'HTTP 503'],
    [() => ({ ok: true, json: async () => JSON.parse('{') }), 'JSON'],
    [() => Promise.reject(new Error('offline')), 'offline'],
  ]) {
    const calls = [];
    const ui = settings(async (url, opts) => {
      calls.push([url, opts.method || 'GET']);
      return calls.length === 1 ? error() : response({ ok: true, ...inspectStatus() });
    });
    await ui.settle();
    assert.match(ui.text(), /读取状态失败/);
    assert.ok(ui.text().includes(message), ui.text());
    assert.doesNotMatch(ui.text(), /正在读取状态/);
    assert.equal(ui.button('重试').disabled, false);
    await ui.button('重试').onClick();
    await ui.settle();
    assert.match(ui.text(), /未找到备份/);
    assert.doesNotMatch(ui.text(), /读取状态失败|正在读取状态/);
    assert.deepEqual(calls, Array(2).fill(['/fastboot/status', 'GET']));
  }
});

isolated('F7 panel labels manifest digest, verified action, refresh and incomplete cleanup', async (f, p) => {
  put(p.backupPath, 'legacy');
  const ui = settings(async url => {
    if (url === '/fastboot/apply') return response(applyAll());
    if (url === '/fastboot/clear-cache') return response(clearCache());
    return response({ ok: true, ...inspectStatus() });
  });
  await ui.settle();
  assert.match(ui.text(), /备份存在 未验证/);
  assert.equal(ui.button('无损还原').disabled, true);
  fs.unlinkSync(p.backupPath);
  ui.button('应用优化').onClick();
  await ui.settle();
  assert.match(ui.text(), /备份存在 本次操作已验证/);
  assert.match(ui.text(), /清单摘要 SHA-256 [a-f0-9]{64}/);
  assert.equal(ui.button('无损还原').disabled, false);
  ui.button('刷新').onClick();
  await ui.settle();
  assert.match(ui.text(), /备份存在 未验证/);
  put(p.cacheDir, 'wrong path');
  put(p.costMeterCacheFile, '123');
  ui.button('清理缓存').onClick();
  await ui.settle();
  assert.match(ui.text(), /已删除 1 个文件 \(3 B\).*ENOTDIR/);
  assert.doesNotMatch(ui.text(), /已清理磁盘缓存/);
  fs.unlinkSync(p.cacheDir);
  ui.button('重试').onClick();
  await ui.settle();
  assert.match(ui.text(), /已清理磁盘缓存/);
  assert.doesNotMatch(ui.text(), /ENOTDIR/);
});
