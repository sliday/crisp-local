// A human opens this fixture in an already running Chrome-family browser. No launcher.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {generateKeyPairSync,sign} from 'node:crypto';
// Ephemeral fixture authority only. Never read or overwrite the user's production signer.
const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const jwk=publicKey.export({format:'jwk'});
async function fixtureScript(route,origin){
  const file=route==='/observer.js'?'meet-inbound.js':'inbound-relay.js';
  const text=await fs.readFile(new URL(file,extension),'utf8');
  const needle='https://meet.google.com';
  assert.ok(text.includes(needle),'Production origin literal no longer present in '+file);
  return text.replaceAll(needle,origin); // Sole production rewrite: permit *this* ephemeral document origin.
}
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
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'crisp-synthetic-oneclick-'));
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
  // Goertzel estimates the coherent 3487 Hz challenge amplitude, on decoded samples.
  // Use short overlapping windows so one brief block of leakage isn't averaged out.
  function markerMax(){
    const n=2048, c=2*Math.cos(2*Math.PI*3487/16000);let max=0;
    for(let i=0;i+n<=raw.length/4;i+=n/2){let p=0,q=0;for(let j=i;j<i+n;j++){const v=raw.readFloatLE(j*4)+c*p-q;q=p;p=v;}
      max=Math.max(max,2*Math.sqrt(Math.max(0,p*p+q*q-c*p*q))/n);
    }return max;
  }
  let peak=0;for(let i=0;i<raw.length;i+=4)peak=Math.max(peak,Math.abs(raw.readFloatLE(i)));
  return {frames:Number(s.nb_read_frames), seconds, rms, peak, markerMax};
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
  const modules = /^(?:background-recorder|inbound-source|store|delivery|dsp\/(?:nodes|worklet|engine|werman-engine|inbound-fifo))\.js$|^dsp\/(?:rnnoise|werman)\.wasm$/;
  let verified = false;
  app = http.createServer(async(req,res) => {
    const send=(code,type,data)=>{res.writeHead(code,{...headers,'Content-Type':type});res.end(data);};
    const json=(code,value)=>send(code,'application/json',JSON.stringify(value));
    try {
      if (`http://${req.headers.host}`!==origin || (req.headers.origin && req.headers.origin!==origin) ||
          req.headers['sec-fetch-site']==='cross-site') return json(403,{error:'Local fixture only'});
      const p=req.url;
      if(req.method==='GET') {
        if(p==='/authority.js') return send(200,'text/javascript',"Object.defineProperty(globalThis,'__crispMeetAuthorityV1',{value:Object.freeze("+JSON.stringify(jwk)+"),writable:false,configurable:false});");
        if(p==='/syn-thet-ica') return send(200,'text/html; charset=utf-8',await fs.readFile(new URL('oneclick-fixture.html',files)));
        if(['/oneclick-fixture.js','/oneclick-guards.js','/oneclick-boot.js'].includes(p)) return send(200,'text/javascript',await fs.readFile(new URL(p.slice(1),files)));
        if(p==='/observer.js' || p==='/relay.js') return send(200,'text/javascript',await fixtureScript(p,origin));
        if(p.startsWith('/extension/')&&modules.test(p.slice(11))) return send(200,p.endsWith('.wasm')?'application/wasm':'text/javascript',await fs.readFile(new URL(p.slice(11),extension)));
      }
      if(req.headers.origin!==origin) return json(403,{error:'Same-origin browser request required'});
      if(p==='/consent' && req.method==='POST'){
        const {key,room}=JSON.parse(await read(req,1024));assert.equal(room,'syn-thet-ica');assert.match(key,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
        const expires=Date.now()+30000;const msg=Buffer.from('crisp-inbound-v1:'+room+':'+key+':'+expires,'ascii');
        return json(200,{ok:true,expires,signature:sign('sha256',msg,{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')});
      }
      if(p.startsWith('/receiver/') && sessionPath.test(p.slice(9)) && ['POST','PUT','GET'].includes(req.method)) {
        if(req.headers.authorization!=='Bearer synthetic-fixture-only') return json(401,{error:'Expected simulated pairing'});
        const body=req.method==='GET'?undefined:await read(req,2*1024*1024);
        const r=await fetch(privateBase+p.slice(9), {method:req.method,redirect:'error',headers:{Authorization:'Bearer '+key,'Content-Type':req.headers['content-type']||'application/octet-stream'},body});
        return send(r.status,'application/json',Buffer.from(await r.arrayBuffer()));
      }
      if(p==='/verify'&&req.method==='POST') {
        verified=false;
        const {id,windows,markerDb} = JSON.parse(await read(req,2048));
        const m=(await list()).find(m=>m.id===id);
        assert.ok(m && queued.has(id),'receiver did not finalize the test session'); assert.equal(m.state,'queued'); assert.equal(m.partial,false);
        assert.ok(m.counts.remote>0&&m.counts.me>0); assert.deepEqual(m.micWindows,[]);
        const remote=track(path.join(dir(id),'remote.webm')), me=track(path.join(dir(id),'me.webm'));
        assert.ok(Math.abs(remote.seconds-me.seconds)<.30,'track lengths differ'); assert.ok(remote.seconds>4,'recording too short');
        const levels={},remoteMin={},selfLevels={}; let last=0;
        for(const label of ['solo','unmuted','muted','resumed','replacement']) {
          const w=windows?.[label]; assert.ok(Array.isArray(w)&&w.length===2&&w.every(Number.isFinite)&&w[0]>=last&&w[1]-w[0]>.50&&w[1]<Math.min(remote.seconds,me.seconds),'bad sample window: '+label);
          last=w[1];levels[label]=remote.rms(...w);selfLevels[label]=me.rms(...w);
          if(label==='solo') {assert.ok(levels.solo<.001,'solo unexpectedly contains audio');continue;}
          assert.ok(Number.isFinite(markerDb?.[label]) && markerDb[label]>-40,'Missing positive control on actual outgoing RTP during '+label);
          const slices=[];for(let t=w[0];t+.25<=w[1];t+=.25)slices.push(remote.rms(t,t+.25));
          remoteMin[label]=Math.min(...slices);assert.ok(remoteMin[label]>.004,'missing remote audio during '+label+': '+remoteMin[label]);
        }
        const selfRms=me.rms(0,me.seconds),remoteMarker=remote.markerMax();
        assert.ok(me.peak<.0001,'self track exceeds silence floor (peak): '+me.peak);
        assert.ok(remoteMarker<.004,'private marker detected in decoded remote (max block amplitude): '+remoteMarker);
        verified=true;
        const result={id,counts:m.counts,micWindows:m.micWindows,frames:{me:me.frames,remote:remote.frames},seconds:{me:me.seconds,remote:remote.seconds},windows,privateMarkerMinDbOnWire:markerDb,remoteRms:levels,remoteMinQuarterSecondRms:remoteMin,remoteMarkerMaxAmplitude:remoteMarker,selfRms,selfRmsByWindow:selfLevels,selfPeak:me.peak};
        console.log('Verified receiver artifacts:',JSON.stringify(result)); return json(200,result);
      }
      if(p==='/done'&&req.method==='POST') {
        assert.equal(verified,true); console.log('PASS: one-click browser assertions and isolated receiver decode checks completed.');
        return json(200,{ok:true}); // Keep URL available for a second human run until TTL or SIGINT.
      }
      return json(404,{error:'Unknown fixture path'});
    } catch(e) {console.error('Fixture check:',e.message);return json(500,{error:e.message});}
  });
  app.requestTimeout=30000; app.headersTimeout=15000;
  app.listen(0,'127.0.0.1'); await once(app,'listening'); origin=`http://127.0.0.1:${app.address().port}`;
  console.log(`Open ${origin}/syn-thet-ica in your already running browser and click Run one-click loopback test. No browser launched. Waiting (up to 60 minutes).`);
  ttl=setTimeout(()=>{console.log('Fixture expired; deleting ephemeral test data.');void cleanup();},3600000);
} catch(e) { await cleanup(); throw e; }
