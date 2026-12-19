/**
 * Patch catalog for @YFawa/dsh-fastboot.
 *
 * Layer A (13 patches): In-place, byte-length-preserving patches inside app.asar.
 *   Zero ASAR header/offset mutations. Every replacement is space-padded to exact
 *   original byte length and uses a dynamic cross-platform runtime loader
 *   resolving `<DSH_HOME>/storages/.fastboot/rt.cjs`.
 *
 * Layer B (4 optional patches): Local profile env & heavy third-party plugin
 *   lazy-loading / AST-cache patches. Automatically skipped as `not-applicable`
 *   if the corresponding third-party plugin is not installed.
 */

import path from 'node:path';

export const FB_RT =
  '(globalThis.__dshFB??=(g=>g("module").createRequire(process.execPath)((process.env.DSH_HOME||g("os").homedir()+"/.dsh")+"/storages/.fastboot/rt.cjs"))(process.getBuiltinModule))';

export const ASAR_PATCHES = [
  {
    id: 'non-blocking-mcp',
    layer: 'A',
    file: 'dsh/node_modules/@deepseek-ai/dsh-mcp-client/lib/index.js',
    original:
      '\tconst outcome = await connection.ready;\n' +
      '\tif (outcome.error !== void 0 && config.failOnStartupError) throw new Error(`mcp-client(${config.serverName}): initial connection or tool synchronization failed`, { cause: outcome.error });',
    replacement:
      '\tif(config.failOnStartupError){const e=(await connection.ready).error;if(e)throw new Error(`mcp-client(${config.serverName}): initial connection or tool synchronization failed`,{cause:e});}else connection.ready.catch(()=>{});',
  },
  {
    id: 'lazy-mcp-schema',
    layer: 'A',
    file: 'dsh/node_modules/@deepseek-ai/dsh-mcp-client/lib/index.js',
    original:
      'function compileOutputCheck(validators, tool) {\n' +
      '\tif (tool.outputSchema === void 0) return void 0;\n' +
      '\tlet validate;\n' +
      '\ttry {\n' +
      '\t\tvalidate = validators.getValidator(tool.outputSchema);\n' +
      '\t} catch (error) {\n' +
      '\t\treturn { compileError: describeError(error) };\n' +
      '\t}\n' +
      '\treturn { check(structured) {\n' +
      '\t\tif (structured === void 0) return "the tool has an output schema but returned no structured content";\n' +
      '\t\ttry {\n' +
      '\t\t\tconst result = validate(structured);\n' +
      '\t\t\treturn result.valid ? void 0 : `structured content does not match the output schema: ${result.errorMessage}`;\n' +
      '\t\t} catch (error) {\n' +
      '\t\t\treturn `structured content could not be validated: ${describeError(error)}`;\n' +
      '\t\t}\n' +
      '\t} };\n' +
      '}',
    replacement:
      'function compileOutputCheck(validators,tool){\n' +
      'if(tool.outputSchema===void 0)return void 0;\n' +
      'let v,e;\n' +
      'return{check(s){\n' +
      'if(s===void 0)return "the tool has an output schema but returned no structured content";\n' +
      'if(!v&&!e)try{v=validators.getValidator(tool.outputSchema);}catch(x){e=describeError(x);}\n' +
      'if(e)return `structured content could not be validated: ${e}`;\n' +
      'try{const r=v(s);return r.valid?void 0:`structured content does not match the output schema: ${r.errorMessage}`;}\n' +
      'catch(x){return `structured content could not be validated: ${describeError(x)}`;}\n' +
      '}};\n' +
      '}',
  },
  {
    id: 'parallel-boot-nav',
    layer: 'A',
    file: 'lib/main.js',
    original:
      '\t\t\tawait navigateMain(applicationUrl);\n' +
      '\t\t\tawait backend.start(async () => {\n' +
      '\t\t\t\tawait Promise.all([manager.applyRelease(), prepareHostEnvironment()]);\n' +
      '\t\t\t});',
    replacement:
      '\t\t\tawait Promise.all([navigateMain(applicationUrl),backend.start(async()=>{await Promise.all([manager.applyRelease(),prepareHostEnvironment()]);})]);',
  },
  {
    id: 'instant-window-show',
    layer: 'A',
    file: 'lib/main.js',
    original:
      '\t\tconst window = createWindow(appPreload, false, true);',
    replacement:
      '\t\tconst window = createWindow(appPreload, true, true);',
  },
  {
    id: 'plugin-manager-read-bundles-cache',
    layer: 'A',
    file: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js',
    original:
      '\t\t/** The bundle inventory before update eligibility; each name is read independently of the others. */\n' +
      '\t\treadBundles(only) {\n' +
      '\t\t\tconst { manifest, exemptions, installation } = readProfileState(() => ({\n' +
      '\t\t\t\tmanifest: readProfileManifest("dsh", this.profile.dir),\n' +
      '\t\t\t\texemptions: readProfileVersionExemptions(this.profile.dir),\n' +
      '\t\t\t\tinstallation: JSON.parse(readFileSync(this.profile.installAnchor, "utf8"))\n' +
      '\t\t\t}));\n' +
      '\t\t\tconst selected = bundleSelection(manifest);\n' +
      '\t\t\tconst recorded = manifest.dependencies ?? {};\n' +
      '\t\t\tconst dependencies = Object.keys(recorded);\n' +
      '\t\t\tconst catalog = new Map(OFFICIAL_ON_DEMAND_CATALOG.map((entry) => [entry.packageName, entry]));\n' +
      '\t\t\tconst names = [...new Set([\n' +
      '\t\t\t\t...selected,\n' +
      '\t\t\t\t...dependencies,\n' +
      '\t\t\t\t...Object.keys(installation.dependencies ?? {}),\n' +
      '\t\t\t\t...catalog.keys()\n' +
      '\t\t\t])].filter((name) => only?.has(name) ?? true);',
    replacement:
      '\t\treadBundles(o){return ' + FB_RT + '.readBundlesCached(this,o,x=>this._rb(x));}\n' +
      '\t\t_rb(only){\n' +
      '\t\t\tconst{manifest,exemptions,installation}=readProfileState(()=>({manifest:readProfileManifest("dsh",this.profile.dir),exemptions:readProfileVersionExemptions(this.profile.dir),installation:JSON.parse(readFileSync(this.profile.installAnchor,"utf8"))}));\n' +
      '\t\t\tconst selected=bundleSelection(manifest),recorded=manifest.dependencies??{},dependencies=Object.keys(recorded),catalog=new Map(OFFICIAL_ON_DEMAND_CATALOG.map(e=>[e.packageName,e])),names=[...new Set([...selected,...dependencies,...Object.keys(installation.dependencies??{}),...catalog.keys()])].filter(n=>only?.has(n)??true);',
  },
  {
    id: 'plugin-manager-change-invalidate',
    layer: 'A',
    file: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js',
    original:
      '\t\tasync change(operation, request, reason, identity) {\n' +
      '\t\t\tconst id = randomUUID();\n' +
      '\t\t\tconst target = identity === void 0 ? this.operationTarget(reason, request.target) : identity.target;\n' +
      '\t\t\tconst version = identity === void 0 ? this.operationVersion(reason, reason === "plugin" ? request.target : target) : identity.version;',
    // Keep the exact v1.0.3 bytes recognizable for verified upgrade/revert.
    replacement:
      'change(...a){return this._fc(...a).finally(()=>globalThis.__dshFB?.i())}' +
      'async _fc(operation,request,reason,identity){const id=randomUUID(),_i=identity,_r=reason,target=_i===void 0?this.operationTarget(_r,request.target):_i.target,version=_i===void 0?this.operationVersion(_r,_r==="plugin"?request.target:target):_i.version;',
    previous:
      '\t\tasync change(operation,request,reason,identity){\n' +
      '\t\t\tglobalThis.__dshFB?.invalidateBundles();\n' +
      '\t\t\tconst id=randomUUID(),target=identity===void 0?this.operationTarget(reason,request.target):identity.target,version=identity===void 0?this.operationVersion(reason,reason==="plugin"?request.target:target):identity.version;',
  },
  {
    id: 'app-boot-read-plugin-meta-cache',
    layer: 'A',
    file: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js',
    original:
      '* @param specifier - configured plugin module name, including any package subpath.\n' +
      '* @param parentURL - owning Loader tree\'s module-resolution base.\n' +
      '* @returns display fields and any resource diagnostic, or undefined for non-package specifiers or absent metadata.\n' +
      '*/\n' +
      'function readPluginMeta(specifier, parentURL) {',
    replacement:
      '*/\nfunction readPluginMeta(s,p){return ' + FB_RT + '.readPluginMetaCached(s,p,_m);}function _m(specifier,parentURL){',
  },
  {
    id: 'app-boot-load-profile-cache',
    layer: 'A',
    file: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js',
    original:
      '* @param binName - the diagnostic prefix on thrown errors.\n' +
      '* @param dir - absolute profile package directory.\n' +
      '* @param installAnchor - absolute path of the owning dsh app\'s package.json.\n' +
      '* @param options - `userLayer: false` skips reading `cordis.patch.yml`.\n' +
      '* @returns the successfully loaded bundle layers and optional user patch layer.\n' +
      '*/\n' +
      'function loadProfileDirectory(binName, dir, installAnchor, options = {}) {',
    replacement:
      '*/\nfunction loadProfileDirectory(a,b,c,d){return ' + FB_RT + '.loadProfileDirCached(a,b,c,d,()=>_l(a,b,c,d));}function _l(binName,dir,installAnchor,options={}){',
  },
  {
    id: 'app-boot-runtime-resolution-cache',
    layer: 'A',
    file: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js',
    original:
      '* Compute the runtime resolution without writing module-resolution files.\n' +
      '* @param options - installation anchor, optional loaded profile, and Harness home.\n' +
      '* @returns the complete immutable runtime resolution.\n' +
      '*/\n' +
      'async function createRuntimeResolution(options) {\n' +
      '\tconst { installAnchor, profile, home = resolveDshHome() } = options;\n' +
      '\tconst profilesDir = join(home, PROFILES_DIR);\n' +
      '\tconst manifest = readOptionalProfileManifest(profile);\n' +
      '\tconst { packageNames, packageDirs, declarers, versions } = collectInstallationScopePackages(installAnchor, new Set(profile?.skippedBundles.map((skipped) => skipped.packageName)));\n' +
      '\tconst profileDeclarers = /* @__PURE__ */ new Map();\n' +
      '\tconst profileVersions = /* @__PURE__ */ new Map();',
    replacement:
      '*/\nasync function createRuntimeResolution(o){return ' + FB_RT + '.createRuntimeResolutionCached(o,ProfileRuntimeResolution,resolveDshHome,()=>_r(o));}async function _r(options){\n' +
      '\tconst{installAnchor,profile,home=resolveDshHome()}=options,profilesDir=join(home,PROFILES_DIR),manifest=readOptionalProfileManifest(profile),{packageNames,packageDirs,declarers,versions}=collectInstallationScopePackages(installAnchor,new Set(profile?.skippedBundles.map(s=>s.packageName))),profileDeclarers=new Map(),profileVersions=new Map();',
  },
  {
    id: 'client-modules-combo-cache',
    layer: 'A',
    file: 'dsh/node_modules/@deepseek-ai/dsh-client-modules/lib/index.js',
    original:
      'function lazyBody(produce) {\n' +
      '\tlet result;\n' +
      '\treturn () => {\n' +
      '\t\tresult ??= Promise.resolve().then(produce).catch((error) => {\n' +
      '\t\t\tresult = void 0;\n' +
      '\t\t\tthrow error;\n' +
      '\t\t});\n' +
      '\t\treturn result;\n' +
      '\t};\n' +
      '}\n' +
      '/** Derive one combo revision from the ordered immutable row revisions. */\n' +
      'function comboRevision(resources) {\n' +
      '\treturn framedHash("combo", resources.flatMap((resource) => [resource.id, resource.rev]));\n' +
      '}\n' +
      '/** Concatenate one or more factory registrations without reading or composing source maps. */\n' +
      'function buildComboScript(resources, sourceMapUrl) {\n' +
      '\tlet source = "";\n' +
      '\tfor (const resource of resources) source += `${prepareSource(resource).source};\\n`;\n' +
      '\treturn comboScript(source, sourceMapUrl);\n' +
      '}',
    replacement:
      'function lazyBody(p){return ' + FB_RT + '.lazyBodyTTL(p,15000);}\n' +
      'function comboRevision(r){return framedHash("combo",r.flatMap(x=>[x.id,x.rev]));}\n' +
      'function buildComboScript(r,u){return ' + FB_RT + '.buildComboScriptCached(r,u,(a,b)=>{let s="";for(const x of a)s+=`${prepareSource(x).source};\\n`;return comboScript(s,b);});}',
  },
  {
    id: 'client-modules-lazy-bundle',
    layer: 'A',
    file: 'dsh/node_modules/@deepseek-ai/dsh-client-modules/lib/index.js',
    original:
      'function buildCombo(records, sourceMapOf, revision) {\n' +
      '\tconst resources = records.map((record) => ({\n' +
      '\t\tid: record.entry.id,\n' +
      '\t\trev: record.entry.rev,\n' +
      '\t\tclientPath: record.meta.clientPath,\n' +
      '\t\tfileName: "client.js",\n' +
      '\t\tbundle: record.bundle\n' +
      '\t}));',
    replacement:
      'function buildCombo(records,sourceMapOf,revision){\n' +
      '\tconst resources=records.map(r=>({id:r.entry.id,rev:r.entry.rev,clientPath:r.meta.clientPath,fileName:"client.js",get bundle(){return r.bundle;}}));',
  },
  {
    id: 'client-modules-lazy-read',
    layer: 'A',
    file: 'dsh/node_modules/@deepseek-ai/dsh-client-modules/lib/index.js',
    original:
      '\t\tthis.table.set(packageName, {\n' +
      '\t\t\tentry,\n' +
      '\t\t\tisolation: source.isolation,\n' +
      '\t\t\tloaderName: source.loaderName,\n' +
      '\t\t\tsourceKey: source.sourceKey,\n' +
      '\t\t\tmeta: source.meta,\n' +
      '\t\t\tbundle: this.readClientBundle(packageName, clientPath, () => readFileSync(clientPath)),\n' +
      '\t\t\tbaseline\n' +
      '\t\t});',
    replacement:
      '\t\tlet _b;\n' +
      '\t\tthis.table.set(packageName,{entry,isolation:source.isolation,loaderName:source.loaderName,sourceKey:source.sourceKey,meta:source.meta,get bundle(){return _b??readFileSync(clientPath);},set bundle(v){_b=v;},baseline});',
  },
  {
    id: 'client-modules-stable-asar-baseline',
    layer: 'A',
    file: 'dsh/node_modules/@deepseek-ai/dsh-client-modules/lib/index.js',
    original:
      '\t/** Capture the bundle stats before reading its bytes. */\n' +
      '\tcaptureArtifactBaseline(clientPath) {\n' +
      '\t\tconst bundle = statSync(clientPath);\n' +
      '\t\treturn {\n' +
      '\t\t\tpath: clientPath,\n' +
      '\t\t\tmtimeMs: bundle.mtimeMs,\n' +
      '\t\t\tctimeMs: bundle.ctimeMs,\n' +
      '\t\t\tsize: bundle.size\n' +
      '\t\t};\n' +
      '\t}',
    replacement:
      '\tcaptureArtifactBaseline(p){return ' + FB_RT + '.bs(p);}',
  },
];

// Pin the supported module revisions by complete source, including the export.
// No vendor release number alone guarantees an unchanged module.
const chromiumExport = "export const chromium = require('playwright-core').chromium;";
const playwrightSources = new Set([
  chromiumExport,
  "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\n" + chromiumExport,
]);

export function buildPluginPatches(profileDir) {
  const nm = path.join(profileDir, 'node_modules');
  return [
    {
      id: 'plugin-cost-meter-ast-cache',
      layer: 'B',
      file: path.join(nm, 'dsh-cost-meter', 'lib', 'bootstrap.js'),
      marker: '/*dsh-fastboot:ast-cache*/',
      transform(src) {
        const target =
          'let l=y=>y.map(t=>{let s=Q(t,{throwIfNoEntry:!1});return s?[s.size,s.mtimeMs,s.ctimeMs].join(":"):"missing"}).join(":"),m=n.get(r);if(m?.result.version===o.version&&l(m.paths)===m.revision)return m.result;let{modules:g,paths:u,fingerprint:d}=V(r);for(let{source:y,kind:t}of g)G(y,t);let h={script:r,version:o.version,fingerprint:d};return n.set(r,{paths:u,revision:l(u),result:h}),n.size>8&&n.delete(n.keys().next().value),h';
        if (!src.includes(target)) return null;
        const replacement =
          '/*dsh-fastboot:ast-cache*/let l=y=>y.map(t=>{let s=Q(t,{throwIfNoEntry:!1});return s?[s.size,s.mtimeMs,s.ctimeMs].join(":"):"missing"}).join(":"),m=n.get(r);if(m?.result.version===o.version&&l(m.paths)===m.revision)return m.result;let __cf=Ne(te(),"storages","cost-meter",".billion-ast-cache.json");try{let __d=JSON.parse(Ie(__cf,"utf8"));if(__d&&__d.script===r&&__d.version===o.version&&Array.isArray(__d.paths)&&l(__d.paths)===__d.revision){n.set(r,{paths:__d.paths,revision:__d.revision,result:__d.result});return __d.result}}catch{}let{modules:g,paths:u,fingerprint:d}=V(r);for(let{source:y,kind:t}of g)G(y,t);let h={script:r,version:o.version,fingerprint:d},__rev=l(u);try{let __fs=we("node:fs");__fs.mkdirSync(T(__cf),{recursive:!0});__fs.writeFileSync(__cf,JSON.stringify({script:r,version:o.version,paths:u,revision:__rev,result:h}),"utf8")}catch{}return n.set(r,{paths:u,revision:__rev,result:h}),n.size>8&&n.delete(n.keys().next().value),h';
        return src.replace(target, replacement);
      },
    },
    {
      id: 'plugin-douyin-lazy-playwright',
      layer: 'B',
      file: path.join(nm, 'dsh-douyin-browser-local', 'playwright-runtime.mjs'),
      marker: '/*dsh-fastboot:lazy-pw*/',
      incompatibleReason: 'unsupported Playwright module structure or exports (expected chromium only)',
      isPatched(src) {
        return src === this.transform(chromiumExport);
      },
      transform(src) {
        if (!playwrightSources.has(src.replace(/\r\n/g, '\n').trim())) return null;
        return (
          "/*dsh-fastboot:lazy-pw*/\n" +
          "import { createRequire } from 'node:module';\n" +
          "const require = createRequire(import.meta.url);\n" +
          "let _pw;\n" +
          "function loadPw() {\n" +
          "  if (_pw) return _pw;\n" +
          "  try { _pw = require('playwright-core'); }\n" +
          "  catch (error) {\n" +
          "    if (error.code !== 'MODULE_NOT_FOUND') throw error;\n" +
          "    _pw = createRequire(require.resolve('@playwright/mcp/package.json'))('playwright-core');\n" +
          "  }\n" +
          "  return _pw;\n" +
          "}\n" +
          "export const chromium = new Proxy({}, {\n" +
          "  get(_t, prop) { const c = loadPw().chromium; const v = c[prop]; return typeof v === 'function' ? v.bind(c) : v; },\n" +
          "  has(_t, prop) { return prop in loadPw().chromium; },\n" +
          "  ownKeys() { return Reflect.ownKeys(loadPw().chromium); },\n" +
          "  getOwnPropertyDescriptor(_t, prop) { return Object.getOwnPropertyDescriptor(loadPw().chromium, prop); }\n" +
          "});\n"
        );
      },
    },
    {
      id: 'plugin-better-input-lazy-conv',
      layer: 'B',
      file: path.join(nm, 'dsh-better-input', 'lib', 'index.js'),
      marker: '/*dsh-fastboot:lazy-conv*/',
      transform(src) {
        const oldImports =
          'import mammoth from "mammoth";\n' +
          'import TurndownService from "turndown";\n' +
          'import Papa from "papaparse";\n' +
          'import * as XLSX from "xlsx";\n' +
          'import JSZip from "jszip";\n' +
          'import { XMLParser } from "fast-xml-parser";\n' +
          'import { DOMMatrix, ImageData, Path2D, createCanvas } from "@napi-rs/canvas";';
        if (!src.includes(oldImports)) return null;

        let out = src.replace(
          oldImports,
          '/*dsh-fastboot:lazy-conv*/\n' +
          'let __mammoth, __TurndownService, __Papa, __XLSX, __JSZip, __XMLParser, __canvas;\n' +
          'const __getMammoth = async () => (__mammoth ??= (await import("mammoth")).default);\n' +
          'const __getTurndown = async () => (__TurndownService ??= (await import("turndown")).default);\n' +
          'const __getPapa = async () => (__Papa ??= (await import("papaparse")).default);\n' +
          'const __getXLSX = async () => (__XLSX ??= await import("xlsx"));\n' +
          'const __getJSZip = async () => (__JSZip ??= (await import("jszip")).default);\n' +
          'const __getXMLParser = async () => (__XMLParser ??= (await import("fast-xml-parser")).XMLParser);\n' +
          'const __getCanvas = async () => { if (!__canvas) { __canvas = await import("@napi-rs/canvas"); globalThis.DOMMatrix ??= __canvas.DOMMatrix; globalThis.Path2D ??= __canvas.Path2D; globalThis.ImageData ??= __canvas.ImageData; } return __canvas; };'
        );

        const pairs = [
          [
            'const turndown$2 = new TurndownService({\n\theadingStyle: "atx",\n\tbulletListMarker: "-",\n\tcodeBlockStyle: "fenced",\n\temDelimiter: "*"\n});\nconst docxConverter = async (_filePath, data) => {\n\tconst { value: rawHtml } = await mammoth.convertToHtml({ buffer: Buffer.from(data) });\n\tconst html = rawHtml.replace(/<img\\b[^>]*>/gi, " ");\n\tconst markdown = turndown$2.turndown(html).trim();',
            'let turndown$2;\nconst docxConverter = async (_filePath, data) => {\n\tconst mammoth = await __getMammoth();\n\tturndown$2 ??= new (await __getTurndown())({ headingStyle: "atx", bulletListMarker: "-", codeBlockStyle: "fenced", emDelimiter: "*" });\n\tconst { value: rawHtml } = await mammoth.convertToHtml({ buffer: Buffer.from(data) });\n\tconst html = rawHtml.replace(/<img\\b[^>]*>/gi, " ");\n\tconst markdown = turndown$2.turndown(html).trim();',
          ],
          [
            'const turndown$1 = new TurndownService({\n\theadingStyle: "atx",\n\tbulletListMarker: "-",\n\tcodeBlockStyle: "fenced",\n\temDelimiter: "*"\n});\nconst htmlConverter = async (_filePath, data) => {\n\tconst cleaned = new TextDecoder("utf-8", { fatal: false }).decode(data).replace(/<script[\\s\\S]*?<\\/script>/gi, " ").replace(/<style[\\s\\S]*?<\\/style>/gi, " ").replace(/<(img|video|audio|svg)\\b[^>]*>/gi, " ").replace(/<\\/head>/gi, " ");\n\tconst markdown = turndown$1.turndown(cleaned).trim();',
            'let turndown$1;\nconst htmlConverter = async (_filePath, data) => {\n\tturndown$1 ??= new (await __getTurndown())({ headingStyle: "atx", bulletListMarker: "-", codeBlockStyle: "fenced", emDelimiter: "*" });\n\tconst cleaned = new TextDecoder("utf-8", { fatal: false }).decode(data).replace(/<script[\\s\\S]*?<\\/script>/gi, " ").replace(/<style[\\s\\S]*?<\\/style>/gi, " ").replace(/<(img|video|audio|svg)\\b[^>]*>/gi, " ").replace(/<\\/head>/gi, " ");\n\tconst markdown = turndown$1.turndown(cleaned).trim();',
          ],
          [
            'const { data: rows, errors } = Papa.parse(decoded, {',
            'const { data: rows, errors } = (await __getPapa()).parse(decoded, {',
          ],
          [
            'const xlsxConverter = async (filePath, data) => {\n\tconst isXls = /\\.xls$/i.test(filePath);\n\tconst workbook = XLSX.read(data, {',
            'const xlsxConverter = async (filePath, data) => {\n\tconst XLSX = await __getXLSX();\n\tconst isXls = /\\.xls$/i.test(filePath);\n\tconst workbook = XLSX.read(data, {',
          ],
          [
            'const xmlParser$1 = new XMLParser({\n\tignoreAttributes: false,\n\tattributeNamePrefix: "@_",\n\tisArray: () => false\n});',
            'let xmlParser$1;',
          ],
          [
            'const pptxConverter = async (_filePath, data) => {\n\tconst zip = await JSZip.loadAsync(data);',
            'const pptxConverter = async (_filePath, data) => {\n\tconst JSZip = await __getJSZip();\n\txmlParser$1 ??= new (await __getXMLParser())({ ignoreAttributes: false, attributeNamePrefix: "@_", isArray: () => false });\n\tconst zip = await JSZip.loadAsync(data);',
          ],
          [
            'const turndown = new TurndownService({\n\theadingStyle: "atx",\n\tbulletListMarker: "-",\n\tcodeBlockStyle: "fenced",\n\temDelimiter: "*"\n});',
            'let turndown;',
          ],
          [
            'const epubConverter = async (_filePath, data) => {\n\tconst zip = await JSZip.loadAsync(data);',
            'const epubConverter = async (_filePath, data) => {\n\tconst JSZip = await __getJSZip();\n\tturndown ??= new (await __getTurndown())({ headingStyle: "atx", bulletListMarker: "-", codeBlockStyle: "fenced", emDelimiter: "*" });\n\tconst zip = await JSZip.loadAsync(data);',
          ],
          [
            'const xmlParser = new XMLParser({\n\tignoreAttributes: false,\n\tattributeNamePrefix: "@_",\n\tprocessEntities: true,\n\tisArray: () => false\n});',
            'let xmlParser;',
          ],
          [
            'const xmlConverter = async (_filePath, data) => {\n\tconst decoded = new TextDecoder("utf-8", { fatal: false }).decode(data);\n\treturn {\n\t\tsuccess: true,\n\t\tformat: "xml",\n\t\tmarkdown: renderValue(xmlParser.parse(decoded), 0).trim(),',
            'const xmlConverter = async (_filePath, data) => {\n\txmlParser ??= new (await __getXMLParser())({ ignoreAttributes: false, attributeNamePrefix: "@_", processEntities: true, isArray: () => false });\n\tconst decoded = new TextDecoder("utf-8", { fatal: false }).decode(data);\n\treturn {\n\t\tsuccess: true,\n\t\tformat: "xml",\n\t\tmarkdown: renderValue(xmlParser.parse(decoded), 0).trim(),',
          ],
          [
            'const zipConverter = async (_filePath, data) => {\n\tconst zip = await JSZip.loadAsync(data);',
            'const zipConverter = async (_filePath, data) => {\n\tconst JSZip = await __getJSZip();\n\tconst zip = await JSZip.loadAsync(data);',
          ],
          [
            'globalThis.DOMMatrix ??= DOMMatrix;\nglobalThis.Path2D ??= Path2D;\nglobalThis.ImageData ??= ImageData;',
            '// DOMMatrix/Path2D/ImageData initialized lazily in renderPdfPages via __getCanvas()',
          ],
          [
            'async function renderPdfPages(data) {\n\tconst { getDocument } = await import("pdfjs-dist/legacy/build/pdf.js");',
            'async function renderPdfPages(data) {\n\tconst { createCanvas } = await __getCanvas();\n\tconst { getDocument } = await import("pdfjs-dist/legacy/build/pdf.js");',
          ],
          [
            'async function extractPptxImages(data) {\n\tconst zip = await JSZip.loadAsync(data);',
            'async function extractPptxImages(data) {\n\tconst JSZip = await __getJSZip();\n\tconst zip = await JSZip.loadAsync(data);',
          ],
        ];

        for (const [a, b] of pairs) {
          if (!out.includes(a)) return null;
          out = out.replace(a, b);
        }
        return out;
      },
    },
  ];
}
