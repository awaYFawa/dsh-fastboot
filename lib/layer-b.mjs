import path from 'node:path';
import { buildPluginPatches } from './patches.mjs';
import { raw, check, digest, read, isDigest } from './storage.mjs';

const envId = 'env-billion-context-node';
export function definitions(paths) {
  return [{ id: envId, file: paths.dshEnvPath }, ...buildPluginPatches(paths.profileDir)];
}

export function destinations(paths) {
  return definitions(paths).flatMap(p => p.id === envId ? [p.file] : [p.file, p.file + '.bak-fastboot']);
}

function inspect(paths, p, data) {
  const text = data?.toString('utf8') ?? '';
  if (data && (!Buffer.from(text).equals(data) || text.includes('\0'))) return { state: 'incompatible' };
  if (p.id === envId) {
    if (!raw.existsSync(path.join(paths.profileDir, 'node_modules', 'billion-context')) ||
        !raw.existsSync(paths.billionNodeCandidate)) return { state: 'not-applicable' };
    const expectedLine = 'BILLION_CONTEXT_NODE=' + paths.billionNodeCandidate;
    if (/^\s*(?:export\s+)?BILLION_CONTEXT_NODE\s*(?:=|:\s)/im.test(text)) {
      return { state: 'patched', expectedLine };
    }
    const eol = text.match(/\r\n|\r|\n/)?.[0] ?? '\n';
    const sep = data === null ? '# dsh-fastboot managed' + eol : text && !/[\r\n]$/.test(text) ? eol : '';
    return { state: 'original', expectedLine, next: Buffer.from(text + sep + expectedLine + eol) };
  }
  if (data === null) return { state: 'not-applicable' };
  if (p.isPatched ? p.isPatched(text) : text.includes(p.marker)) return { state: 'patched' };
  const next = p.transform(text);
  return next === null ? { state: 'incompatible' } : { state: 'original', next: Buffer.from(next) };
}

export function inspectPlugins(paths) {
  return definitions(paths).map(p => {
    const { state, expectedLine } = inspect(paths, p, read(p.file));
    return { ...(state === 'incompatible' && p.incompatibleReason && { reason: p.incompatibleReason }),
      id: p.id, layer: 'B', file: p.file, state, expectedLine,
      backupExists: p.id !== envId && raw.existsSync(p.file + '.bak-fastboot') };
  });
}

// Selection is an allowlist. Omission retains the original "all applicable" API.
export function preparePlugins(paths, plan, manifest, apply, only, warnings, applied) {
  const defs = definitions(paths);
  const known = id => defs.some(p => p.id === id);
  check(only === undefined || (Array.isArray(only) && only.every(known)), 'Unknown Layer B selection');
  const owned = new Map();
  for (const item of manifest.owned) {
    check(known(item.id) && !owned.has(item.id) && isDigest(item.after) &&
      (isDigest(item.before) || (item.id === envId && item.before === null)) &&
      (item.id !== envId || (Number.isSafeInteger(item.length) && item.length >= 0)), 'Invalid ownership record');
    owned.set(item.id, item);
  }
  for (const p of defs) {
    if (only && !only.includes(p.id)) continue;
    const record = owned.get(p.id);
    if (!apply && !record) continue;
    const env = p.id === envId;
    const backup = p.file + '.bak-fastboot';
    const warn = reason => warnings.push(p.id + ': ' + reason + ', skipped (' + p.file + ')');
    plan.watch(p.file);
    const data = read(p.file);
    const hash = data && digest(data);
    if (record) {
      if (hash !== record.after) {
        warn('conflict: file changed or removed');
        continue;
      }
      if (!env) plan.watch(backup);
      const original = env ? (record.before === null ? null : data.subarray(0, record.length)) : read(backup);
      if ((original && digest(original)) !== record.before) {
        warn('conflict: original bytes missing or changed');
        continue;
      }
      if (!apply) {
        plan.set(p.file, hash, original, record.before);
        if (!env) plan.set(backup, record.before, null);
        owned.delete(p.id);
      } else {
        applied.push({ id: p.id, action: 'already-patched' });
      }
      continue;
    }
    const { state, next } = inspect(paths, p, data);
    if (state === 'not-applicable') continue;
    if (state !== 'original') {
      warn(state === 'patched' ? 'existing setting or patch is not owned' : p.incompatibleReason || 'incompatible file');
      continue;
    }
    if (!env) {
      plan.watch(backup);
      if (raw.existsSync(backup)) {
        warn('conflict: unowned backup');
        continue;
      }
      plan.set(backup, null, data, hash);
    }
    const after = digest(next);
    plan.set(p.file, hash, next, after);
    // Never persist the contents of .env in the manifest.
    owned.set(p.id, { id: p.id, before: hash, after, ...(env && { length: data?.length ?? 0 }) });
    applied.push({ id: p.id, action: 'patched' });
  }
  manifest.owned = [...owned.values()];
}
