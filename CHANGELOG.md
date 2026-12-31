# Changelog

## Unreleased

- Add an opt-in Windows launcher for unpacked DSH 0.4. It enables Node’s built-in V8 compile cache before the desktop Host starts, without modifying the application or the legacy backup manifest. Subsequent starts can reuse the cache.

- Recognize unpacked DSH Desktop installations (including 0.4.0-rc.1). Leave the application files untouched and keep cache status and cleanup available; ASAR acceleration remains limited to supported packed builds.

## 1.0.4

- **F5 缓存隔离与写后失效**：将宿主环境、规范化 profile、安装锚点、版本与相对 `link:`/`file:` 目标状态纳入缓存指纹，隔离跨 profile 缓存；插件变更路径改用 `finally` 在变更完成后统一失效并保留回源原始异常，支持旧版补丁识别、升级与还原。
- **F6 严格限定 Playwright 模块变换**：按完整源码修订精确识别支持的 Playwright 模块格式，拒绝含额外导出、未知逻辑或伪造标记的文件并保留原样与状态提示。
- **F7 缓存清理计数与状态错误透传**：清理缓存按真实成功删除的普通文件计入 `removedFiles` / `freedBytes` 并校验 `lstat` 拒绝符号链接；失败时返回 `ok: false`、`CACHE_CLEAR_FAILED`、`failures` 明细与 CLI 退出码 `1`，分离 `backupExists` / `backupVerified` 状态并完善前端首次加载失败错误态与重试按钮。
- 新增 `scripts/test-p1.mjs`（15 项 P1 隔离回归测试）并接入 `npm test`；Runtime L1 P50 降低 26.4%、P95 降低 10.6%。

## 1.0.3

- **F1 备份代次与写前校验**：按安装路径、宿主构建指纹与原/补丁双摘要管理备份代次，严格执行先校验后写入；清单异常、错版备份或摘要不匹配时只诊断报错，禁止旧备份覆盖新版宿主。
- **F2 缺失原件保护**：已打补丁状态丢失原件备份时拒绝把已补丁归档当成原件，保持目标文件与运行时原样不动。
- **F3 环境变量与第三方文件归属保护**：精确追踪本插件写入的 `.env` 与 B 层第三方文件变更，仅逆转归属本插件且未被用户或升级改动的项，保留用户自定义环境变量与原始换行。
- **F4 跨进程互斥与事务化写入**：新增跨 CLI / Host 同目录锁、暂存预检与持久化 journal 事务回滚机制，任意写入点失败自动恢复至一致状态。
- 新增 `scripts/test-p0.mjs`（129 项 P0 故障注入与回归测试）与 `scripts/bench-p0.mjs` 隔离基准测试。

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
