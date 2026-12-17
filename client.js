/**
 * @dsh-user/dsh-fastboot — Client overlay bundle (DawnUI precision instrument style)
 *
 * Mounts a lightweight status launcher in `shell.overlay` (order 25) opening a
 * right-side inspection & control drawer:
 *   - ASAR path & verified original backup SHA-256
 *   - Layer A (13 core ASAR patches) & Layer B (4 optional local plugin/env patches)
 *   - L2 V8 binary & combo disk cache size and file breakdown
 *   - One-click Apply, Lossless Revert, Clear Cache with optimistic UI (>300ms spinner,
 *     failure rollback + shake + diagonal hazard stripe + inline Retry / CLI hint)
 *   - Light/Dark dual theme, tabular-nums, prefers-reduced-motion + .uim-rm support
 *   - Bilingual zh / en synced with host locale
 */
window.__ModuleLoader__.load({
  id: "@dsh-user/dsh-fastboot",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    var React = require("react");
    var h = React.createElement;
    var useState = React.useState;
    var useEffect = React.useEffect;
    var useCallback = React.useCallback;
    var useRef = React.useRef;

    var ctxRef = null;

    var DICT = {
      zh: {
        launcher: "极速启动",
        title: "Fastboot 极速启动",
        subtitle: "冷启动与插件读取优化 · 原位等长补丁 · L1/L2 磁盘缓存",
        close: "关闭",
        refresh: "刷新",
        apply: "应用优化",
        upgrade: "升级通用运行时",
        revert: "无损还原",
        clearCache: "清理缓存",
        retry: "重试",
        copyCmd: "复制命令",
        copied: "已复制",
        loading: "正在读取状态…",
        working: "处理中…",
        restartBanner: "补丁状态已更新，请重启 DeepSeek Harness 以完整生效。",
        cacheCleared: "已清理磁盘缓存",
        statPatches: "生效补丁",
        statCache: "磁盘缓存",
        statBackup: "原始备份",
        backupOk: "SHA-256 已校验",
        backupNone: "尚未创建",
        runtimeActive: "宿主运行时已激活",
        runtimeInactive: "宿主运行时未激活",
        pathsTitle: "环境与路径",
        dshHome: "DSH 目录",
        asarPath: "ASAR 路径",
        backupSha: "备份 SHA-256",
        notFound: "未检测到",
        layerATitle: "核心 ASAR 原位补丁（Layer A）",
        layerBTitle: "本地插件与环境加速（Layer B · 可选）",
        cacheFilesTitle: "缓存文件明细",
        cacheEmpty: "当前无磁盘缓存文件（下次冷启动后自动生成）。",
        statePatched: "已应用",
        stateOriginal: "未应用",
        stateLegacy: "旧版待升级",
        stateNA: "不适用",
        stateIncompat: "版本不匹配",
        filesUnit: "个文件",
        readonlyHint: "插件安装后默认只读探测，绝不静默修改 app.asar。",
        lockedTip: "Windows 下运行中的 Harness 锁定了 app.asar，请退出 Harness 后在终端执行：",
        errPrefix: "操作失败：",
        crashed: "Fastboot 面板渲染出错：",
      },
      en: {
        launcher: "Fastboot",
        title: "Fastboot Optimizer",
        subtitle: "Cold-start & plugin-read cache · In-place ASAR patches · Lossless revert",
        close: "Close",
        refresh: "Refresh",
        apply: "Apply Optimizations",
        upgrade: "Upgrade Runtime",
        revert: "Lossless Revert",
        clearCache: "Clear Cache",
        retry: "Retry",
        copyCmd: "Copy CLI",
        copied: "Copied",
        loading: "Inspecting status…",
        working: "Working…",
        restartBanner: "Patch state updated. Restart DeepSeek Harness for changes to take full effect.",
        cacheCleared: "Disk cache cleared",
        statPatches: "Active Patches",
        statCache: "Disk Cache",
        statBackup: "Original Backup",
        backupOk: "SHA-256 Verified",
        backupNone: "Not Created",
        runtimeActive: "Host runtime active",
        runtimeInactive: "Host runtime inactive",
        pathsTitle: "Environment & Paths",
        dshHome: "DSH Home",
        asarPath: "ASAR Path",
        backupSha: "Backup SHA-256",
        notFound: "Not found",
        layerATitle: "Core ASAR In-Place Patches (Layer A)",
        layerBTitle: "Local Plugin & Env Patches (Layer B · Optional)",
        cacheFilesTitle: "Cache Files",
        cacheEmpty: "No disk cache files yet (populated on next cold start).",
        statePatched: "Applied",
        stateOriginal: "Original",
        stateLegacy: "Legacy",
        stateNA: "N/A",
        stateIncompat: "Incompatible",
        filesUnit: "files",
        readonlyHint: "Strictly read-only on load; app.asar is never modified without your action.",
        lockedTip: "app.asar is locked while Harness is running. Quit Harness and run in terminal:",
        errPrefix: "Action failed: ",
        crashed: "Fastboot panel error: ",
      },
    };

    var PATCH_DESC = {
      "non-blocking-mcp": { zh: "MCP 客户端非阻塞启动", en: "Non-blocking MCP client startup" },
      "lazy-mcp-schema": { zh: "MCP outputSchema 懒编译（避免启动期 Ajv 冻结）", en: "Lazy MCP outputSchema Ajv compilation" },
      "parallel-boot-nav": { zh: "窗口导航与后端启动并行执行", en: "Parallel window navigation and backend start" },
      "instant-window-show": { zh: "主窗口首帧立即呈现", en: "Immediate main window presentation" },
      "plugin-manager-read-bundles-cache": { zh: "PluginManager.readBundles L1/L2 缓存", en: "PluginManager.readBundles L1/L2 cache" },
      "plugin-manager-change-invalidate": { zh: "插件变更自动失效缓存", en: "Auto-invalidate cache on plugin mutation" },
      "app-boot-read-plugin-meta-cache": { zh: "readPluginMeta 元数据磁盘缓存", en: "readPluginMeta V8 binary disk cache" },
      "app-boot-load-profile-cache": { zh: "loadProfileDirectory 启动配置缓存", en: "loadProfileDirectory profile cache" },
      "app-boot-runtime-resolution-cache": { zh: "createRuntimeResolution 模块解析缓存", en: "createRuntimeResolution V8 cache" },
      "client-modules-combo-cache": { zh: "客户端合并脚本磁盘缓存 + TTL 内存释放", en: "Client combo script disk cache + TTL RAM release" },
      "client-modules-lazy-bundle": { zh: "客户端 bundle 延迟读取", en: "Lazy client bundle getter" },
      "client-modules-lazy-read": { zh: "客户端产物按需读盘", en: "On-demand client artifact file read" },
      "client-modules-stable-asar-baseline": { zh: "修复 ASAR mtime 漂移，恢复 Chromium/V8 缓存命中", en: "Stable ASAR mtime for Chromium/V8 bytecode cache" },
      "env-billion-context-node": { zh: "写入 BILLION_CONTEXT_NODE 跳过同步探测", en: "Set BILLION_CONTEXT_NODE to skip sync probes" },
      "plugin-cost-meter-ast-cache": { zh: "dsh-cost-meter Acorn AST 磁盘缓存", en: "dsh-cost-meter Acorn AST disk cache" },
      "plugin-douyin-lazy-playwright": { zh: "douyin 插件延迟加载 playwright-core", en: "Lazy-load playwright-core in douyin plugin" },
      "plugin-better-input-lazy-conv": { zh: "better-input 文档转换库按需动态导入", en: "Lazy dynamic imports for better-input converters" },
    };

    function detectLang() {
      try {
        var loc = ctxRef && ctxRef.get && ctxRef.get("locale");
        var cur = loc && (typeof loc.current === "function" ? loc.current() : loc.locale || loc.lang);
        if (typeof cur === "string" && cur.toLowerCase().indexOf("en") === 0) return "en";
        if (typeof cur === "string" && cur.toLowerCase().indexOf("zh") === 0) return "zh";
      } catch (e) {}
      try {
        var nav = (navigator.language || "").toLowerCase();
        return nav.indexOf("zh") === 0 ? "zh" : "en";
      } catch (e) {
        return "zh";
      }
    }

    function formatBytes(bytes) {
      if (!bytes || bytes <= 0) return "0 B";
      if (bytes < 1024) return bytes + " B";
      if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
      return (bytes / (1024 * 1024)).toFixed(2) + " MB";
    }

    var CSS = [
      ":root {",
      "  --fb-s0: #121212; --fb-s1: #171717; --fb-s2: #1d1d1d; --fb-s3: #252525;",
      "  --fb-fg: #ededed; --fb-fg2: #a1a1aa; --fb-fg3: #71717a;",
      "  --fb-border: rgba(255,255,255,.11); --fb-border-hi: rgba(255,255,255,.22);",
      "  --fb-accent: #3b82f6; --fb-accent-hi: #60a5fa;",
      "  --fb-ok: #22c55e; --fb-warn: #f59e0b; --fb-err: #ef4444;",
      "  --fb-glass: rgba(23,23,23,.86);",
      "  --fb-out: cubic-bezier(.2,.8,.2,1); --fb-spring: cubic-bezier(.34,1.56,.64,1);",
      "}",
      "@media (prefers-color-scheme: light) {",
      "  :root:not([data-theme='dark']):not(.dark) {",
      "    --fb-s0: #f6f7f9; --fb-s1: #ffffff; --fb-s2: #f1f3f5; --fb-s3: #e5e7eb;",
      "    --fb-fg: #111827; --fb-fg2: #4b5563; --fb-fg3: #6b7280;",
      "    --fb-border: rgba(15,23,42,.11); --fb-border-hi: rgba(15,23,42,.24);",
      "    --fb-glass: rgba(255,255,255,.88);",
      "  }",
      "}",
      "html[data-theme='light'], body[data-theme='light'], .light {",
      "  --fb-s0: #f6f7f9; --fb-s1: #ffffff; --fb-s2: #f1f3f5; --fb-s3: #e5e7eb;",
      "  --fb-fg: #111827; --fb-fg2: #4b5563; --fb-fg3: #6b7280;",
      "  --fb-border: rgba(15,23,42,.11); --fb-border-hi: rgba(15,23,42,.24);",
      "  --fb-glass: rgba(255,255,255,.88);",
      "}",
      ".fb-fab {",
      "  position: fixed; right: 16px; bottom: 58px; z-index: 9998;",
      "  display: inline-flex; align-items: center; gap: 6px;",
      "  height: 30px; padding: 0 11px; border: 0; border-radius: 999px;",
      "  background: var(--fb-glass); color: var(--fb-fg);",
      "  backdrop-filter: saturate(1.4) blur(14px); -webkit-backdrop-filter: saturate(1.4) blur(14px);",
      "  box-shadow: inset 0 0 0 .75px var(--fb-border), 0 4px 14px rgba(0,0,0,.28);",
      "  font: 500 12px/1 system-ui, -apple-system, sans-serif; cursor: pointer;",
      "  transition: transform 180ms var(--fb-out), box-shadow 180ms var(--fb-out), background 180ms var(--fb-out);",
      "}",
      ".fb-fab:hover { background: var(--fb-s3); box-shadow: inset 0 0 0 .75px var(--fb-border-hi), 0 6px 18px rgba(0,0,0,.36); transform: translateY(-1px); }",
      ".fb-fab:active { transform: scale(.97); }",
      ".fb-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--fb-fg3); flex: 0 0 auto; }",
      ".fb-dot[data-state='ok'] { background: var(--fb-ok); box-shadow: 0 0 6px rgba(34,197,94,.55); }",
      ".fb-dot[data-state='warn'] { background: var(--fb-warn); }",
      ".fb-num { font-variant-numeric: tabular-nums; }",
      ".fb-backdrop { position: fixed; inset: 0; z-index: 9999; background: rgba(0,0,0,.34); backdrop-filter: blur(2px); }",
      ".fb-drawer {",
      "  position: fixed; top: 10px; right: 10px; bottom: 10px; width: min(460px, calc(100vw - 20px)); z-index: 10000;",
      "  display: flex; flex-direction: column; border-radius: 12px; overflow: hidden;",
      "  background: var(--fb-glass); color: var(--fb-fg);",
      "  backdrop-filter: saturate(1.4) blur(14px); -webkit-backdrop-filter: saturate(1.4) blur(14px);",
      "  box-shadow: inset 0 0 0 .75px var(--fb-border), 0 18px 48px rgba(0,0,0,.45);",
      "  font: 400 12.5px/1.45 system-ui, -apple-system, sans-serif;",
      "  animation: fb-in 210ms var(--fb-out);",
      "}",
      "@keyframes fb-in { from { opacity: 0; transform: translateX(14px); } to { opacity: 1; transform: translateX(0); } }",
      "@keyframes fb-shake { 0%,100% { transform: translateX(0); } 25% { transform: translateX(-2px); } 75% { transform: translateX(2px); } }",
      ".fb-shake { animation: fb-shake 220ms var(--fb-out); }",
      ".fb-hdr { display: flex; align-items: center; gap: 10px; padding: 12px 14px; background: var(--fb-s1); box-shadow: inset 0 -.75px 0 var(--fb-border); }",
      ".fb-hdr-title { font-weight: 600; font-size: 13.5px; letter-spacing: -.01em; }",
      ".fb-hdr-sub { font-size: 11px; color: var(--fb-fg2); margin-top: 1px; }",
      ".fb-icon-btn { margin-left: auto; width: 26px; height: 26px; border: 0; border-radius: 6px; background: transparent; color: var(--fb-fg2); cursor: pointer; display: grid; place-items: center; }",
      ".fb-icon-btn:hover { background: var(--fb-s3); color: var(--fb-fg); }",
      ".fb-body { flex: 1 1 auto; overflow-y: auto; padding: 12px 14px; display: flex; flex-direction: column; gap: 12px; background: var(--fb-s0); }",
      ".fb-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }",
      ".fb-card { background: var(--fb-s2); border-radius: 8px; padding: 9px 10px; box-shadow: inset 0 0 0 .75px var(--fb-border); }",
      ".fb-card-lbl { font-size: 10.5px; color: var(--fb-fg2); text-transform: uppercase; letter-spacing: .03em; }",
      ".fb-card-val { font-size: 16px; font-weight: 600; margin-top: 3px; font-variant-numeric: tabular-nums; }",
      ".fb-card-sub { font-size: 10.5px; color: var(--fb-fg3); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }",
      ".fb-sec { background: var(--fb-s1); border-radius: 8px; padding: 10px 11px; box-shadow: inset 0 0 0 .75px var(--fb-border); }",
      ".fb-sec-hdr { display: flex; align-items: center; justify-content: space-between; font-size: 11.5px; font-weight: 600; color: var(--fb-fg2); margin-bottom: 8px; }",
      ".fb-kv { display: grid; grid-template-columns: 90px 1fr; gap: 4px 8px; font-size: 11.5px; align-items: baseline; }",
      ".fb-k { color: var(--fb-fg3); }",
      ".fb-v { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 11px; color: var(--fb-fg); word-break: break-all; font-variant-numeric: tabular-nums; }",
      ".fb-list { display: flex; flex-direction: column; gap: 4px; }",
      ".fb-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 7px; border-radius: 6px; background: var(--fb-s2); }",
      ".fb-row-name { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 11px; font-weight: 500; }",
      ".fb-row-desc { font-size: 11px; color: var(--fb-fg2); margin-top: 1px; }",
      ".fb-badge { flex: 0 0 auto; font-size: 10.5px; font-weight: 500; padding: 2px 7px; border-radius: 999px; font-variant-numeric: tabular-nums; box-shadow: inset 0 0 0 .75px var(--fb-border); }",
      ".fb-badge[data-st='patched'] { color: var(--fb-ok); background: rgba(34,197,94,.12); box-shadow: inset 0 0 0 .75px rgba(34,197,94,.3); }",
      ".fb-badge[data-st='original'] { color: var(--fb-fg2); background: var(--fb-s3); }",
      ".fb-badge[data-st='legacy-patched'] { color: var(--fb-warn); background: rgba(245,158,11,.13); box-shadow: inset 0 0 0 .75px rgba(245,158,11,.35); }",
      ".fb-badge[data-st='not-applicable'] { color: var(--fb-fg3); background: transparent; }",
      ".fb-badge[data-st='incompatible'] { color: var(--fb-err); background: rgba(239,68,68,.12); box-shadow: inset 0 0 0 .75px rgba(239,68,68,.35); }",
      ".fb-banner { border-radius: 8px; padding: 8px 10px; font-size: 11.5px; box-shadow: inset 0 0 0 .75px var(--fb-border); }",
      ".fb-banner-ok { background: rgba(34,197,94,.11); color: var(--fb-ok); box-shadow: inset 0 0 0 .75px rgba(34,197,94,.3); }",
      ".fb-banner-err { background: repeating-linear-gradient(-45deg, rgba(239,68,68,.12), rgba(239,68,68,.12) 6px, rgba(239,68,68,.06) 6px, rgba(239,68,68,.06) 12px); color: var(--fb-fg); box-shadow: inset 0 0 0 .75px rgba(239,68,68,.45); }",
      ".fb-code { margin-top: 6px; padding: 6px 8px; border-radius: 6px; background: var(--fb-s0); font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 11px; word-break: break-all; }",
      ".fb-ftr { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 10px 14px; background: var(--fb-s1); box-shadow: inset 0 .75px 0 var(--fb-border); }",
      ".fb-btn { height: 29px; padding: 0 11px; border: 0; border-radius: 7px; font: 500 12px/1 system-ui, -apple-system, sans-serif; cursor: pointer; background: var(--fb-s3); color: var(--fb-fg); box-shadow: inset 0 0 0 .75px var(--fb-border); transition: background 140ms var(--fb-out), transform 120ms var(--fb-out); }",
      ".fb-btn:hover:not(:disabled) { box-shadow: inset 0 0 0 .75px var(--fb-border-hi); }",
      ".fb-btn:active:not(:disabled) { transform: scale(.98); }",
      ".fb-btn:disabled { opacity: .55; cursor: not-allowed; }",
      ".fb-btn-primary { background: var(--fb-accent); color: #fff; box-shadow: none; }",
      ".fb-btn-primary:hover:not(:disabled) { background: var(--fb-accent-hi); }",
      ".fb-btn-danger { color: var(--fb-err); }",
      ".fb-hint { font-size: 11px; color: var(--fb-fg3); width: 100%; margin-top: 2px; }",
      "@media (prefers-reduced-motion: reduce) { .fb-fab, .fb-drawer, .fb-btn, .fb-shake { transition: none !important; animation: none !important; } }",
      ".uim-rm .fb-fab, .uim-rm .fb-drawer, .uim-rm .fb-btn, .uim-rm .fb-shake { transition: none !important; animation: none !important; }",
    ].join("\n");

    function boltIcon() {
      return h(
        "svg",
        { width: 13, height: 13, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", strokeLinejoin: "round" },
        h("polygon", { points: "13 2 3 14 12 14 11 22 21 10 12 10 13 2" })
      );
    }

    function stateLabel(st, t) {
      if (st === "patched") return t.statePatched;
      if (st === "original") return t.stateOriginal;
      if (st === "legacy-patched") return t.stateLegacy;
      if (st === "not-applicable") return t.stateNA;
      return t.stateIncompat;
    }

    function FastbootApp() {
      var lang = detectLang();
      var t = DICT[lang] || DICT.zh;
      var openState = useState(false);
      var open = openState[0];
      var setOpen = openState[1];

      var dataState = useState(null);
      var data = dataState[0];
      var setData = dataState[1];

      var busyState = useState(null);
      var busy = busyState[0];
      var setBusy = busyState[1];

      var showSpinnerState = useState(false);
      var showSpinner = showSpinnerState[0];
      var setShowSpinner = showSpinnerState[1];

      var noticeState = useState(null);
      var notice = noticeState[0];
      var setNotice = noticeState[1];

      var errorState = useState(null);
      var errorInfo = errorState[0];
      var setErrorInfo = errorState[1];

      var copiedState = useState(false);
      var copied = copiedState[0];
      var setCopied = copiedState[1];

      var spinnerTimerRef = useRef(null);
      var lastActionRef = useRef(null);

      var beginOp = useCallback(function (opName) {
        setBusy(opName);
        setErrorInfo(null);
        if (spinnerTimerRef.current) clearTimeout(spinnerTimerRef.current);
        spinnerTimerRef.current = setTimeout(function () {
          setShowSpinner(true);
        }, 300);
      }, []);

      var endOp = useCallback(function () {
        if (spinnerTimerRef.current) {
          clearTimeout(spinnerTimerRef.current);
          spinnerTimerRef.current = null;
        }
        setBusy(null);
        setShowSpinner(false);
      }, []);

      var fetchStatus = useCallback(function () {
        return fetch("/fastboot/status", { cache: "no-store" })
          .then(function (r) { return r.json(); })
          .then(function (json) {
            if (json && json.ok) setData(json);
            return json;
          })
          .catch(function (err) {
            setErrorInfo({ message: String((err && err.message) || err), code: "NETWORK" });
          });
      }, []);

      useEffect(function () {
        fetchStatus();
      }, [fetchStatus]);

      useEffect(function () {
        if (open) fetchStatus();
      }, [open, fetchStatus]);

      useEffect(function () {
        if (!open) return;
        function onKey(e) {
          if (e.key === "Escape") setOpen(false);
        }
        window.addEventListener("keydown", onKey);
        return function () { window.removeEventListener("keydown", onKey); };
      }, [open]);

      var runAction = useCallback(function (endpoint, opName) {
        lastActionRef.current = { endpoint: endpoint, opName: opName };
        beginOp(opName);
        setNotice(null);
        fetch(endpoint, { method: "POST" })
          .then(function (r) {
            return r.json().then(function (j) { return { status: r.status, body: j }; });
          })
          .then(function (res) {
            endOp();
            if (!res.body || !res.body.ok) {
              setErrorInfo({
                message: (res.body && res.body.error) || ("HTTP " + res.status),
                code: (res.body && res.body.code) || "ERROR",
                opName: opName,
              });
              return;
            }
            if (res.body.status) setData(res.body.status);
            else fetchStatus();
            if (opName === "clear") {
              setNotice(t.cacheCleared + " (" + formatBytes(res.body.freedBytes || 0) + ")");
            } else if (res.body.restartRequired) {
              setNotice(t.restartBanner);
            }
          })
          .catch(function (err) {
            endOp();
            setErrorInfo({ message: String((err && err.message) || err), code: "NETWORK", opName: opName });
          });
      }, [beginOp, endOp, fetchStatus, t.cacheCleared, t.restartBanner]);

      var copyCli = useCallback(function (cmd) {
        try {
          navigator.clipboard.writeText(cmd);
          setCopied(true);
          setTimeout(function () { setCopied(false); }, 1500);
        } catch (e) {}
      }, []);

      var summary = data && data.summary;
      var dotState = !summary ? "idle" : summary.fullyApplied ? "ok" : summary.patched > 0 || summary.legacyPatched > 0 ? "warn" : "idle";
      var badgeText = summary ? summary.patched + "/" + summary.applicable : "";
      var hasLegacy = Boolean(summary && summary.legacyPatched > 0);
      var cliBase = (data && data.cliCommand) || "node cli.mjs";
      var lockedCmd = cliBase + " " + (errorInfo && errorInfo.opName === "revert" ? "revert" : "apply");

      return h(
        React.Fragment,
        null,
        h(
          "button",
          {
            type: "button",
            className: "fb-fab",
            "data-dsh-fastboot-launcher": "true",
            onClick: function () { setOpen(true); },
            title: t.title,
          },
          h("span", { className: "fb-dot", "data-state": dotState }),
          boltIcon(),
          h("span", null, t.launcher),
          badgeText ? h("span", { className: "fb-num", style: { opacity: 0.72 } }, badgeText) : null
        ),
        open
          ? h(
              React.Fragment,
              null,
              h("div", { className: "fb-backdrop", onClick: function () { setOpen(false); } }),
              h(
                "aside",
                { className: "fb-drawer", role: "dialog", "aria-label": t.title, "data-dsh-fastboot-drawer": "true" },
                h(
                  "header",
                  { className: "fb-hdr" },
                  boltIcon(),
                  h(
                    "div",
                    null,
                    h("div", { className: "fb-hdr-title" }, t.title + (data && data.version ? " v" + data.version : "")),
                    h("div", { className: "fb-hdr-sub" }, t.subtitle)
                  ),
                  h(
                    "button",
                    { type: "button", className: "fb-icon-btn", onClick: function () { setOpen(false); }, title: t.close, "aria-label": t.close },
                    "✕"
                  )
                ),
                h(
                  "div",
                  { className: "fb-body" },
                  !data
                    ? h("div", { style: { color: "var(--fb-fg2)" } }, t.loading)
                    : h(
                        React.Fragment,
                        null,
                        h(
                          "div",
                          { className: "fb-grid" },
                          h(
                            "div",
                            { className: "fb-card" },
                            h("div", { className: "fb-card-lbl" }, t.statPatches),
                            h("div", { className: "fb-card-val fb-num" }, summary.patched + " / " + summary.applicable),
                            h("div", { className: "fb-card-sub" }, data.runtimeActiveInHost ? t.runtimeActive : t.runtimeInactive)
                          ),
                          h(
                            "div",
                            { className: "fb-card" },
                            h("div", { className: "fb-card-lbl" }, t.statCache),
                            h("div", { className: "fb-card-val fb-num" }, formatBytes(data.cache && data.cache.totalBytes)),
                            h("div", { className: "fb-card-sub fb-num" }, (data.cache ? data.cache.fileCount : 0) + " " + t.filesUnit)
                          ),
                          h(
                            "div",
                            { className: "fb-card" },
                            h("div", { className: "fb-card-lbl" }, t.statBackup),
                            h("div", { className: "fb-card-val", style: { fontSize: "13px", paddingTop: "3px" } }, data.backupExists ? t.backupOk : t.backupNone),
                            h("div", { className: "fb-card-sub fb-num" }, data.backupSha256 ? data.backupSha256.slice(0, 12) + "…" : "—")
                          )
                        ),
                        notice ? h("div", { className: "fb-banner fb-banner-ok" }, notice) : null,
                        errorInfo
                          ? h(
                              "div",
                              { className: "fb-banner fb-banner-err fb-shake" },
                              h("div", null, t.errPrefix + errorInfo.message),
                              errorInfo.code === "ASAR_LOCKED"
                                ? h(
                                    "div",
                                    { style: { marginTop: "6px" } },
                                    h("div", { style: { fontSize: "11px", color: "var(--fb-fg2)" } }, t.lockedTip),
                                    h("div", { className: "fb-code" }, lockedCmd),
                                    h(
                                      "button",
                                      { type: "button", className: "fb-btn", style: { marginTop: "6px", height: "25px" }, onClick: function () { copyCli(lockedCmd); } },
                                      copied ? t.copied : t.copyCmd
                                    )
                                  )
                                : null,
                              lastActionRef.current
                                ? h(
                                    "button",
                                    {
                                      type: "button",
                                      className: "fb-btn",
                                      style: { marginTop: "6px", marginLeft: errorInfo.code === "ASAR_LOCKED" ? "6px" : "0", height: "25px" },
                                      onClick: function () { runAction(lastActionRef.current.endpoint, lastActionRef.current.opName); },
                                    },
                                    t.retry
                                  )
                                : null
                            )
                          : null,
                        h(
                          "section",
                          { className: "fb-sec" },
                          h("div", { className: "fb-sec-hdr" }, h("span", null, t.pathsTitle)),
                          h(
                            "div",
                            { className: "fb-kv" },
                            h("span", { className: "fb-k" }, t.dshHome),
                            h("span", { className: "fb-v" }, data.dshHome || t.notFound),
                            h("span", { className: "fb-k" }, t.asarPath),
                            h("span", { className: "fb-v" }, data.asarPath || t.notFound),
                            h("span", { className: "fb-k" }, t.backupSha),
                            h("span", { className: "fb-v" }, data.backupSha256 || "—")
                          )
                        ),
                        h(
                          "section",
                          { className: "fb-sec" },
                          h(
                            "div",
                            { className: "fb-sec-hdr" },
                            h("span", null, t.layerATitle),
                            h("span", { className: "fb-num" }, (data.patches || []).filter(function (p) { return p.state === "patched"; }).length + "/" + (data.patches || []).length)
                          ),
                          h(
                            "div",
                            { className: "fb-list" },
                            (data.patches || []).map(function (p) {
                              var d = PATCH_DESC[p.id];
                              return h(
                                "div",
                                { className: "fb-row", key: p.id },
                                h(
                                  "div",
                                  null,
                                  h("div", { className: "fb-row-name" }, p.id),
                                  d ? h("div", { className: "fb-row-desc" }, d[lang] || d.en) : null
                                ),
                                h("span", { className: "fb-badge", "data-st": p.state }, stateLabel(p.state, t))
                              );
                            })
                          )
                        ),
                        h(
                          "section",
                          { className: "fb-sec" },
                          h(
                            "div",
                            { className: "fb-sec-hdr" },
                            h("span", null, t.layerBTitle),
                            h("span", { className: "fb-num" }, (data.pluginPatches || []).filter(function (p) { return p.state === "patched"; }).length + "/" + (data.pluginPatches || []).length)
                          ),
                          h(
                            "div",
                            { className: "fb-list" },
                            (data.pluginPatches || []).map(function (p) {
                              var d = PATCH_DESC[p.id];
                              return h(
                                "div",
                                { className: "fb-row", key: p.id },
                                h(
                                  "div",
                                  null,
                                  h("div", { className: "fb-row-name" }, p.id),
                                  d ? h("div", { className: "fb-row-desc" }, d[lang] || d.en) : null
                                ),
                                h("span", { className: "fb-badge", "data-st": p.state }, stateLabel(p.state, t))
                              );
                            })
                          )
                        ),
                        h(
                          "section",
                          { className: "fb-sec" },
                          h(
                            "div",
                            { className: "fb-sec-hdr" },
                            h("span", null, t.cacheFilesTitle),
                            h("span", { className: "fb-num" }, formatBytes(data.cache && data.cache.totalBytes))
                          ),
                          data.cache && data.cache.files && data.cache.files.length > 0
                            ? h(
                                "div",
                                { className: "fb-list" },
                                data.cache.files.slice(0, 8).map(function (f) {
                                  return h(
                                    "div",
                                    { className: "fb-row", key: f.name },
                                    h("span", { className: "fb-row-name" }, f.name),
                                    h("span", { className: "fb-v fb-num" }, formatBytes(f.bytes))
                                  );
                                })
                              )
                            : h("div", { style: { fontSize: "11.5px", color: "var(--fb-fg3)" } }, t.cacheEmpty)
                        )
                      )
                ),
                h(
                  "footer",
                  { className: "fb-ftr" },
                  h(
                    "button",
                    {
                      type: "button",
                      className: "fb-btn fb-btn-primary",
                      disabled: Boolean(busy),
                      onClick: function () { runAction("/fastboot/apply", "apply"); },
                    },
                    busy === "apply" && showSpinner ? t.working : hasLegacy ? t.upgrade : t.apply
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      className: "fb-btn fb-btn-danger",
                      disabled: Boolean(busy) || !(data && data.backupExists),
                      onClick: function () { runAction("/fastboot/revert", "revert"); },
                    },
                    busy === "revert" && showSpinner ? t.working : t.revert
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      className: "fb-btn",
                      disabled: Boolean(busy),
                      onClick: function () { runAction("/fastboot/clear-cache", "clear"); },
                    },
                    busy === "clear" && showSpinner ? t.working : t.clearCache
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      className: "fb-btn",
                      style: { marginLeft: "auto" },
                      disabled: Boolean(busy),
                      onClick: function () { fetchStatus(); },
                    },
                    t.refresh
                  ),
                  h("div", { className: "fb-hint" }, t.readonlyHint)
                )
              )
            )
          : null
      );
    }

    function ErrorBoundary(props) {
      React.Component.call(this, props);
      this.state = { error: null };
    }
    ErrorBoundary.prototype = Object.create(React.Component.prototype);
    ErrorBoundary.prototype.constructor = ErrorBoundary;
    ErrorBoundary.getDerivedStateFromError = function (error) {
      return { error: error };
    };
    ErrorBoundary.prototype.render = function () {
      if (this.state.error) {
        return null;
      }
      return this.props.children;
    };

    function SafeOverlay() {
      return h(ErrorBoundary, null, h(FastbootApp, null));
    }

    var inject = ["slots", "locale"];

    function apply(ctx) {
      ctxRef = ctx;

      try {
        ctx.effect(function () {
          var tag = document.createElement("style");
          tag.setAttribute("data-dsh-fastboot", "");
          tag.textContent = CSS;
          document.head.appendChild(tag);
          return function () {
            try { tag.remove(); } catch (e) {}
          };
        }, "dsh-fastboot: styles");
      } catch (e) {}

      try {
        ctx.effect(function () {
          var disposers = [];
          var attempts = 0;
          var timer = setInterval(function () {
            attempts += 1;
            if (attempts > 40) {
              clearInterval(timer);
              return;
            }
            try {
              var slots = ctx.get("slots");
              if (!slots || typeof slots.inject !== "function") return;
              disposers.push(
                slots.inject("shell.overlay", function () {
                  return slots.register(
                    {
                      name: "shell.overlay",
                      id: "fastboot",
                      order: 25,
                    },
                    SafeOverlay
                  );
                })
              );
              clearInterval(timer);
            } catch (e) {}
          }, 300);
          return function () {
            clearInterval(timer);
            disposers.forEach(function (fn) {
              try { if (typeof fn === "function") fn(); } catch (e) {}
            });
          };
        }, "dsh-fastboot: shell.overlay");
      } catch (e) {}
    }

    exports.inject = inject;
    exports.apply = apply;
    return module.exports;
  },
});
