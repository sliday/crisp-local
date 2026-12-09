// A human opens this fixture in an already running Chrome-family browser. No launcher.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const files = new URL('./', import.meta.url), extension = new URL('../../extension/', files);
function tool(name) {
  for (const exe of [process.env[name.toUpperCase()], name, `/opt/homebrew/bin/${name}`].filter(Boolean)) {
    try { execFileSync(exe, ['-version'], {stdio:'ignore'}); return exe; } catch {}
  }
  throw Error(`${name} missing; set ${name.toUpperCase()} to its executable.`);
}
const probe = tool('ffprobe'), decode = tool('ffmpeg');
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'crisp-synthetic-engine-'));
process.env.CRISP_HOME = path.join(temp, 'receiver'); // Must precede both production module imports.
let receiver, app, origin, ttl;
let cleaning;
function cleanup() { return cleaning ??= (async () => {
  clearTimeout(ttl);
  for (const s of [app, receiver]) if (s?.listening) {
    const closed = once(s, 'close'); s.close(); s.closeAllConnections(); await closed;
  }
  await fs.rm(temp, {recursive:true, force:true});
})(); }
for (const signal of ['SIGINT','SIGTERM','SIGHUP']) process.once(signal, () => { void cleanup(); });

// Probe decodes and counts frames. Decode again for level measurements, not merely a container header.
function track(file) {
  const args = ['-v','error','-select_streams','a:0','-count_frames','-show_entries','stream=codec_name,nb_read_frames','-of','json',file];
  const [s] = JSON.parse(execFileSync(probe, args, {timeout:15000})).streams;
  assert.equal(s?.codec_name, 'opus'); assert.ok(Number(s.nb_read_frames) > 10, 'too few decoded Opus frames');
  const raw = execFileSync(decode, ['-nostdin','-v','error','-xerror','-i',file,'-ac','1','-ar','16000','-f','f32le','pipe:1'], {maxBuffer:8e6,timeout:15000});
  const seconds = raw.length / 64000;
  function rms(a,b) {
    const start=Math.ceil(a*16000), end=Math.min(Math.floor(b*16000),raw.length/4);
    assert.ok(end-start > 3200,'too few samples for requested audio window');
    let sum=0; for(let i=start;i<end;i++) sum += raw.readFloatLE(i*4)**2;
    return Math.sqrt(sum/(end-start));
  }
  return {frames:Number(s.nb_read_frames), seconds, rms};
}
async function read(req, limit) {
  const parts=[]; let n=0;
  for await (const chunk of req) { n+=chunk.length; if(n>limit) throw Error('Fixture body too large'); parts.push(chunk); }
  return Buffer.concat(parts,n);
}
try {
  const {listen} = await import('../../lib/host.mjs');
  const {init, dir, list, home} = await import('../../lib/store.mjs');
  assert.equal(home,process.env.CRISP_HOME);
  const key = await init(), queued = new Set();
  receiver = await listen({port:0, queue:id=>queued.add(id)}); // No pipeline, review, inference or production service.
  const privateBase = `http://127.0.0.1:${receiver.address().port}`;
  const headers = {
    'Cache-Control':'no-store','X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer',
    'Permissions-Policy':'microphone=(), camera=(), display-capture=()',
    'Content-Security-Policy':"default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  };
  const sessionPath = /^\/sessions(?:\/[a-f0-9-]{36}(?:\/(?:finish|(?:me|remote)\/(?:0|[1-9]\d{0,4})))?)?$/;
  const modules = /^(?:background-recorder|inbound-source|store|delivery|dsp\/(?:nodes|worklet|engine|werman-engine))\.js$|^dsp\/(?:rnnoise|werman)\.wasm$/;
  const verified = new Set();
  app = http.createServer(async(req,res) => {
    const send=(code,type,data)=>{res.writeHead(code,{...headers,'Content-Type':type});res.end(data);};
    const json=(code,value)=>send(code,'application/json',JSON.stringify(value));
    try {
      if (`http://${req.headers.host}`!==origin || (req.headers.origin && req.headers.origin!==origin) ||
          req.headers['sec-fetch-site']==='cross-site') return json(403,{error:'Local fixture only'});
      const p=req.url;
      if(req.method==='GET') {
        if(p==='/') return send(200,'text/html; charset=utf-8',await fs.readFile(new URL('engine-fixture.html',files)));
        if(p==='/engine-fixture.js') return send(200,'text/javascript',await fs.readFile(new URL('engine-fixture.js',files)));
        if(p.startsWith('/extension/')&&modules.test(p.slice(11))) return send(200,p.endsWith('.wasm')?'application/wasm':'text/javascript',await fs.readFile(new URL(p.slice(11),extension)));
      }
      if(req.headers.origin!==origin) return json(403,{error:'Same-origin browser request required'});
      if(p.startsWith('/receiver/') && sessionPath.test(p.slice(9)) && ['POST','PUT','GET'].includes(req.method)) {
        if(req.headers.authorization!=='Bearer synthetic-fixture-only') return json(401,{error:'Expected simulated pairing'});
        const body=req.method==='GET'?undefined:await read(req,2*1024*1024);
        const r=await fetch(privateBase+p.slice(9), {method:req.method,redirect:'error',headers:{Authorization:'Bearer '+key,'Content-Type':req.headers['content-type']||'application/octet-stream'},body});
        return send(r.status,'application/json',Buffer.from(await r.arrayBuffer()));
      }
      if(p==='/verify'&&req.method==='POST') {
        const {id,mic} = JSON.parse(await read(req,1024)); assert.equal(typeof mic,'boolean');
        const m=(await list()).find(m=>m.id===id);
        assert.ok(m && queued.has(id),'receiver did not finalize the test session'); assert.equal(m.state,'queued'); assert.equal(m.partial,false);
        assert.ok(m.counts.remote>0&&m.counts.me>0); assert.equal(m.micWindows.length,Number(mic),'wrong number of mic windows');
        const remote=track(path.join(dir(id),'remote.webm')), me=track(path.join(dir(id),'me.webm'));
        assert.ok(Math.abs(remote.seconds-me.seconds)<.30,'track lengths differ'); assert.ok(remote.seconds>2,'recording too short');
        const remoteRms=remote.rms(.35,remote.seconds-.2); assert.ok(remoteRms>.001,'remote output was silent');
        const stats={remoteRms};
        if(mic) {
          const [[a,b]]=m.micWindows;
          assert.ok(a>=0 && a<.35 && b-a>1.3 && b<me.seconds-.7,'expected an explicitly closed mic window and trailing silence');
          stats.micOnRms=me.rms(a+.4,b-.15); stats.micOffRms=me.rms(b+.45,me.seconds-.1);
          assert.ok(stats.micOnRms>.001 && stats.micOffRms<.001,'decoded mic does not match the on/off window');
        } else { stats.micOffRms=me.rms(0,me.seconds); assert.ok(stats.micOffRms<.001,'default-off mic was not silent'); }
        verified.add(mic);
        const result={mode:mic?'explicit synthetic mic':'default mic off',counts:m.counts,micWindows:m.micWindows,frames:{me:me.frames,remote:remote.frames},seconds:{me:me.seconds,remote:remote.seconds},...stats};
        console.log('Verified receiver artifacts:',JSON.stringify(result)); return json(200,result);
      }
      if(p==='/done'&&req.method==='POST') {
        assert.equal(verified.size,2); console.log('PASS: browser engine assertions and both isolated receiver decode checks completed.');
        res.once('finish',()=>setTimeout(()=>void cleanup(),300)); return json(200,{ok:true});
      }
      return json(404,{error:'Unknown fixture path'});
    } catch(e) {console.error('Fixture check:',e.message);return json(500,{error:e.message});}
  });
  app.requestTimeout=30000; app.headersTimeout=15000;
  app.listen(0,'127.0.0.1'); await once(app,'listening'); origin=`http://127.0.0.1:${app.address().port}`;
  console.log(`Open ${origin}/ in your already running browser and click Run synthetic engine test. No browser launched. Waiting (up to 60 minutes).`);
  ttl=setTimeout(()=>{console.log('Expired without a completed browser run.');void cleanup();},3600000);
} catch(e) { await cleanup(); throw e; }
