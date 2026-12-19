import assert from 'node:assert/strict';
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { fixture } from './fixture.mjs';
import { applyAll, inspectStatus, revertAll } from '../lib/engine.mjs';

const f = fixture(4 * 1024 * 1024);
try {
  const { default: rt } = await import('../runtime/fastboot-runtime.cjs');
  const host = { profile: { dir: f.profile, installAnchor: f.plugin } };
  const samples = {};
  function measure(name, fn, i, count = 1) {
    const start = performance.now();
    const result = fn();
    const elapsed = (performance.now() - start) / count;
    if (i >= 0) (samples[name] ??= []).push(elapsed);
    return result;
  }
  console.log(process.version, process.platform, f.original.length, 'bytes, 5 warmups + 50 rounds');
  for (let i = -5; i < 50; i++) {
    const result = measure('apply', applyAll, i);
    assert.equal(result.status.patches.filter(p => p.state === 'patched').length, 13);
    measure('repeat apply', applyAll, i);
    for (let j = 0; j < 5; j++) measure('status', inspectStatus, i);
    const compute = () => [{ name: 'demo' }];
    rt.readBundlesCached(host, undefined, compute);
    let hits = 0;
    measure('runtime L1', () => {
      for (let j = 0; j < 100000; j++) hits += rt.readBundlesCached(host, undefined, compute).length;
    }, i, 100000);
    assert.equal(hits, 100000);
    measure('revert', revertAll, i);
    assert.ok(fs.readFileSync(f.asar).equals(f.original));
    // Keep both implementations on identical input despite legacy newline trimming.
    fs.writeFileSync(f.env, '  # local\r\nKEEP=1  ');
  }
  for (const [name, values] of Object.entries(samples)) {
    values.sort((a, b) => a - b);
    const q = p => (values[Math.ceil(values.length * p) - 1] * (name === 'runtime L1' ? 1e6 : 1)).toFixed(3);
    console.log(name, 'n=' + values.length, 'p50=' + q(.5), 'p95=' + q(.95), name === 'runtime L1' ? 'ns/op' : 'ms');
  }
} finally {
  f.cleanup();
}
