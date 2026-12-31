# dsh-fastboot — DeepSeek Harness 冷启动与插件读取加速

**中文** | [English](README.en.md)

面向 DeepSeek Harness Desktop 的冷启动与插件读取性能优化插件：通过**等长 ASAR 补丁**、**L1 内存 + L2 V8 二进制磁盘缓存**与**按需延迟加载**，在零后台常驻进程的前提下显著缩短冷启动时间、降低常驻内存占用，并支持一键无损还原。

> **安全原则**：插件安装并加载后默认**完全只读**，绝不会在启动时静默修改 `app.asar` 或任何本地插件文件。补丁操作由面板或 CLI 显式触发，已启用的运行时会自动写入缓存，并在首次修改前创建带 SHA-256 校验的 `app.asar.bak-orig.<代次>` 完整备份。

## 核心能力

1. **等长 ASAR 补丁（Layer A · 13 项）**：
   - 不改动 ASAR 文件头与偏移表，每条替换均以空格精确补齐至原字节长度。
   - **非阻塞 MCP 启动 & Schema 懒编译**：避免启动期同步等待 MCP 连接与 Ajv 阻塞事件循环。
   - **主窗口即时呈现 & 并行引导**：窗口导航与后端初始化并行执行。
   - **L1/L2 V8 二进制磁盘缓存**：加速 `PluginManager.readBundles`、`readPluginMeta`、`loadProfileDirectory`、`createRuntimeResolution` 与客户端 `combo` 合并脚本，并基于文件 `mtime/size` 与插件变更自动失效。
   - **修复 ASAR `mtime` 漂移**：使用 `original-fs` 读取外层 ASAR 稳定时间戳，恢复跨冷启动的 Chromium HTTP / V8 字节码缓存命中，并按需释放临时内存。
2. **可选本地插件与环境加速（Layer B · 4 项）**：
   - 仅当本机已安装对应第三方插件（`billion-context`、`dsh-cost-meter`、`dsh-douyin-browser-local`、`dsh-better-input`）时生效，未安装则自动标记为「不适用」并跳过；第三方文件修改前创建 `.bak-fastboot` 备份。环境文件只记录追加前的长度、存在状态及变更前后摘要。
3. **内置控制面板 + 独立 CLI**：
   - 集成于 DSH「用户设置 → 极速启动」（`settings.section` + `settings.section.icon`），提供状态总览、补丁明细、缓存文件体积、一键应用 / 无损还原 / 清理缓存；支持深浅双主题与中英双语。
   - 同时提供独立命令行 `node cli.mjs [status|apply|revert|clear-cache]`（Windows 下若运行中的 Harness 锁定了 `app.asar`，可在退出 Harness 后通过 CLI 执行）。
4. **零外部依赖、零构建、零遥测**：
   - 纯 Node.js 内置模块 + 宿主 `react`，代码完全明文可读，不联网、不读取任何凭据。

## Windows：DSH 0.4 解包版启动加速

先完全退出 DSH（应用菜单 → 退出），再从插件目录启动：

```powershell
node .\cli.mjs launch "C:\Path\To\DeepSeek Harness.exe"
```

这是一个独立入口，不会改变原快捷方式、宿主文件或旧备份清单。它在启动前为 DSH 设置 [Node/V8 编译缓存](https://nodejs.org/download/release/v24.16.0/docs/api/module.html#module-compile-cache)。首次启动建缓存可能更慢；正常退出后，后续用同一命令启动才会复用。设置页会显示当前宿主是否已启用 Node 编译缓存。若 DSH 已运行，先退出再试，单实例转发不会改变已有进程的环境。

新缓存与旧版「清理缓存」分开，默认位于 `DSH_HOME/storages/.fastboot-node-cache`。要停用，恢复使用原启动方式；如需手动清掉这份缓存，先退出 DSH，只处理这个独立目录。已有 `NODE_COMPILE_CACHE` 或 `NODE_DISABLE_COMPILE_CACHE=1` 设置会保留。解包版的 ASAR 应用和还原仍不适用。

复测：`node scripts/bench-unpacked.mjs "<桌面程序绝对路径>" 9 .`，同一隔离 Profile 交替启动实机 Desktop Host，计时至宿主通过认证并报告就绪；不包含渲染器、真实账户、第三方插件或首次建缓存。

## 备份、冲突与恢复

- 应用和还原默认处理全部适用的 B 层项目。面板可逐项取消勾选。CLI 可使用 `node cli.mjs apply --only-b=env-billion-context-node`，多个 ID 用逗号隔开，ID 来自 `status` 的 `pluginPatches`。还原支持同一参数，`--only-b=none` 跳过 B 层。
- 备份代次由安装路径、宿主构建指纹和原始 SHA-256 确定。状态页显示清单记录的摘要。写入前重新校验文件，旧版清单、缺失原件、升级或摘要冲突都会阻止写入。请保留现有备份和清单，并核实宿主版本。不要手动用旧包覆盖新安装。
- B 层仅还原本插件修改且字节未变的项目。已有同名变量和后续编辑会保留。查看面板提示或 CLI 的 `warnings` 了解跳过的项目。
- 应用和还原需要额外空间暂存完整归档。中断后，在同一安装和数据目录再次执行应用或还原会先尝试回滚并报告 `FASTBOOT_RECOVERED`。检查 `status` 后再重试。若恢复文件冲突，请保留日志与副本，核对差异后再操作。

## 实测效果

以下为旧版 ASAR 模式的数据，不代表 0.4 解包版。

在 Windows 11 + 26 个已启用插件（66 个总 bundle）的真机冷启动基准下（完整杀进程冷启动，3–5 轮实测中位数对比）：

| 指标 | 优化前（基线） | 启用 Fastboot 后 | 变化 |
| :--- | :---: | :---: | :---: |
| 主窗口首帧可见 (`tWindowVisible`) | 13.51 s | **0.31 s** | **-97.7%** |
| 后端 Host API 就绪 (`tHostApiReady`) | 6.93 s | **5.08 s** | **-26.8%** |
| 对话可交互 (`tChatInteractive`) | 17.13 s | **9.62 s** | **-43.9%** |
| 全量就绪 (`tAllReady`) | 20.53 s | **10.35 s** | **-49.6%** |
| Host 进程内存 (`HostWS`) | 1,324 MB | **670 MB** | **-49.4%** |
| 总工作集内存 (`TotalWS`) | 2,464 MB | **1,698 MB** | **-31.1%** |
| `readBundles` 冷读盘 / 热命中 | 134.9 ms | **2.87 ms / 0.0012 ms** | **47× / 97,860×** |
| `profile + resolution` 冷读盘 | 137.9 ms | **1.93 ms** | **67.7×** |

> 以上数据来自作者本机实测；实际提速幅度取决于已安装插件数量、MCP 服务配置与磁盘性能。

## 安装与使用

### 安装插件

```powershell
dsh plugin add github:awaYFawa/dsh-fastboot
```

或从本仓库克隆后安装：

```powershell
git clone https://github.com/awaYFawa/dsh-fastboot.git
cd dsh-fastboot
dsh plugin add .
```

### 应用优化 / 无损还原

1. **在界面中查看状态与清理缓存**：重启 DeepSeek Harness 后，打开「用户设置 → 极速启动」查看补丁状态与缓存体积。
2. **应用或还原 ASAR 补丁**：
   - 可直接在面板点击「应用优化」/「无损还原」；
   - 若 Windows 提示 `app.asar` 被运行中的 Harness 锁定，请先退出 DeepSeek Harness，再执行：

```powershell
# 查看状态
node cli.mjs status

# 应用优化（自动备份 app.asar.bak-orig.<代次> 并校验 SHA-256）
node cli.mjs apply

# 清理磁盘缓存
node cli.mjs clear-cache

# 无损还原（还原原始 app.asar 并校验 SHA-256）
node cli.mjs revert
```

### 环境变量覆盖（可选）

- `DSH_HOME`：自定义 DSH 数据目录（默认自动解析 `~/.dsh` 并跟随符号链接 / Junction）。
- `DSH_ASAR_PATH`：自定义 `app.asar` 路径（默认自动探测 Electron `resourcesPath` 及各平台标准安装位置）。

## 卸载

卸载前请先执行一次 `node cli.mjs revert` 将 `app.asar` 还原至原始状态，然后再移除插件：

```powershell
dsh plugin rm @YFawa/dsh-fastboot
```

## 开源协议

[MIT](LICENSE) © awaYFawa
