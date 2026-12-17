## Summary / 简介

Add **awaYFawa/dsh-fastboot** (`@dsh-user/dsh-fastboot`) to `tools`.

- **Repo**: https://github.com/awaYFawa/dsh-fastboot
- **Package**: `@dsh-user/dsh-fastboot` v1.0.0 (`dsh.bundle` + `dsh.client`, zero runtime dependencies, zero build step)
- **Category**: `tools`
- **Icon**: `assets/icon-180.png` (180×180 PNG hosted on GitHub)

### What it does / 功能说明

- **English**: Cold-start and plugin-read optimizer for DeepSeek Harness Desktop. Combines 13 in-place byte-length-preserving `app.asar` patches, an L1 RAM + L2 V8 binary disk cache (`mtime/size` + mutation auto-invalidated), optional local plugin lazy-loading patches, a DawnUI-styled User Settings section (`settings.section` + `settings.section.icon`), and a standalone CLI (`cli.mjs`). Strictly read-only on load; all writes are user-initiated with SHA-256 verified backup (`app.asar.bak-orig`) and one-click lossless revert.
- **中文**：面向 DeepSeek Harness Desktop 的冷启动与插件读取优化插件。提供 13 项原位等长 `app.asar` 补丁、L1 内存 + L2 V8 二进制磁盘缓存（基于 `mtime/size` 与插件变更自动失效）、可选本地插件懒加载优化、DawnUI 风格「用户设置 → 极速启动」原生设置页（`settings.section` + `settings.section.icon`），以及独立 CLI（`cli.mjs`）。安装后默认只读探测，绝不静默修改 `app.asar`，所有变更均需用户主动触发并附带 SHA-256 校验备份与一键无损还原。

### Checklist / 自检

- [x] Single entry file `data/plugins/awaYFawa__dsh-fastboot.yml`, no hand-edited READMEs
- [x] `package.json` declares `dsh.bundle` and `dsh.client`, zero external dependencies
- [x] `icon` uses GitHub-hosted 180×180 PNG (`raw.githubusercontent.com`)
- [x] Plain readable source code, zero telemetry, zero hardcoded personal paths, read-only on load
- [x] Verified on local DeepSeek Harness Desktop (`console.error = 0`, `pageerror = 0`)
