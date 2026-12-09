import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Capture UIDs are private. Pass only local WAV paths, role and title to the importer.
process.umask(0o077);
async function main(args) {
  if (args.length !== 2 || !args[1].trim()) throw Error("usage: audio/import-session NEW_CAPTURE_DIR 'Title'");
  const [folder, title] = args, dir=path.resolve(folder);
  if ((await fs.readdir(dir)).includes('INCOMPLETE')) throw Error('Refusing incomplete capture');
  const m=JSON.parse(await fs.readFile(path.join(dir,'session.json'),'utf8'));
  if (m.schema!==1 || m.status!=='complete' || !Array.isArray(m.tracks) || !m.tracks.length || m.tracks.length>2) throw Error('Expected completed native audio manifest');
  const files=new Set(m.tracks.map(t=>t.file));
  if (files.size!==m.tracks.length || [...files].some(f=>!['mic.wav','remote.wav'].includes(f))) throw Error('Unexpected or duplicate role');
  if (!files.has('remote.wav')) throw Error('Mic-only capture has no remote track. Use asr/transcribe for standalone dictation.');
  for(const t of m.tracks){
    const src=path.join(dir,t.file), st=await fs.lstat(src);
    if (!st.isFile() || st.isSymbolicLink() || t.frames<=0) throw Error('Missing regular WAV or empty recording');
    if (!(t.peakAmplitude>=0.0001)) throw Error(`${t.file} silent or near-silent; inspect manually rather than ingesting an empty role`);
    if (t.maxObservedGapMs>200) console.error(`WARNING: ${t.file} reported a ${Math.round(t.maxObservedGapMs)}ms clock discontinuity; check timing before coaching.`);
    if (files.size===2 && !(Number.isFinite(t.firstBufferHostNs) && t.firstBufferHostNs>=0)) throw Error('Missing device start timestamps; compare the WAV files manually');
  }
  const first=Math.min(...m.tracks.map(t=>t.firstBufferHostNs||0));
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'crisp-audio-import-'));
  try {
    const argv=['import','--title',title];
    for (const t of m.tracks) {
      let file=path.join(dir,t.file); const delay=Math.round(((t.firstBufferHostNs||0)-first)/1e6);
      if (delay>10_000) throw Error('Unexpected >10s device start skew; compare manually');
      if (delay>0) {
        const out=path.join(tmp,t.file), r=spawnSync('ffmpeg',['-nostdin','-v','error','-xerror','-f','wav','-i',file,'-af',`adelay=delays=${delay}:all=1`,'-c:a','pcm_s16le',out],{stdio:'inherit',env:{...process.env,PATH:`/opt/homebrew/bin:/usr/local/bin:${process.env.PATH}`}});
        if (r.error || r.status!==0) throw Error(`Local ffmpeg required to align ${t.file} by ${delay}ms: ${r.error?.message||r.status}`);
        file=out;
      }
      argv.push(t.file==='mic.wav'?'--me':'--remote',file);
    }
    const crisp=fileURLToPath(new URL('../../bin/crisp',import.meta.url));
    const r=spawnSync(crisp,argv,{stdio:'inherit',env:{...process.env,CRISP_NODE:process.execPath}}); if (r.error||r.status!==0) throw Error(`Import failed: ${r.error?.message||r.status}`);
  } finally { await fs.rm(tmp,{recursive:true,force:true}); }
}
main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
