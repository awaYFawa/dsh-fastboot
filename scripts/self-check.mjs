/**
 * Self-check test for @YFawa/dsh-fastboot.
 * Verifies:
 *   1. All 13 Layer A ASAR patches have replacement byte length <= original byte length.
 *   2. Runtime module exports all required hooks.
 *   3. Cross-platform path resolver returns well-formed paths without throwing.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fixture } from './fixture.mjs';
import { ASAR_PATCHES, FB_RT } from '../lib/patches.mjs';
import { padSameBytes } from '../lib/engine.mjs';
import { resolvePaths } from '../lib/paths.mjs';

const isolated = fixture();
process.once('exit', isolated.cleanup);

const require = createRequire(import.meta.url);
const rt = require('../runtime/fastboot-runtime.cjs');

assert.equal(ASAR_PATCHES.length, 13, 'Expected 13 Layer A ASAR patches');
assert.ok(FB_RT.includes('storages/.fastboot/rt.cjs'), 'FB_RT must resolve universal runtime path');

for (const p of ASAR_PATCHES) {
  const origLen = Buffer.byteLength(p.original, 'utf8');
  const repLen = Buffer.byteLength(p.replacement, 'utf8');
  assert.ok(repLen <= origLen, `Patch ${p.id} exceeds byte budget (${repLen} > ${origLen})`);
  const padded = padSameBytes(p.original, p.replacement, p.id);
  assert.equal(padded.length, origLen, `Padded buffer mismatch for ${p.id}`);
}

for (const fn of [
  'invalidateBundles',
  'readBundlesCached',
  'readPluginMetaCached',
  'loadProfileDirCached',
  'createRuntimeResolutionCached',
  'buildComboScriptCached',
  'lazyBodyTTL',
  'captureArtifactBaselineStable',
  'bs',
]) {
  assert.equal(typeof rt[fn], 'function', `Missing runtime export: ${fn}`);
}

const paths = resolvePaths();
assert.ok(typeof paths.dshHome === 'string' && paths.dshHome.length > 0, 'dshHome resolved');

const hostSrc = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
assert.ok(hostSrc.includes("auth: 'required'"), 'Host routes must declare auth: required');
assert.ok(hostSrc.includes('requestRejection') && hostSrc.includes('.admit('), 'Host routes must enforce connection admission');
assert.ok(hostSrc.includes('route admission unavailable'), 'Host routes must fail closed when admission is unavailable');

console.log(`self-check OK: ${ASAR_PATCHES.length} ASAR patches verified, runtime exports OK, route admission OK.`);
