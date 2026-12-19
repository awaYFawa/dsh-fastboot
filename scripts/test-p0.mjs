import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { archive, fixture, put } from './fixture.mjs';
import { applyAll, revertAll, inspectStatus, sha256File } from '../lib/engine.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { apply as register } from '../index.js';

let count = 0;
function test(name, fn) {
  const f = fixture();
  try {
    fn(f, resolvePaths());
    console.log('PASS', ++count, name);
  } finally {
    f.cleanup();
  }
}
const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const child = (...args) => spawnSync(process.execPath, args, {
  encoding: 'utf8', windowsHide: true, timeout: 15000,
});

function files(f) {
  return Object.fromEntries(fs.readdirSync(f.dir, { recursive: true })
    .filter(name => fs.statSync(path.join(f.dir, name)).isFile())
    .map(name => [name, sha256File(path.join(f.dir, name))]));
}

function intercept(method, handler, run) {
  const original = fs[method];
  fs[method] = (...args) => handler(original, ...args);
  try { return run(); } finally { fs[method] = original; }
}

function rejectBoth(f) {
  const before = files(f);
  for (const action of [applyAll, revertAll]) {
    assert.throws(() => action(), e => Boolean(e.message));
    assert.deepEqual(files(f), before);
  }
}

test('F1 round trip, generation, repeat apply and revert', (f, p) => {
  const before = files(f);
  const first = applyAll().status;
  assert.equal(first.patches.filter(x => x.state === 'patched').length, 13);
  const m = JSON.parse(fs.readFileSync(p.manifestFile));
  assert.ok(first.backupPath.endsWith(m.generation));
  assert.equal(m.originalSha256, sha256File(first.backupPath));
  assert.equal(m.patchedSha256, sha256File(f.asar));
  assert.notEqual(m.originalSha256, m.patchedSha256);
  assert.equal(m.runtimeSha256, sha256File(p.runtimeFile));
  assert.equal(m.owned.length, 2);
  const after = files(f);
  applyAll();
  assert.deepEqual(files(f), after);
  assert.equal(revertAll().restoredSha256, m.originalSha256);
  revertAll();
  const restored = files(f);
  for (const [name, hash] of Object.entries(before)) assert.equal(restored[name], hash);
  assert.ok(!fs.existsSync(p.runtimeFile));
  assert.equal(inspectStatus().summary.patched, 0);
});

for (const [name, damage] of [
  ['broken backup', (f, p, b) => put(b, 'broken')],
  ['foreign backup', (f, p, b) => put(b, archive('v2.0'))],
  ['new build same layout', f => put(f.asar, archive('v2.0'))],
  ['current archive changed', f => {
    const data = fs.readFileSync(f.asar);
    data[data.length - 1] ^= 1;
    put(f.asar, data);
  }],
  ['missing manifest', (f, p) => fs.unlinkSync(p.manifestFile)],
  ['invalid manifest', (f, p) => put(p.manifestFile, '{')],
  ['altered manifest', (f, p) => {
    const m = JSON.parse(fs.readFileSync(p.manifestFile));
    m.originalSha256 = m.patchedSha256;
    put(p.manifestFile, JSON.stringify(m));
  }],
  ['missing runtime', (f, p) => fs.unlinkSync(p.runtimeFile)],
  ['changed runtime', (f, p) => put(p.runtimeFile, 'edited')],
  ['foreign installation', f => {
    const other = path.join(f.dir, 'elsewhere', 'app.asar');
    put(other, fs.readFileSync(f.asar));
    process.env.DSH_ASAR_PATH = other;
  }],
  ['F2 missing original', (f, p, b) => fs.unlinkSync(b)],
  ['F2 patched archive only', (f, p, b) => {
    for (const file of [b, p.manifestFile, p.runtimeFile]) fs.unlinkSync(file);
  }],
]) {
  test('F1/F2 refuse ' + name, (f, p) => {
    const b = applyAll().status.backupPath;
    damage(f, p, b);
    rejectBoth(f);
  });
}

test('F1 orphan backup after revert', (f, p) => {
  applyAll();
  revertAll();
  fs.unlinkSync(p.manifestFile);
  rejectBoth(f);
});

test('F1 corrupt first backup during copy', f => {
  const before = files(f);
  intercept('copyFileSync', (copy, src, dest, flags) => {
    copy(src, dest, flags);
    if (dest.includes('.bak-orig')) put(dest, 'bad copy');
  }, () => assert.throws(() => applyAll(), /Staged SHA-256/));
  assert.deepEqual(files(f), before);
});

test('F1 invalid explicit path does not probe other installations', f => {
  process.env.DSH_ASAR_PATH = path.join(f.dir, 'missing');
  assert.throws(() => applyAll(), { code: 'ASAR_NOT_FOUND' });
});

for (const text of ['\ufeff  export BILLION_CONTEXT_NODE = custom\r\n\r\n ', 'BILLION_CONTEXT_NODE=custom\r\nKEEP=1\r\n']) {
  test('F3 user variable preserved ' + (text.startsWith('B') ? 'CRLF' : 'BOM/export'), f => {
    put(f.env, text);
    assert.ok(applyAll().warnings.some(w => w.includes('not owned')));
    assert.equal(fs.readFileSync(f.env, 'utf8'), text);
    revertAll();
    assert.equal(fs.readFileSync(f.env, 'utf8'), text);
  });
}

test('F3 no applicable env plugin', f => {
  fs.rmdirSync(path.join(f.profile, 'node_modules', 'billion-context'));
  const text = ' BILLION_CONTEXT_NODE=custom\r\nKEEP=1\r\n';
  put(f.env, text);
  applyAll();
  revertAll();
  assert.equal(fs.readFileSync(f.env, 'utf8'), text);
});

test('F3 absent, empty, whitespace, CRLF and no final newline', f => {
  for (const text of [null, '', '   ', '\ufeff#x\r\n   ', '\n  \n']) {
    if (text === null) fs.unlinkSync(f.env);
    else put(f.env, text);
    applyAll();
    assert.ok(fs.readFileSync(f.env, 'utf8').startsWith(text ?? '# dsh-fastboot'));
    revertAll();
    assert.equal(fs.existsSync(f.env) ? fs.readFileSync(f.env, 'utf8') : null, text);
  }
});

test('F3 changed env and upgraded plugin preserved with warnings', f => {
  applyAll();
  const custom = 'KEEP=2\r\nBILLION_CONTEXT_NODE=edited\r\n';
  const upgraded = "export const chromium = require('playwright-core').chromium; // v2";
  put(f.env, custom);
  put(f.plugin, upgraded);
  for (const action of [applyAll, revertAll, applyAll, revertAll]) {
    assert.equal(action().warnings.filter(w => w.includes('conflict')).length, 2);
    assert.equal(fs.readFileSync(f.env, 'utf8'), custom);
    assert.equal(fs.readFileSync(f.plugin, 'utf8'), upgraded);
  }
});

test('F3 unknown and corrupted third-party backups skipped', f => {
  const backup = f.plugin + '.bak-fastboot';
  const source = sha256File(f.plugin);
  put(backup, 'legacy');
  assert.ok(applyAll().warnings.length);
  revertAll();
  assert.equal(sha256File(f.plugin), source);
  fs.unlinkSync(backup);
  applyAll();
  const patched = sha256File(f.plugin);
  put(backup, 'changed');
  assert.ok(revertAll().warnings.length);
  assert.equal(sha256File(f.plugin), patched);
});

function host(action, headers = {}) {
  const routes = {};
  const scope = { get: () => ({ register(r) { routes[r.path] = r; } }), effect() {} };
  register({ inject(_, fn) { fn(scope); } });
  let response;
  routes['/fastboot/' + action].handler({ method: 'POST', headers, resume() {} },
    { writeHead() {}, end(body) { response = JSON.parse(body); } }, { principal: { kind: 'owner' } });
  return response;
}

test('F3 CLI and Host selection', f => {
  const env = sha256File(f.env);
  const plugin = sha256File(f.plugin);
  const run = child(cli, 'apply', '--only-b=env-billion-context-node');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(sha256File(f.plugin), plugin);
  assert.notEqual(sha256File(f.env), env);
  assert.ok(host('revert', { 'x-fastboot-layer-b': 'none' }).ok);
  assert.notEqual(sha256File(f.env), env);
  assert.ok(host('revert').ok);
  assert.equal(sha256File(f.env), env);
});

test('F4 Host holds lock against concurrent CLI with separate home', f => {
  let raced = false;
  intercept('copyFileSync', (copy, ...args) => {
    if (!raced) {
      raced = true;
      process.env.DSH_HOME = path.join(f.dir, 'second');
      const res = child(cli, 'apply');
      process.env.DSH_HOME = f.home;
      assert.equal(res.status, 1);
      assert.match(res.stderr, /in progress/);
    }
    return copy(...args);
  }, () => assert.ok(host('apply').ok));
  assert.ok(raced);
  assert.equal(child(cli, 'revert').status, 0);
});

for (const action of ['apply', 'revert']) {
  const publications = action === 'apply' ? 7 : 6;
  for (let stop = 1; stop <= publications; stop++) {
    test('F4 ' + action + ' crash after publication #' + stop + ', restart and recover', f => {
      if (action === 'revert') applyAll();
      const before = files(f);
      const run = child('--input-type=module', '-e', `
        import fs from 'node:fs';
        let n = 0;
        const published = () => { if (++n === ${stop}) process.exit(77); };
        const rename = fs.renameSync;
        const unlink = fs.unlinkSync;
        fs.renameSync = (from, to) => {
          rename(from, to);
          if (from.endsWith('.new')) published();
        };
        fs.unlinkSync = file => {
          unlink(file);
          if (file.endsWith('rt.cjs') || file.endsWith('.bak-fastboot')) published();
        };
        process.argv[2] = '${action}';
        await import('${new URL('../cli.mjs', import.meta.url).href}');
      `);
      assert.equal(run.status, 77, run.stderr);
      const pending = files(f);
      assert.ok(inspectStatus().warnings.length);
      assert.deepEqual(files(f), pending);
      const retry = child(cli, action);
      assert.match(retry.stderr, /rolled back/);
      assert.deepEqual(files(f), before);
      assert.equal(child(cli, action).status, 0);
    });
  }
}

test('F4 edit during publication preserves user bytes and undoes earlier changes', f => {
  const original = files(f);
  const edited = 'KEEP=user-edited-during-apply\r\n';
  intercept('renameSync', (rename, src, dest) => {
    rename(src, dest);
    if (dest === f.asar) put(f.env, edited);
  }, () => assert.throws(() => applyAll(), /changed during preflight/));
  assert.equal(fs.readFileSync(f.env, 'utf8'), edited);
  original[path.relative(f.dir, f.env)] = sha256File(f.env);
  assert.deepEqual(files(f), original);
});

test('F4 damaged recovery journal refuses writes', f => {
  put(f.asar + '.fastboot-journal', '{"body":{},"checksum":"bad"}');
  rejectBoth(f);
});

test('F4 post-commit cleanup retries without undoing committed files', f => {
  let failed = false;
  intercept('unlinkSync', (unlink, file) => {
    if (file.endsWith('.old') && !failed) {
      failed = true;
      throw new Error('Injected cleanup failure');
    }
    return unlink(file);
  }, () => assert.match(applyAll().warnings.join(), /Cleanup pending/));
  const patched = sha256File(f.asar);
  assert.ok(fs.existsSync(f.asar + '.fastboot-journal.done'));
  applyAll();
  assert.equal(sha256File(f.asar), patched);
  assert.ok(!fs.existsSync(f.asar + '.fastboot-journal.done'));
  revertAll();
});

test('F4 no hard links, fallback verified copies', f => {
  intercept('linkSync', () => { throw Object.assign(new Error(), { code: 'ENOTSUP' }); }, () => {
    applyAll();
    revertAll();
  });
  assert.ok(fs.readFileSync(f.asar).equals(f.original));
});

// Enumerate the actual fs calls up to and including the durable commit point.
// Each iteration gets a fresh installation. No production fault switches.
function inject(action, nth) {
  const f = fixture();
  try {
    if (action === revertAll) applyAll();
    const before = files(f);
    const trace = [];
    let committed = false;
    const methods = ['openSync', 'writeFileSync', 'writeSync', 'fsyncSync', 'copyFileSync',
      'linkSync', 'renameSync', 'unlinkSync'];
    const run = i => i === methods.length ? action() : intercept(methods[i], (original, ...args) => {
      const method = methods[i];
      if (!committed && !(method === 'openSync' && args[1] === 'r') &&
          !(method === 'unlinkSync' && !fs.existsSync(args[0]))) {
        trace.push(method);
        if (trace.length === nth) throw new Error('Injected #' + nth + ' ' + method);
      }
      const out = original(...args);
      if (method === 'renameSync' && args[1].endsWith('.done')) committed = true;
      return out;
    }, () => run(i + 1));
    if (!nth) {
      run(0);
      assert.ok(committed);
      return trace;
    }
    assert.throws(() => run(0), /Injected/);
    assert.deepEqual(files(f), before, 'failure #' + nth + ' ' + trace[nth - 1]);
  } finally {
    f.cleanup();
  }
}

for (const action of [applyAll, revertAll]) {
  const trace = inject(action, 0);
  for (let i = 1; i <= trace.length; i++) inject(action, i);
  count += trace.length;
  console.log('PASS F4', action.name, 'rollback #1..' + trace.length,
    JSON.stringify(Object.fromEntries([...new Set(trace)].map(m => [m, trace.filter(x => x === m).length]))));
}
console.log('P0 PASS', count, 'failed=0 skipped=0');
