import fs from 'node:fs';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

// Electron's virtual archive layer must never see the live ASAR or its sidecars.
export let raw = fs;
if (process.versions.electron) raw = createRequire(import.meta.url)('original-fs');

export const digest = data => crypto.createHash('sha256').update(data).digest('hex');
export const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function check(condition, message, code = 'FASTBOOT_CONFLICT') {
  if (!condition) throw Object.assign(new Error(message), { code });
}

export function stat(file) {
  const st = raw.lstatSync(file, { throwIfNoEntry: false, bigint: true });
  check(!st || st.isFile(), 'Expected a regular file: ' + file);
  return st;
}

export function read(file) {
  return stat(file) ? raw.readFileSync(file) : null;
}

export function readRange(fd, offset, size) {
  const buf = Buffer.allocUnsafe(size);
  for (let i = 0; i < size;) {
    const n = raw.readSync(fd, buf, i, size - i, offset + i);
    check(n > 0, 'Unexpected end of archive');
    i += n;
  }
  return buf;
}

// Hash both representations in one streaming pass on first apply.
export function hashPair(file, edits = []) {
  const original = crypto.createHash('sha256');
  const patched = edits.length && crypto.createHash('sha256');
  const fd = raw.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let offset = 0;
    for (;;) {
      const n = raw.readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      const chunk = buf.subarray(0, n);
      original.update(chunk);
      if (patched) {
        for (const edit of edits) {
          const start = edit.offset - offset;
          if (start < n && start + edit.bytes.length > 0) {
            edit.bytes.copy(chunk, Math.max(0, start), Math.max(0, -start));
          }
        }
        patched.update(chunk);
      }
      offset += n;
    }
    return [original.digest('hex'), patched && patched.digest('hex')];
  } finally {
    raw.closeSync(fd);
  }
}

export function sha256File(file) {
  return hashPair(file)[0];
}

export function fileHash(file) {
  const st = stat(file);
  if (!st) return null;
  return st.size < 131072n ? digest(raw.readFileSync(file)) : sha256File(file);
}
