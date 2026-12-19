import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { raw, check, digest, isDigest, fileHash, stat, read } from './storage.mjs';

function remove(file) {
  try { raw.unlinkSync(file); } catch (err) { if (err.code !== 'ENOENT') throw err; }
}

// Publish before listing. Two simultaneous contenders may both back off, but
// cannot both enter. Unique names prevent a stale reaper deleting a new lock.
function withLock(dir, fn) {
  raw.mkdirSync(dir, { recursive: true });
  const token = process.pid + '-' + randomUUID();
  const mine = path.join(dir, token);
  raw.mkdirSync(mine);
  try {
    for (const name of raw.readdirSync(dir)) {
      if (name === token) continue;
      const pid = /^(\d+)-[a-f0-9-]{36}$/.exec(name)?.[1];
      if (pid) {
        try {
          process.kill(Number(pid), 0); // existence probe only
        } catch (e) {
          if (e.code === 'ESRCH') {
            try { raw.rmdirSync(path.join(dir, name)); } catch {}
            continue;
          }
        }
      }
      check(false, 'Fastboot operation in progress. Retry later.', 'FASTBOOT_BUSY');
    }
    return fn();
  } finally {
    raw.rmdirSync(mine);
  }
}

function syncDirs(files) {
  if (process.platform === 'win32') return;
  for (const dir of new Set(files.map(f => path.dirname(f)))) {
    const fd = raw.openSync(dir, 'r');
    try { raw.fsyncSync(fd); } finally { raw.closeSync(fd); }
  }
}

function stage(file, data, mode = 0o600) {
  const copy = data.source !== undefined;
  if (copy) raw.copyFileSync(data.source, file, raw.constants.COPYFILE_EXCL);
  const fd = raw.openSync(file, copy ? 'r+' : 'wx', mode);
  try {
    if (copy) {
      for (const { bytes, offset } of data.edits || []) {
        check(raw.writeSync(fd, bytes, 0, bytes.length, offset) === bytes.length, 'Short patch write');
      }
    } else {
      raw.writeFileSync(fd, data);
    }
    raw.fsyncSync(fd);
  } finally {
    raw.closeSync(fd);
  }
}

const journalPath = paths => paths.asarPath + '.fastboot-journal';
const side = (entry, id, kind) => entry.file + '.fb-' + id + '.' + kind;

function cleanup(entries, id, committed = false) {
  for (const e of entries) {
    if (!committed && e.after !== null) remove(side(e, id, 'new'));
    if (e.before !== null) remove(side(e, id, 'old'));
  }
}

function rollback(entries, id) {
  const undo = [];
  for (const e of entries) {
    const current = fileHash(e.file);
    if (current === e.before) continue;
    check(current === e.after, 'Recovery conflict, file changed: ' + e.file);
    if (e.before !== null) {
      check(fileHash(side(e, id, 'old')) === e.before, 'Missing or damaged recovery copy: ' + e.file);
    }
    undo.push(e);
  }
  for (const e of undo.reverse()) {
    if (e.before === null) remove(e.file);
    else raw.renameSync(side(e, id, 'old'), e.file);
    check(fileHash(e.file) === e.before, 'Rollback verification failed: ' + e.file);
  }
  syncDirs(undo.map(e => e.file));
}

// Only accept destinations derived from the current installation and catalog.
// A completed journal permits cleanup only, never an undo.
function recover(paths, allowed, done) {
  const journal = journalPath(paths) + (done ? '.done' : '');
  const bytes = read(journal);
  if (!bytes) return false;
  const { body, checksum } = JSON.parse(bytes);
  check(digest(JSON.stringify(body)) === checksum, 'Corrupt transaction journal');
  const { id, entries, generation } = body;
  check(body.version === 1 && body.asar === paths.asarPath && body.home === paths.dshHome &&
    /^[a-f0-9-]{36}$/.test(id) && isDigest(generation) && Array.isArray(entries), 'Wrong transaction journal');
  const targets = new Set(allowed(generation));
  for (const e of entries) {
    check(targets.delete(e.file) && [e.before, e.after].every(h => h === null || isDigest(h)),
      'Invalid transaction target');
  }
  if (!done) rollback(entries, id);
  cleanup(entries, id, done);
  remove(journal);
  syncDirs([journal]);
  return true;
}

export function exclusive(paths, allowed, fn) {
  return withLock(paths.asarPath + '.fastboot-lock', () =>
    withLock(path.join(paths.runtimeDir, 'lock'), () => {
      recover(paths, allowed, true);
      if (recover(paths, allowed, false)) {
        check(false, 'Interrupted transaction rolled back. Review status and retry.', 'FASTBOOT_RECOVERED');
      }
      return fn();
    }));
}

function stamp(file) {
  const s = stat(file);
  return s ? [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('/') : null;
}

// Watch inputs even when they aren't written, e.g. the backup during revert.
export class Plan {
  inputs = new Map();
  changes = [];

  watch(file) {
    if (!this.inputs.has(file)) this.inputs.set(file, stamp(file));
  }

  verify(file) {
    check(this.inputs.get(file) === stamp(file), 'File changed during preflight: ' + file);
  }

  set(file, before, data, after = data === null ? null : digest(data)) {
    this.watch(file);
    if (before !== after) this.changes.push({ file, before, data, after });
  }

  commit(paths, generation) {
    const id = randomUUID();
    const entries = this.changes.map(({ file, before, after }) => ({ file, before, after }));
    if (!entries.length) {
      for (const file of this.inputs.keys()) this.verify(file);
      return;
    }
    const journal = journalPath(paths);
    const temp = journal + '.tmp';
    const body = { version: 1, asar: paths.asarPath, home: paths.dshHome, generation, id, entries };
    const bytes = Buffer.from(JSON.stringify({ body, checksum: digest(JSON.stringify(body)) }));
    // A crash before publishing this record cannot have changed any live file.
    remove(temp);
    try {
      stage(temp, bytes);
      check(raw.readFileSync(temp).equals(bytes), 'Journal verification failed');
      raw.renameSync(temp, journal);
    } catch (err) {
      remove(temp);
      throw err;
    }

    const published = [];
    const staged = new Map();
    try {
      syncDirs([journal]);
      for (const e of this.changes) {
        this.verify(e.file);
        const old = side(e, id, 'old');
        const next = side(e, id, 'new');
        const mode = stat(e.file)?.mode;
        if (e.before !== null) {
          try {
            raw.linkSync(e.file, old);
            // Creating a hard link updates ctime.
            const linked = stamp(e.file);
            const stable = key => key?.slice(0, key.lastIndexOf('/'));
            check(stable(this.inputs.get(e.file)) === stable(linked), 'File changed while linking: ' + e.file);
            this.inputs.set(e.file, linked);
          } catch (err) {
            if (!['EPERM', 'ENOTSUP', 'EXDEV', 'EOPNOTSUPP'].includes(err.code)) throw err;
            stage(old, { source: e.file });
            check(fileHash(old) === e.before, 'Invalid rollback copy: ' + e.file);
          }
        }
        if (e.data !== null) {
          stage(next, e.data, mode && Number(mode & 0o777n));
          staged.set(e.file, stamp(next));
          check(fileHash(next) === e.after, 'Staged SHA-256 mismatch: ' + e.file);
        }
      }
      syncDirs(entries.map(e => e.file));
      for (const file of this.inputs.keys()) this.verify(file);
      for (const e of entries) {
        this.verify(e.file);
        if (e.after === null) raw.unlinkSync(e.file);
        else {
          const next = side(e, id, 'new');
          check(stamp(next) === staged.get(e.file), 'Stage changed: ' + e.file);
          raw.renameSync(next, e.file);
        }
        published.push(e);
        check(fileHash(e.file) === e.after, 'Published SHA-256 mismatch: ' + e.file);
      }
      syncDirs(entries.map(e => e.file));
      raw.renameSync(journal, journal + '.done');
    } catch (err) {
      if (published.length) rollback(published, id);
      cleanup(entries, id);
      remove(journal);
      syncDirs([journal]);
      throw err;
    }

    // After the commit point a cleanup failure is retried on the next operation.
    try {
      syncDirs([journal]);
      cleanup(entries, id, true);
      remove(journal + '.done');
    } catch (err) {
      return 'Committed. Cleanup pending: ' + err.message;
    }
  }
}
