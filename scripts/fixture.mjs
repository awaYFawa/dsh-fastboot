import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ASAR_PATCHES, buildPluginPatches } from '../lib/patches.mjs';

export function put(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

export function archive(build = 'demo', padding = 0) {
  const files = new Map([['package.json', JSON.stringify({ version: build })]]);
  for (const p of ASAR_PATCHES) files.set(p.file, (files.get(p.file) || '') + p.original + '\n');
  const tree = {};
  const chunks = [];
  let offset = 0;
  for (const [name, text] of files) {
    let node = tree;
    for (const part of name.split('/')) node = (node.files ??= {})[part] ??= {};
    const data = Buffer.from(text);
    Object.assign(node, { offset: String(offset), size: data.length });
    chunks.push(data);
    offset += data.length;
  }
  const json = Buffer.from(JSON.stringify(tree));
  const header = Buffer.alloc(16 + Math.ceil(json.length / 4) * 4);
  [4, header.length - 8, header.length - 12, json.length].forEach((n, i) => header.writeUInt32LE(n, i * 4));
  json.copy(header, 16);
  return Buffer.concat([header, ...chunks, Buffer.alloc(padding)]);
}

export function fixture(padding = 0) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fastboot-'));
  const home = process.env.DSH_HOME = path.join(dir, 'home');
  const asar = process.env.DSH_ASAR_PATH = path.join(dir, 'resources', 'app.asar');
  const profile = path.join(home, 'profiles', 'desktop');
  const plugin = buildPluginPatches(profile)[1].file;
  const env = path.join(home, '.env');
  const original = archive('demo', padding);
  put(asar, original);
  put(env, '  # local\r\nKEEP=1  ');
  put(plugin, "export const chromium = require('playwright-core').chromium;\n");
  put(path.join(home, 'tools', 'bin', process.platform === 'win32' ? 'node.exe' : 'node'), '');
  fs.mkdirSync(path.join(profile, 'node_modules', 'billion-context'), { recursive: true });
  return { dir, home, asar, profile, plugin, env, original,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
