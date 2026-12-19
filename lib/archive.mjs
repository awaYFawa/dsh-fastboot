import { ASAR_PATCHES } from './patches.mjs';
import { raw, readRange, check, digest, fileHash, hashPair, isDigest, read } from './storage.mjs';
import path from 'node:path';

export function padSameBytes(original, replacement, id) {
  const size = Buffer.byteLength(original);
  const bytes = Buffer.from(replacement);
  check(bytes.length <= size, 'Replacement exceeds byte budget for ' + id);
  return Buffer.concat([bytes, Buffer.alloc(size - bytes.length, 0x20)]);
}

let compiled;
function compile(p) {
  const orig = Buffer.from(p.original);
  const bytes = padSameBytes(p.original, p.replacement, p.id);
  const repBytes = Buffer.byteLength(p.replacement);
  const previous = p.previous && padSameBytes(p.original, p.previous, p.id);
  return { orig, bytes, previous, info: { id: p.id, layer: 'A', file: p.file,
    origBytes: orig.length, repBytes, padBytes: orig.length - repBytes } };
}

export function scan(file, preflight = false) {
  const patches = compiled ??= ASAR_PATCHES.map(compile);
  if (!file) return { results: patches.map(p => ({ ...p.info, state: 'not-applicable' })) };
  const fd = raw.openSync(file, 'r');
  try {
    const size = raw.fstatSync(fd).size;
    const head = readRange(fd, 0, 16);
    const base = head.readUInt32LE(4) + 8;
    const length = head.readUInt32LE(12);
    check(length <= 64 * 1024 * 1024 && 16 + length <= base && base <= size, 'Invalid ASAR header');
    const json = readRange(fd, 16, length);
    const tree = JSON.parse(json);
    const files = new Map();
    function locate(name) {
      if (files.has(name)) return files.get(name);
      let node = tree;
      for (const part of name.split('/')) node = node?.files?.[part];
      if (!node || node.unpacked || node.link) return null;
      const offset = base + Number(node.offset);
      check(Number.isSafeInteger(offset) && offset >= base && Number.isSafeInteger(node.size) &&
        node.size >= 0 && node.size <= size - offset, 'Invalid ASAR extent: ' + name);
      const entry = { offset, data: readRange(fd, offset, node.size) };
      files.set(name, entry);
      return entry;
    }
    const edits = [];
    const results = patches.map(({ info, orig, bytes, previous }) => {
      const entry = locate(info.file);
      let state = 'incompatible';
      if (entry) {
        const { data, offset } = entry;
        const patched = data.indexOf(bytes);
        const at = data.indexOf(orig);
        const legacy = previous ? data.indexOf(previous) : -1;
        if (patched >= 0 && legacy < 0 && at < 0 && data.indexOf(bytes, patched + 1) < 0) state = 'patched';
        if (legacy >= 0 && at < 0 && patched < 0 && data.indexOf(previous, legacy + 1) < 0) {
          state = 'legacy-patched';
          edits.push({ offset: offset + legacy, bytes });
        }
        if (at >= 0 && legacy < 0 && patched < 0 && data.indexOf(orig, at + 1) < 0) {
          state = 'original';
          edits.push({ offset: offset + at, bytes });
        }
      }
      return { ...info, state };
    });
    if (!preflight) return { results };
    edits.sort((a, b) => a.offset - b.offset);
    for (let i = 1; i < edits.length; i++) {
      check(edits[i - 1].offset + edits[i - 1].bytes.length <= edits[i].offset, 'Overlapping ASAR patches');
    }
    const pkg = locate('package.json')?.data || Buffer.alloc(0);
    return { results, edits, build: digest(digest(json) + digest(pkg) + size) };
  } finally {
    raw.closeSync(fd);
  }
}

export const backupFor = (paths, generation) => paths.backupPath + '.' + generation;
const identity = (paths, build, original) => digest(JSON.stringify([paths.asarPath, build, original]));

export function encodeManifest(body) {
  return Buffer.from(JSON.stringify({ ...body, checksum: digest(JSON.stringify(body)) }, null, 2) + '\n');
}

export function manifestFor(paths, bytes) {
  if (!bytes) return null;
  let record;
  try { record = JSON.parse(bytes); } catch { check(false, 'Invalid backup manifest JSON'); }
  const { checksum, ...m } = record || {};
  check(m.version === 2 && digest(JSON.stringify(m)) === checksum &&
    m.asarPath === paths.asarPath && m.home === paths.dshHome &&
    [m.build, m.originalSha256, m.patchedSha256, m.runtimeSha256].every(isDigest) &&
    m.originalSha256 !== m.patchedSha256 && typeof m.active === 'boolean' &&
    m.generation === identity(paths, m.build, m.originalSha256) &&
    m.backupPath === backupFor(paths, m.generation) && Array.isArray(m.owned),
  'Invalid, legacy or foreign backup manifest. No changes made.');
  return m;
}

export function prepareArchive(paths, plan, apply, runtime) {
  const { asarPath: asar, runtimeFile, manifestFile } = paths;
  for (const file of [asar, runtimeFile, manifestFile]) plan.watch(file);
  const bytes = read(manifestFile);
  let m = manifestFor(paths, bytes);
  const installed = fileHash(runtimeFile);
  const { results, edits, build } = scan(asar, true);
  const clean = results.every(p => p.state === 'original');
  if (!m) {
    check(apply, 'Missing backup manifest', 'BACKUP_NOT_FOUND');
    check(clean, 'Unverified patched or incompatible ASAR. Cannot create an original backup.', 'ASAR_INCOMPATIBLE');
    const prefix = path.basename(paths.backupPath);
    check(installed === null && !raw.readdirSync(path.dirname(asar)).some(n => n === prefix || n.startsWith(prefix + '.')),
      'Missing manifest for existing backup or runtime');
    const [originalSha256, patchedSha256] = hashPair(asar, edits);
    const generation = identity(paths, build, originalSha256);
    const backupPath = backupFor(paths, generation);
    m = { version: 2, asarPath: asar, home: paths.dshHome, createdAt: new Date().toISOString(),
      build, generation, backupPath, originalSha256, patchedSha256, runtimeSha256: digest(runtime),
      active: false, owned: [] };
    plan.set(backupPath, null, { source: asar }, originalSha256);
  } else {
    check(build === m.build && (m.active ? results.every(p => p.state === 'patched' || p.state === 'legacy-patched') : clean),
      'ASAR build or patch state differs from manifest', 'ASAR_INCOMPATIBLE');
    check(installed === (m.active ? m.runtimeSha256 : null), 'Missing or modified Fastboot runtime');
    plan.watch(m.backupPath);
    const backup = fileHash(m.backupPath);
    check(backup !== null, 'Original backup missing. Cannot proceed.', 'BACKUP_NOT_FOUND');
    check(backup === m.originalSha256, 'Original backup SHA-256 mismatch');
    const before = m.active ? m.patchedSha256 : m.originalSha256;
    // A changed replacement also changes the expected digest of a re-applied archive.
    const upgrade = apply && edits.length && (m.active || !m.patchRevision);
    const [current, next] = upgrade ? hashPair(asar, edits) : [fileHash(asar)];
    check(current === before, 'Current ASAR SHA-256 mismatch');
    if (upgrade) {
      if (m.active) plan.set(asar, before, { source: asar, edits }, next);
      m.patchedSha256 = next;
    }
  }
  if (apply) {
    m.patchRevision = 2;
    m.runtimeSha256 = digest(runtime);
    plan.set(runtimeFile, installed, runtime, m.runtimeSha256);
    if (!m.active) plan.set(asar, m.originalSha256, { source: asar, edits }, m.patchedSha256);
  } else if (m.active) {
    plan.set(asar, m.patchedSha256, { source: m.backupPath }, m.originalSha256);
    plan.set(runtimeFile, installed, null);
  }
  m.active = apply;
  return { manifest: m, previous: bytes && digest(bytes), results };
}
