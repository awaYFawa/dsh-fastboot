#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';

const MAX_FILE_BYTES = 50 * 1024 * 1024; // 50 MiB (GitHub warning threshold; 100 MiB hard limit)
const ENV_TEMPLATE_ALLOW_RE = /^\.env\.(example|template|sample)$/i;
const PUBLIC_SSH_KEY_RE = /^id_(rsa|ed25519|ecdsa|dsa).*\.pub$/i;

const SENSITIVE_NAME_RULES = [
  {
    name: 'dotenv file',
    test: (base) => base === '.env' || base.startsWith('.env.'),
  },
  {
    name: 'private key / certificate extension',
    test: (base) => /\.(pem|key|p12|pfx|jks|keystore)$/i.test(base),
  },
  {
    name: 'SSH private key',
    test: (base) => /^id_(rsa|ed25519|ecdsa|dsa)(\..+)?$/i.test(base),
  },
  {
    name: 'known credential file',
    test: (base) =>
      /^(?:\.dsh-bridge-cred\.json|\.netrc|credentials\.json|token\.json)$/i.test(base),
  },
  {
    name: 'secret or credential filename',
    test: (base) => /(?:secret|credential)/i.test(base),
  },
];

// Patterns constructed without raw literal tokens so static scanners do not false-positive on this hook itself.
const SECRET_PATTERNS = [
  {
    name: 'GitHub Token',
    regex: new RegExp('\\b(?:gh' + '[pousr]_[A-Za-z0-9_]{30,}|github_' + 'pat_[A-Za-z0-9_]{20,})\\b', 'g'),
  },
  {
    name: 'OpenAI / Anthropic API Key',
    regex: new RegExp('\\bsk-' + '(?:proj-|ant-api\\d+-)?[A-Za-z0-9_-]{20,}\\b', 'g'),
  },
  {
    name: 'AWS Access Key ID',
    regex: new RegExp('(?<![A-Z0-9])(?:AK' + 'IA|AS' + 'IA)[0-9A-Z]{16}(?![A-Z0-9])', 'g'),
  },
  {
    name: 'Google API Key',
    regex: new RegExp('\\bAI' + 'za[0-9A-Za-z_-]{35}\\b', 'g'),
  },
  {
    name: 'Private Key PEM Block',
    regex: new RegExp('-----BEGIN ' + '(?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----', 'g'),
  },
  {
    name: 'Slack Token',
    regex: new RegExp('\\bxox' + '[baprs]-[0-9A-Za-z-]{10,}\\b', 'g'),
  },
  {
    name: 'JWT Token',
    regex: new RegExp('\\beyJ' + '[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\b', 'g'),
  },
  {
    name: 'Bearer Token',
    regex: new RegExp('\\bBearer\\s+[A-Za-z0-9._~+/-]{24,}\\b', 'g'),
  },
  {
    name: 'Hardcoded Secret Assignment',
    regex: new RegExp(
      '(?:api[_-]?key|api[_-]?secret|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|secret[_-]?key|password|passwd)\\s*[:=]\\s*["\'](?!(?:your[_-]|changeme|example|placeholder|dummy|test|xxx|\\$\\{|\\{\\{))[^"\'\\s]{12,}["\']',
      'gi'
    ),
  },
];

function redact(value) {
  if (!value || value.length <= 10) return '***';
  return `${value.slice(0, 6)}***${value.slice(-4)}`;
}

function isBinaryBuffer(buf) {
  const limit = Math.min(buf.length, 8192);
  for (let i = 0; i < limit; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function checkSensitiveFileName(relPath) {
  const base = path.basename(relPath);
  if (ENV_TEMPLATE_ALLOW_RE.test(base) || PUBLIC_SSH_KEY_RE.test(base)) {
    return null;
  }
  for (const rule of SENSITIVE_NAME_RULES) {
    if (rule.test(base, relPath)) {
      return rule.name;
    }
  }
  return null;
}

function findGitleaks() {
  const direct = spawnSync('gitleaks', ['version'], { encoding: 'utf8', windowsHide: true });
  if (!direct.error && direct.status === 0) return 'gitleaks';

  const localAppData = process.env.LOCALAPPDATA || '';
  if (localAppData) {
    const linkExe = path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'gitleaks.exe');
    if (fs.existsSync(linkExe)) return linkExe;

    const pkgRoot = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
    if (fs.existsSync(pkgRoot)) {
      for (const entry of fs.readdirSync(pkgRoot)) {
        if (!entry.toLowerCase().includes('gitleaks')) continue;
        const pkgDir = path.join(pkgRoot, entry);
        const directExe = path.join(pkgDir, 'gitleaks.exe');
        if (fs.existsSync(directExe)) return directExe;
        try {
          for (const sub of fs.readdirSync(pkgDir)) {
            const nestedExe = path.join(pkgDir, sub, 'gitleaks.exe');
            if (fs.existsSync(nestedExe)) return nestedExe;
          }
        } catch {
          // ignore unreadable subdirs
        }
      }
    }
  }
  return null;
}

function runGit(args, options = {}) {
  return spawnSync('git', args, {
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
}

function getStagedFiles() {
  const res = runGit(
    ['-c', 'core.quotepath=false', 'diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR'],
    { encoding: 'utf8' }
  );
  if (res.status !== 0) {
    console.error(`[pre-commit] Failed to list staged files: ${res.stderr}`);
    process.exit(1);
  }
  return (res.stdout || '').split('\0').filter(Boolean);
}

const stagedFiles = getStagedFiles();
if (stagedFiles.length === 0) {
  process.exit(0);
}

const violations = [];

for (const filePath of stagedFiles) {
  // 1. Sensitive filename check
  const nameReason = checkSensitiveFileName(filePath);
  if (nameReason) {
    violations.push(`[Sensitive File] ${filePath} (${nameReason})`);
  }

  // 2. Large file check (>= 50 MiB) on staged blob
  const sizeRes = runGit(['cat-file', '-s', `:0:${filePath}`], { encoding: 'utf8' });
  if (sizeRes.status === 0) {
    const byteSize = Number.parseInt((sizeRes.stdout || '').trim(), 10);
    if (Number.isFinite(byteSize) && byteSize >= MAX_FILE_BYTES) {
      const mib = (byteSize / (1024 * 1024)).toFixed(2);
      violations.push(
        `[Large File >= 50 MiB] ${filePath} (${mib} MiB; use Git LFS via \`git lfs track\` or GitHub Releases; GitHub hard limit is 100 MiB)`
      );
      continue; // Avoid loading huge blob into memory for text regex scan
    }
  }

  // 3. Built-in secret content regex scan on staged blob
  const blobRes = runGit(['cat-file', '-p', `:0:${filePath}`]);
  if (blobRes.status !== 0 || !blobRes.stdout) continue;
  const buf = Buffer.isBuffer(blobRes.stdout) ? blobRes.stdout : Buffer.from(blobRes.stdout);
  if (isBinaryBuffer(buf)) continue;

  const lines = buf.toString('utf8').replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const pattern of SECRET_PATTERNS) {
      pattern.regex.lastIndex = 0;
      const match = pattern.regex.exec(line);
      if (match) {
        violations.push(
          `[Secret Match: ${pattern.name}] ${filePath}:${i + 1} (${redact(match[0])})`
        );
      }
    }
  }
}

// 4. Optional Gitleaks staged scan when installed
const gitleaksBin = findGitleaks();
if (gitleaksBin) {
  let glRes = spawnSync(gitleaksBin, ['protect', '--staged', '--no-banner', '--redact'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const combined = `${glRes.stdout || ''}\n${glRes.stderr || ''}`;
  if (glRes.status !== 0 && /unknown command/i.test(combined)) {
    glRes = spawnSync(gitleaksBin, ['git', '--pre-commit', '--staged', '--no-banner', '--redact'], {
      encoding: 'utf8',
      windowsHide: true,
    });
  }
  if (glRes.status !== 0) {
    const out = `${glRes.stdout || ''}\n${glRes.stderr || ''}`.trim();
    violations.push(`[Gitleaks] Secret detected in staged changes:\n${out}`);
  }
}

if (violations.length > 0) {
  console.error('');
  console.error('[pre-commit] REJECTED: Security / hygiene policy violation(s) found:');
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  console.error('');
  console.error('  Remediation:');
  console.error('    1. Unstage blocked file(s): git restore --staged <file> (or git rm --cached <file> on initial commit)');
  console.error('    2. Remove secrets/sensitive files or move large assets to Git LFS / Releases.');
  console.error('    3. Re-run git commit. Do NOT bypass with --no-verify or SKIP=gitleaks.');
  console.error('');
  process.exit(1);
}

process.exit(0);
