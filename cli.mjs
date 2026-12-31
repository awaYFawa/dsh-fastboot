#!/usr/bin/env node
/**
 * Standalone CLI for @YFawa/dsh-fastboot.
 *
 * Usage:
 *   node cli.mjs status
 *   node cli.mjs apply
 *   node cli.mjs revert
 *   node cli.mjs clear-cache
 *   node cli.mjs launch <desktop-executable> [desktop options]
 */

import { inspectStatus, applyAll, revertAll, clearCache } from './lib/engine.mjs';
import { launchDesktop } from './lib/launch.mjs';

const cmd = process.argv[2] || 'status';

try {
  if (cmd === 'launch') {
    const [, , , executable, ...args] = process.argv;
    console.log(JSON.stringify(await launchDesktop(executable, args), null, 2));
  } else {
    const arg = process.argv[3];
    if (arg !== undefined && (!arg.startsWith('--only-b=') || process.argv.length > 4)) {
      throw new Error('Expected --only-b=id1,id2 or --only-b=none');
    }
    const only = arg === undefined ? undefined : arg === '--only-b=none' ? [] : arg.slice(9).split(',');
    if (cmd === 'status') {
      console.log(JSON.stringify(inspectStatus(), null, 2));
    } else if (cmd === 'apply') {
      console.log(JSON.stringify(applyAll(only), null, 2));
    } else if (cmd === 'revert') {
      console.log(JSON.stringify(revertAll(only), null, 2));
    } else if (cmd === 'clear-cache') {
      const result = clearCache();
      console.log(JSON.stringify(result, null, 2));
      if (!result.ok) process.exitCode = 1;
    } else {
      console.error('Usage: node cli.mjs [status|apply|revert|clear-cache|launch <desktop-executable>]');
      process.exit(1);
    }
  }
} catch (error) {
  console.error(`[dsh-fastboot] ${error && error.message ? error.message : String(error)}`);
  process.exit(1);
}
