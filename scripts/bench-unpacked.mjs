import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {performance} from 'node:perf_hooks';
import assert from 'node:assert/strict';
import { compileCacheEnvironment, compileCacheRoot, validateUnpackedDesktop } from '../lib/launch.mjs';
const [executable, roundsRaw='9', plugin]=process.argv.slice(2);
const exe=validateUnpackedDesktop(executable);
const rounds=Number(roundsRaw);
assert.ok(Number.isSafeInteger(rounds)&&rounds>=1&&rounds<=30,'Use 1–30 pairs');
const runtime=path.join(path.dirname(exe),'resources','app','dsh');
const entry=path.join(runtime,'node_modules','@deepseek-ai','dsh-desktop-host','lib','index.js');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'fastboot-host-bench-'));
const profile=path.join(root,'profiles','desktop');
const cache=compileCacheRoot(root);
const desktopRelease=JSON.parse(fs.readFileSync(path.join(runtime,'desktop-runtime.json'))).release;
const bundles=['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@deepseek-ai/dsh-desktop-host'];
const pkg={name:'dsh-startup-benchmark',private:true,dsh:{profile:{bundles}}};
fs.mkdirSync(profile,{recursive:true});
if(plugin){
 const name='@YFawa/dsh-fastboot', scope=path.join(profile,'node_modules','@YFawa');
 fs.mkdirSync(scope,{recursive:true});
 fs.symlinkSync(path.resolve(plugin),path.join(scope,'dsh-fastboot'),'junction');
 bundles.push(name); pkg.dependencies={[name]:'link:'+path.resolve(plugin)};
}
fs.writeFileSync(path.join(profile,'package.json'),JSON.stringify(pkg));
fs.writeFileSync(path.join(profile,'cordis.yml'),'[]\n');
fs.writeFileSync(path.join(profile,'cordis.patch.yml'),'[]\n');
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(DSH_|NODE_|ELECTRON_|DEEPSEEK_)/i.test(k)));
Object.assign(env,{ELECTRON_RUN_AS_NODE:'1',DSH_HOME:root,DSH_AGENTS_HOME:path.join(root,'agents'),DSH_TELEMETRY_DISABLED:'1'});
function run(mode, verify=false){
 return new Promise((resolve,reject)=>{
  const secret=randomBytes(32).toString('base64url');
  const childEnv=mode==='cache'?compileCacheEnvironment(cache,env):env;
  const start=performance.now();
  const child=spawn(exe,['--expose-internals',entry,runtime,profile,''],{cwd:profile,env:childEnv,stdio:['ignore','pipe','pipe','ipc'],windowsHide:true});
  let out='', ready=false, started=false, checked=!verify, complete=false, failure, sample;
  const timer=setTimeout(()=>{failure??=Error('timed out: '+out.slice(-3000)); child.kill();},25000);
  child.stdout.on('data',b=>{out=(out+b).slice(-4500)});
  child.stderr.on('data',b=>{out=(out+b).slice(-4500)});
  child.on('error',e=>{failure=e;clearTimeout(timer);reject(e)});
  const stop=()=>child.connected&&child.send({type:'shutdown'});
  child.on('message',async msg=>{
   if(msg.type==='starting'){
    started=true;
    child.send({type:'desktop-auth',secret});
   } else if(msg.type==='ready'&&!ready){
    ready=true;
    sample=performance.now()-start;
    if(verify)try{
      const res=await fetch(new URL('/fastboot/status',msg.url),{signal:AbortSignal.timeout(5000)});
      assert.ok([401,403].includes(res.status));
      const allowed=await fetch(new URL('/fastboot/status',msg.url),{headers:{cookie:'dsh-desktop-session='+secret},signal:AbortSignal.timeout(5000)});
      assert.equal(allowed.status,200);
      const status=await allowed.json();
      assert.equal(status.ok,true);
      assert.ok(!status.asarPath);
      assert.equal(status.nodeCompileCache.active,mode==='cache');
      assert.equal(status.nodeCompileCache.managed,mode==='cache');
      checked=true;
    }catch(e){failure=e;}
    stop();
   } else if(msg.type==='shutdown-complete'){
    complete=true;
   } else if(msg.type==='fatal'){
    failure=Error('Host reported fatal: '+msg.message);
    stop();
   }
  });
  child.once('exit',(code,signal)=>{
   clearTimeout(timer);
   if(failure) reject(failure);
   else if(code!==0||signal||!started||!ready||!checked||!complete||/skipped bundle/i.test(out)) reject(Error('Host did not complete normally: '+JSON.stringify({code,signal,started,ready,checked,complete})+' '+out.slice(-3500)));
   else resolve(sample);
  });
 });
}
const median=list=>[...list].sort((a,b)=>a-b)[Math.floor(list.length/2)];
try{
 console.log('DSH Desktop Host',desktopRelease.version,'fresh processes, spawn to authenticated ready, three bundled layers'+(plugin?' + Fastboot':''));
 const baselineWarm=await run('baseline',Boolean(plugin));
 const first=await run('cache',Boolean(plugin));
 const files=fs.existsSync(cache)?fs.readdirSync(cache,{recursive:true,withFileTypes:true}).filter(e=>e.isFile()).length:0;
 assert.ok(files>0,'Runtime did not write compile cache');
 console.log('prime (not in measurements)',{baselineMs:Math.round(baselineWarm),firstCacheMs:Math.round(first),cacheFiles:files});
 const samples=[];
 for(let i=0;i<rounds;i++) {
   const row={};
   for(const mode of i%2?['cache','baseline']:['baseline','cache']){
     row[mode]=await run(mode);
   }
   samples.push(row);
   console.log(i+1,Math.round(row.baseline),Math.round(row.cache));
 }
 const a=median(samples.map(x=>x.baseline)),b=median(samples.map(x=>x.cache)), win=samples.filter(x=>x.cache<x.baseline).length;
 console.log(JSON.stringify({rounds:samples.length,baselineP50:Math.round(a),cacheP50:Math.round(b),percent:Math.round((1-b/a)*1000)/10,wins:win}));
}finally{
 const absolute = fs.realpathSync.native(root);
 assert.equal(path.dirname(absolute),fs.realpathSync.native(os.tmpdir()),'Refuse to clean a fixture outside the temporary directory');
 assert.match(path.basename(absolute),/^fastboot-host-bench-/);
 fs.rmSync(absolute,{recursive:true,force:true,maxRetries:5,retryDelay:150});
}
