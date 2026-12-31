# dsh-fastboot — Cold-Start & Plugin-Read Optimizer for DeepSeek Harness

[中文](README.md) | **English**

A cold-start and plugin-read performance optimizer for DeepSeek Harness Desktop. Using **byte-length-preserving ASAR patches**, an **L1 RAM + L2 V8 binary disk cache**, and **on-demand lazy loading**, it cuts cold-start latency and resident memory with zero background daemons and one-click lossless revert.

> **Safety first**: Strictly read-only when installed and loaded — `app.asar` and local plugins are never modified automatically. The runtime writes caches automatically. Patching requires a UI or CLI action, and a SHA-256-verified backup (`app.asar.bak-orig.<generation>`) is created before any byte is modified.

## Features

1. **Byte-Length-Preserving ASAR Patches (Layer A · 13 patches)**:
   - Zero ASAR header or offset-table mutations; every replacement is space-padded to exact original byte length.
   - **Non-blocking MCP startup & lazy Ajv schema compilation**: Prevents MCP server initialization and `outputSchema` compilation from stalling boot.
   - **Immediate window show & parallel boot navigation**: Runs window navigation alongside backend startup.
   - **L1/L2 V8 binary disk cache**: Caches `PluginManager.readBundles`, `readPluginMeta`, `loadProfileDirectory`, `createRuntimeResolution`, and client `combo` scripts with automatic `mtime/size` and mutation invalidation.
   - **Stable ASAR `mtime` baseline**: Uses `original-fs` outer container stats so Chromium HTTP and V8 bytecode caches hit across cold restarts, with TTL RAM release.
2. **Optional Local Plugin & Env Patches (Layer B · 4 patches)**:
   - Applies only when matching third-party plugins (`billion-context`, `dsh-cost-meter`, `dsh-douyin-browser-local`, `dsh-better-input`) are present; otherwise marked `N/A` and skipped. Third-party files get `.bak-fastboot` backups. For `.env`, the manifest records original length, existence and before/after hashes.
3. **Built-in Overlay Panel + Standalone CLI**:
   - Native DSH User Settings page (`settings.section` + `settings.section.icon`) showing ASAR path, backup SHA-256, per-patch status, disk cache size, and one-click Apply / Revert / Clear Cache (Light & Dark themes, zh/en i18n).
   - Standalone CLI: `node cli.mjs [status|apply|revert|clear-cache]`.
4. **Zero Runtime Dependencies, Zero Build Step, Zero Telemetry**:
   - Uses only Node.js built-ins and host `react`. Plain readable source code, no network requests, no credential access.

## Windows: unpacked DSH 0.4 startup acceleration

Quit DSH completely from its Application menu before launching it from the plugin directory:

```powershell
node .\cli.mjs launch "C:\Path\To\DeepSeek Harness.exe"
```

This opt-in launcher enables the [Node/V8 compile cache](https://nodejs.org/download/release/v24.16.0/docs/api/module.html#module-compile-cache) at process startup. It does not change the default shortcut, host files, or old backup manifest. The first launch can take longer to build the cache. Quit normally and use the same command for subsequent launches. Settings reports whether the current Host has a Node compile cache. Starting a second desktop instance will not change the first one's environment.

The cache is separate from the legacy Clear Cache button and defaults to `DSH_HOME/storages/.fastboot-node-cache`. To opt out, launch DSH normally. If removing this cache manually, quit DSH and remove only that dedicated directory. Existing `NODE_COMPILE_CACHE` or `NODE_DISABLE_COMPILE_CACHE=1` settings are respected. ASAR patching and revert remain unavailable for unpacked installs.

To reproduce Host timings: `node scripts/bench-unpacked.mjs "<absolute path to desktop executable>" 9 .`. Alternating fresh Desktop Host processes use an isolated profile. Timings end at authenticated Host readiness and exclude renderer startup, real credentials, third-party plugins, and first-time cache creation.

## Backups, conflicts and recovery

- Apply and revert include all applicable Layer B items by default. Uncheck items in the panel or use `node cli.mjs apply --only-b=env-billion-context-node`. Both commands accept comma-separated IDs from `status` → `pluginPatches`, or `--only-b=none` to skip Layer B.
- The install path, build fingerprint and original SHA-256 identify the backup generation. Status shows the recorded digest. Each mutation verifies files again. Legacy manifests, missing originals, host changes or conflicting hashes block writes. Keep backups and manifests for review. Never overwrite a new installation with an old backup.
- Layer B restores only owned, unchanged files. Existing environment settings and later edits are preserved. Check the panel or CLI `warnings` for skipped items.
- Allow disk space for full staged archives. After an interruption, run apply or revert with the same installation and data directory. Successful rollback reports `FASTBOOT_RECOVERED`. Review `status`, then retry. If recovery finds conflicts, keep the journal and copies for inspection.

## Measured Benchmarks

The numbers below describe the older ASAR mode, not unpacked 0.4.

Measured on Windows 11 with 26 enabled plugins (66 total bundles), full cold-start kills (median across 3–5 trials):

| Metric | Baseline | With Fastboot | Delta |
| :--- | :---: | :---: | :---: |
| Window visible (`tWindowVisible`) | 13.51 s | **0.31 s** | **-97.7%** |
| Host API ready (`tHostApiReady`) | 6.93 s | **5.08 s** | **-26.8%** |
| Chat interactive (`tChatInteractive`) | 17.13 s | **9.62 s** | **-43.9%** |
| Fully ready (`tAllReady`) | 20.53 s | **10.35 s** | **-49.6%** |
| Host working set (`HostWS`) | 1,324 MB | **670 MB** | **-49.4%** |
| Total working set (`TotalWS`) | 2,464 MB | **1,698 MB** | **-31.1%** |
| `readBundles` cold disk / hot RAM | 134.9 ms | **2.87 ms / 0.0012 ms** | **47× / 97,860×** |
| `profile + resolution` cold disk | 137.9 ms | **1.93 ms** | **67.7×** |

> Actual improvements depend on installed plugin count, MCP setup, and storage speed.

## Installation & Usage

```powershell
dsh plugin add github:awaYFawa/dsh-fastboot
```

Or from source:

```powershell
git clone https://github.com/awaYFawa/dsh-fastboot.git
cd dsh-fastboot
dsh plugin add .
```

### CLI Usage

If Windows locks `app.asar` while DeepSeek Harness is running, quit Harness and run:

```powershell
node cli.mjs status
node cli.mjs apply
node cli.mjs clear-cache
node cli.mjs revert
```

### Optional Environment Overrides

- `DSH_HOME`: Custom DSH home directory (auto-detects `~/.dsh` and follows symlinks/junctions).
- `DSH_ASAR_PATH`: Custom `app.asar` path (auto-detects Electron `resourcesPath` and standard OS paths).

## Uninstall

Run `node cli.mjs revert` before removing the plugin:

```powershell
dsh plugin rm @YFawa/dsh-fastboot
```

## License

[MIT](LICENSE) © awaYFawa
