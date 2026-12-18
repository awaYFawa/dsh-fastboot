# Changelog

## 1.0.2

- 为全部 4 条 Host HTTP 路由（`/fastboot/status`、`/fastboot/apply`、`/fastboot/revert`、`/fastboot/clear-cache`）补齐 DSH 宿主路由准入门禁：声明 `auth: 'required'`，在 DSH 0.3+ 上校验已准入 `owner` Peer，在 DSH 0.2.x 上回退调用 `connection.requestRejection(req)` / `connection.admit(req)`，缺少准入钩子时默认拒绝（403）；前端请求补齐 `credentials: 'same-origin'`，并声明 `engines.dsh: ">=0.2.3"`。

## 1.0.1

- 插件包名前缀从 `@dsh-user/` 更改为 `@YFawa/`（`@YFawa/dsh-fastboot`）。

## 1.0.0

- Initial public release of `@YFawa/dsh-fastboot`.
- 13 in-place byte-length-preserving `app.asar` patches (Layer A) with dynamic cross-platform runtime resolution (`<DSH_HOME>/storages/.fastboot/rt.cjs`).
- 4 optional local plugin/env optimizations (Layer B) with automatic `.bak-fastboot` backups.
- L1 RAM + L2 V8 binary disk cache runtime (`fastboot-runtime.cjs`) with automatic `mtime/size` and plugin-mutation invalidation.
- Read-only-by-default Host HTTP API (`/fastboot/status`, `/fastboot/apply`, `/fastboot/revert`, `/fastboot/clear-cache`) and DawnUI-styled User Settings section (`settings.section` + `settings.section.icon`, Light/Dark, zh/en).
- Standalone CLI (`cli.mjs`) with SHA-256 verified backup and lossless revert.
