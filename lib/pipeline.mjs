import {correctionPlan,corrected} from './labels.mjs';
import {makePlayer} from "./player.mjs";
import {readReviewNotes} from './review-notes.mjs';
import {readSettings} from './settings.mjs';
import {resolveWhisperModelPath, discoverLocalModels} from './models.mjs';
import {cleanTranscript, suggestTitle} from './cleanup.mjs';
import {promises as fs} from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {spawn} from 'node:child_process';import {dir,meta,save,read,json,atomic,create,tracks} from './store.mjs';
export const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export function run(binary,args,options={}){return new Promise((ok,no)=>{const p=spawn(binary,args,{stdio:['ignore','inherit','inherit'],...options});p.on('error',no);p.on('close',(code,signal)=>code===0?ok():no(new Error(`${path.basename(binary)} exited ${code??signal}`)));});}
const selfName=process.env.CRISP_SELF_NAME||'Me';const labels={me:selfName,remote:'Remote',mixed:'Unknown'};
export function checkSegs(v){if(!Array.isArray(v)||v.some(s=>!Number.isFinite(s.start)||!Number.isFinite(s.end)||s.start<0||s.end<s.start||typeof s.text!=='string'))throw Error('Invalid timestamped segments');return v;}
export function parseMarkdownTranscript(md){const re=/^\*\*(.+?) \| ((?:\d+:)?\d+:\d{2})\*\*\s*$/gm;const matches=[...md.matchAll(re)];if(!matches.length)throw Error('No timestamped transcript turns found');const at=m=>m[2].split(':').reduce((n,x)=>n*60+Number(x),0);return matches.map((m,i)=>({speaker:m[1].trim(),start:at(m),end:i+1<matches.length?at(matches[i+1]):at(m),text:md.slice(m.index+m[0].length,matches[i+1]?.index??md.length).trim(),attribution:'imported label; end approximated from next turn'})).filter(s=>s.text);}
// CLI and daemon may be running at the same time. PID-named claim via atomic mkdir.
async function lock(d){const f=path.join(d,'.working');try{await fs.mkdir(f);}catch(e){if(e.code!=='EEXIST')throw e;throw Error('Already processing or stale .working lock. Stop other workers before using unlock.');}try{await fs.writeFile(path.join(f,'pid'),`${process.pid}`);}catch(e){await fs.rm(f,{recursive:true});throw e;}return ()=>fs.rm(f,{recursive:true,force:true});}
export async function unlock(id){const f=path.join(dir(id),'.working');const pid=Number(await fs.readFile(path.join(f,'pid'),'utf8'));if(!Number.isSafeInteger(pid)||pid<=1)throw Error('Invalid lock. Inspect manually.');try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH'){await fs.rm(f,{recursive:true});return;}throw e;}throw Error('Worker is still alive');}
async function available(f){try{await fs.access(f);return true;}catch{return false;}}
async function remuxWebm(file){
  if(!file.endsWith('.webm'))return;
  const tmp=file+'.remux.webm';
  let ff='/opt/homebrew/bin/ffmpeg';
  if(!await available(ff))ff='ffmpeg';
  try{
    await run(ff,['-nostdin','-hide_banner','-v','error','-i',file,'-c','copy','-y',tmp],{stdio:['ignore','ignore','ignore']});
    const st=await fs.stat(tmp);
    if(st.isFile()&&st.size>0){await fs.chmod(tmp,0o600);await fs.rename(tmp,file);}
  }catch{ /* Keep original assembled WebM if ffmpeg is unavailable or stream cannot be remuxed. */ }
  finally{await fs.rm(tmp,{force:true});}
}
async function pickTitleModel(preferred=''){
  if(preferred)return preferred;
  if(process.env.CRISP_REVIEW_MODEL)return process.env.CRISP_REVIEW_MODEL;
  try{
    const {ollamaModels=[]}=await discoverLocalModels();
    const gemma=ollamaModels.find(m=>/^gemma/i.test(m.name));
    if(gemma)return gemma.name;
    if(ollamaModels[0])return ollamaModels[0].name;
  }catch{}
  return 'gemma4:e4b-mlx';
}
export async function retitleSession(id,{model='',force=false}={}){
  const d=dir(id);const release=await lock(d);
  try{
    const m=await meta(id);
    if(['recording','importing','processing'].includes(m.state))throw Error('Session is active');
    const generated=/^Meet [a-z]{3}-[a-z]{4}-[a-z]{3} /.test(m.title||'');
    if(!force&&m.libraryTitle)return m;
    if(!force&&!generated)return m;
    const ss=checkSegs(await read(path.join(d,'transcript.json')));
    const rawPath=path.join(d,'transcript.source.json');
    const base=await available(rawPath)?checkSegs(await read(rawPath)):ss;
    const editFile=path.join(d,'player-corrections.json');
    const plan=await available(editFile)?await read(editFile):{};
    let reviewSummary='';
    try{reviewSummary=await fs.readFile(path.join(d,'review.md'),'utf8');}catch{}
    const titleModel=await pickTitleModel(model||(await readSettings()).cleanupModel);
    const t=await suggestTitle(ss,{model:titleModel,reviewSummary});
    if(!t)return m;
    m.libraryTitle=t;
    await save(m);
    if(await available(path.join(d,'player.html'))){
      await makePlayer(d,m,ss,base,plan,await readReviewNotes(d,ss));
    }
    return m;
  }finally{await release();}
}
export async function processOne(id,{autoIngest=false,corrections=null,cleanupModel,cleanupPrompt,asrEngine,whisperModel}={}){const d=dir(id);const release=await lock(d);try{const m=await meta(id);if(['recording','importing'].includes(m.state))throw Error('Session is not finalized');const savedSettings=await readSettings();const engine=asrEngine||savedSettings.asrEngine||'parakeet';const wModel=whisperModel!==undefined?whisperModel:savedSettings.whisperModel;const cModel=cleanupModel!==undefined?cleanupModel:savedSettings.cleanupModel;const cPrompt=cleanupPrompt!==undefined?cleanupPrompt:savedSettings.cleanupPrompt;const set=async(state,extra={})=>{Object.assign(m,{state,...extra});await save(m);};let phase='transcription';try{await set('processing',{error:null});if(!await available(path.join(d,'transcript.json'))){const all=[];const inputs=m.inputs||Object.fromEntries(tracks.filter(t=>m.counts[t]>0).map(t=>[t,`${t}.webm`]));const asrEnv={...process.env,CRISP_NODE:process.execPath,CRISP_ASR_ENGINE:engine};if(engine==='whisper'){const resolved=await resolveWhisperModelPath(wModel);asrEnv.CRISP_WHISPER_CLI=resolved.cli;asrEnv.CRISP_WHISPER_MODEL=resolved.model.path;m.asrEngine='whisper';m.asrModel=resolved.model.name;}else{m.asrEngine='parakeet';m.asrModel='parakeet-tdt-0.6b-v3';}for(const [t,file] of Object.entries(inputs)){if(t==='me'&&m.source==='meet'&&!m.micWindows?.length)continue;if(!Object.hasOwn(labels,t)||path.basename(file)!==file)throw Error('Invalid track mapping');}
const activeTracks=Object.entries(inputs).filter(([t])=>!(t==='me'&&m.source==='meet'&&!m.micWindows?.length));
const perTrack=await Promise.all(activeTracks.map(async([t,file])=>{await remuxWebm(path.join(d,file));const out=path.join(d,t+'.segments.json');if(!await available(out)){const tmp=out+'.work.json';await fs.rm(tmp,{force:true});await run(path.join(root,'asr/transcribe'),[path.join(d,file),tmp],{env:asrEnv});checkSegs(await read(tmp));await fs.rename(tmp,out);}const segs=[];for(const s of checkSegs(await read(out))){if(t==='me'&&m.source==='meet'&&!m.micWindows.some(([a,b])=>s.start>=a&&s.end<=b))continue;if(s.text.trim())segs.push({start:s.start,end:s.end,text:s.text,speaker:labels[t],track:t});}return segs;}));
for(const segs of perTrack)all.push(...segs);
all.sort((a,b)=>a.start-b.start||a.end-b.end);if(!all.length)throw Error('ASR returned no speech; original audio retained');await json(path.join(d,'transcript.json'),all);}const rawPath=path.join(d,'transcript.source.json');if(!await available(rawPath))await json(rawPath,checkSegs(await read(path.join(d,'transcript.json'))));
phase='speakers';const raw=checkSegs(await read(rawPath));const {identifySession}=await import('../speakers/recognize.mjs');const base=await identifySession(d,m,raw);if(base.length!==raw.length||base.some((v,i)=>v.text!==raw[i].text||v.start!==raw[i].start||v.end!==raw[i].end))throw Error('Speaker backend changed ASR evidence');
const editFile=path.join(d,'player-corrections.json');let plan;if(corrections){plan=correctionPlan(id,base,corrections);await json(editFile,plan);}else if(await available(editFile)){plan=correctionPlan(id,base,await read(editFile));}let ss=plan?corrected(base,plan):base;if(cModel&&process.env.CRISP_CLEANUP_OFF!=='1'){phase='cleanup';try{const cleaned=await cleanTranscript(ss,{model:cModel,prompt:cPrompt});ss=cleaned.segments;m.cleanupModel=cleaned.batchesOk?cModel:null;m.cleanupTurns=cleaned.cleanedCount;}catch(err){console.error(`Cleanup skipped (${cModel}): ${err.message}`);}}await json(path.join(d,'transcript.json'),ss);const time=n=>new Date(Math.floor(n)*1000).toISOString().slice(11,19);await atomic(path.join(d,'transcript.md'),`# ${m.title.replace(/[\r\n]/g,' ')}\n\n${m.partial?'**Interrupted recording: recovered prefix only.**\n\n':''}`+ss.map(s=>`**${s.speaker}${s.speakerSource==='voice-match'?' (suggested)':''} | ${time(s.start)}**\n${s.cleanText||s.text}`).join('\n\n')+'\n');phase='review';const reviewEnv={...process.env,...(savedSettings.reviewModel?{CRISP_REVIEW_MODEL:savedSettings.reviewModel}:{})};await run(process.execPath,[path.join(root,'review/process'),d],{env:reviewEnv});await fs.access(path.join(d,'review.md'));if(!m.libraryTitle&&/^Meet [a-z]{3}-[a-z]{4}-[a-z]{3} /.test(m.title)&&process.env.CRISP_REVIEW_OFF!=='1'&&process.env.CRISP_CLEANUP_OFF!=='1'){const titleModel=await pickTitleModel(cModel);let reviewSummary='';try{reviewSummary=await fs.readFile(path.join(d,'review.md'),'utf8');}catch{}try{const t=await suggestTitle(ss,{model:titleModel,reviewSummary});if(t)m.libraryTitle=t;}catch{ /* optional title */ }}phase='player';await makePlayer(d,m,ss,base,plan,await readReviewNotes(d,ss));await set('reviewed');if(autoIngest){phase='ingest';await run(process.execPath,[path.join(root,'review/ingest'),d]);await set('ingested');}return m;}catch(e){await set('needs_attention',{phase,error:e.message});throw e;}}finally{await release();}}
export async function importSession({title,audio,transcript,me,remote}){if(!title||(!transcript&&!audio&&!remote)||((me||remote)&&audio)||me&&!remote)throw Error('Supply --title and --transcript/--audio or --remote [--me]');const inFiles={...(audio?{mixed:audio}:{}),...(me?{me}:{}),...(remote?{remote}:{})};for(const f of [...Object.values(inFiles),...(transcript?[transcript]:[])]){if(!(await fs.stat(f)).isFile())throw Error('Expected regular input files');}let segs,md;if(transcript){md=await fs.readFile(transcript,'utf8');segs=checkSegs(parseMarkdownTranscript(md));}const m=await create(title,transcript?'transcript-import':'audio-import');m.state='importing';await save(m);const d=dir(m.id);m.inputs={};for(const [t,f] of Object.entries(inFiles)){const ext=path.extname(f).toLowerCase();if(!/^\.[a-z0-9]{1,6}$/.test(ext))throw Error('Invalid audio extension');const base=t+ext;await fs.copyFile(f,path.join(d,base));await fs.chmod(path.join(d,base),0o600);m.inputs[t]=base;}if(transcript){await atomic(path.join(d,'imported-transcript.md'),md);await json(path.join(d,'transcript.json'),segs);const date=/^date: ["']?([^\r\n"']+)/m.exec(md)?.[1];if(date&&Number.isFinite(Date.parse(date)))m.createdAt=new Date(date).toISOString();}m.state='queued';await save(m);return m;}
