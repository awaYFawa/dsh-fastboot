#!/usr/bin/env node
/**
 * Standalone CLI for @dsh-user/dsh-fastboot.
 *
 * Usage:
 *   node cli.mjs status
 *   node cli.mjs apply
 *   node cli.mjs revert
 *   node cli.mjs clear-cache
 */

import { inspectStatus, applyAll, revertAll, clearCache } from './lib/engine.mjs';

const cmd = process.argv[2] || 'status';

try {
  if (cmd === 'status') {
    console.log(JSON.stringify(inspectStatus(), null, 2));
  } else if (cmd === 'apply') {
    console.log(JSON.stringify(applyAll(), null, 2));
  } else if (cmd === 'revert') {
    console.log(JSON.stringify(revertAll(), null, 2));
  } else if (cmd === 'clear-cache') {
    console.log(JSON.stringify(clearCache(), null, 2));
  } else {
    console.error('Usage: node cli.mjs [status|apply|revert|clear-cache]');
    process.exit(1);
  }
} catch (error) {
  console.error(`[dsh-fastboot] ${error && error.message ? error.message : String(error)}`);
  process.exit(1);
}
