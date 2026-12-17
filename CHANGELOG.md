# Changelog

## 1.0.1

- 插件包名前缀从 `@dsh-user/` 更改为 `@YFawa/`（`@YFawa/dsh-fastboot`）。

## 1.0.0

- Initial public release of `@YFawa/dsh-fastboot`.
- 13 in-place byte-length-preserving `app.asar` patches (Layer A) with dynamic cross-platform runtime resolution (`<DSH_HOME>/storages/.fastboot/rt.cjs`).
- 4 optional local plugin/env optimizations (Layer B) with automatic `.bak-fastboot` backups.
- L1 RAM + L2 V8 binary disk cache runtime (`fastboot-runtime.cjs`) with automatic `mtime/size` and plugin-mutation invalidation.
- Read-only-by-default Host HTTP API (`/fastboot/status`, `/fastboot/apply`, `/fastboot/revert`, `/fastboot/clear-cache`) and DawnUI-styled User Settings section (`settings.section` + `settings.section.icon`, Light/Dark, zh/en).
- Standalone CLI (`cli.mjs`) with SHA-256 verified backup and lossless revert.
