#!/usr/bin/env node
import fs from 'node:fs';
import process from 'node:process';

const CONVENTIONAL_RE =
  /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([a-z0-9._/-]+\))?(!)?: .+/;
const SYSTEM_MERGE_RE = /^Merge .+/;
const SYSTEM_REVERT_RE = /^Revert ".+"/;
const MAX_SUBJECT_LEN = 72;

function fail(subject, reasons) {
  console.error('');
  console.error('[commit-msg] REJECTED: Commit message violates Conventional Commits 1.0.0.');
  console.error(`  Subject: ${JSON.stringify(subject)}`);
  for (const r of reasons) {
    console.error(`  - ${r}`);
  }
  console.error('');
  console.error('  Required format: <type>[optional (scope)][optional !]: <description>');
  console.error('  Allowed types: feat, fix, docs, style, refactor, perf, test, build, ci, chore, revert');
  console.error('  Examples:');
  console.error('    feat(calc): add basic arithmetic helpers');
  console.error('    fix(auth): handle expired refresh token');
  console.error('    chore(repo): initialize git hooks and ignore templates');
  console.error('');
  console.error('  Policy: Do NOT bypass this hook with --no-verify. Fix the message and retry.');
  console.error('');
  process.exit(1);
}

const msgFile = process.argv[2];
if (!msgFile) {
  console.error('[commit-msg] Usage: node check-commit-msg.mjs <commit-msg-file>');
  process.exit(1);
}

let raw;
try {
  raw = fs.readFileSync(msgFile, 'utf8');
} catch (err) {
  console.error(`[commit-msg] Failed to read ${msgFile}: ${err.message}`);
  process.exit(1);
}

// Strip Git scissors section and comment lines
const scissorsIdx = raw.indexOf('# ------------------------ >8 ------------------------');
const trimmedRaw = scissorsIdx >= 0 ? raw.slice(0, scissorsIdx) : raw;
const contentLines = trimmedRaw
  .replace(/\r\n/g, '\n')
  .split('\n')
  .filter((line) => !line.startsWith('#'));

while (contentLines.length > 0 && contentLines[0].trim() === '') contentLines.shift();
while (contentLines.length > 0 && contentLines[contentLines.length - 1].trim() === '') {
  contentLines.pop();
}

if (contentLines.length === 0) {
  fail('', ['Commit message must not be empty.']);
}

const subject = contentLines[0];

if (SYSTEM_MERGE_RE.test(subject) || SYSTEM_REVERT_RE.test(subject)) {
  process.exit(0);
}

const reasons = [];
if (!CONVENTIONAL_RE.test(subject)) {
  reasons.push(
    'Subject must match: ^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\\([a-z0-9._/-]+\\))?(!)?: .+'
  );
}
if (subject.length > MAX_SUBJECT_LEN) {
  reasons.push(`Subject length is ${subject.length} chars (max ${MAX_SUBJECT_LEN}).`);
}
if (contentLines.length > 1 && contentLines[1].trim() !== '') {
  reasons.push('Body must be separated from the subject line by one blank line.');
}

if (reasons.length > 0) {
  fail(subject, reasons);
}

process.exit(0);
