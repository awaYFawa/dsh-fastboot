import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { fixture, put } from './fixture.mjs';
import { applyAll, inspectStatus, revertAll, sha256File } from '../lib/engine.mjs';
import { ASAR_PATCHES } from '../lib/patches.mjs';
import { encodeManifest, padSameBytes } from '../lib/archive.mjs';
import { resolvePaths } from '../lib/paths.mjs';

const require = createRequire(import.meta.url);
function runtime() {
  const file = require.resolve('../runtime/fastboot-runtime.cjs');
  delete require.cache[file];
  const rt = require(file);
  assert.equal(rt.CACHE_DIR, resolvePaths().cacheDir);
  return rt;
}

function isolated(name, run) {
  test(name, async () => {
    const f = fixture();
    try {
      await run(f, resolvePaths());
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
