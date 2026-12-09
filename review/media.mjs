// gbrain's native local files backend holds the original bytes. The files table links
// each to the page. A private manifest pins the exact immutable set and its digests.
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
export const SLUG=/^meetings\/crisp\/\d{4}-\d{2}-\d{2}-[a-f0-9]{24}$/;
const TRACK=/^(me|remote|mixed)$/;
const MAX=1024**3, MAX_TOTAL=2*MAX;
function insist(ok,msg){if(!ok)throw Error(msg);}
function goodName(t,f){return TRACK.test(t)&&typeof f==='string'&&new RegExp(`^${t}\\.(?:webm|wav|mp3|m4a|mp4|ogg|opus|flac|aif|aiff|aac|caf)$`,'i').test(f)&&f===f.toLowerCase();}
function regular(file){const st=fs.lstatSync(file);insist(st.isFile()&&!st.isSymbolicLink()&&st.size>0&&st.size<=MAX,'Expected nonempty regular audio file at most 1 GiB');return st;}
export function fingerprint(file){const st=regular(file),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let bytes=0;try{const h=createHash('sha256'),b=Buffer.allocUnsafe(1024**2);let n;while((n=fs.readSync(fd,b,0,b.length,null))){bytes+=n;insist(bytes<=MAX,'Audio grew beyond size limit');h.update(b.subarray(0,n));}insist(bytes===st.size,'Audio changed while reading');return {bytes,sha256:h.digest('hex')};}finally{fs.closeSync(fd);}}
export function audioManifest(dir,meta){const inputs=meta.inputs??Object.fromEntries(['me','remote'].filter(t=>meta.counts?.[t]>0).map(t=>[t,t+'.webm']));insist(inputs&&typeof inputs==='object'&&!Array.isArray(inputs)&&Object.keys(inputs).length<=3,'Invalid audio input map');const entries=Object.entries(inputs).sort().map(([track,file])=>{insist(goodName(track,file),'Invalid audio input filename/type');return {track,file,...fingerprint(path.join(dir,file))};});checkManifest(entries);return entries;}
function checkManifest(a){insist(Array.isArray(a)&&a.length<=3&&new Set(a.map(e=>e.track)).size===a.length&&a.every(e=>goodName(e.track,e.file)&&Number.isSafeInteger(e.bytes)&&e.bytes>0&&e.bytes<=MAX&&/^[a-f0-9]{64}$/.test(e.sha256))&&a.reduce((n,e)=>n+e.bytes,0)<=MAX_TOTAL,'Invalid audio attachment manifest or >2 GiB meeting');}
export function audioMarkdown(slug,entries){insist(SLUG.test(slug),'Invalid meeting slug');checkManifest(entries);return entries.length?'Private gbrain audio attachments (original encoded bytes; available after verified ingest):\n'+entries.map(e=>`- ${e.track}: ${e.file} | ${e.bytes} bytes | sha256:${e.sha256}`).join('\n')+`\n\nRestore from this Mac: review/audio-restore ${slug} TRACK NEW_PATH`:'No source audio was supplied for this meeting.';}
function privatePath(root,rel){insist(path.isAbsolute(root)&&fs.realpathSync(root)===root,'Unsafe private root');const parts=rel.split('/');insist(parts.every(p=>p&&p!=='.'&&p!=='..'),'Unsafe private media path');let current=root;for(const p of parts){current=path.join(current,p);let st;try{st=fs.lstatSync(current);}catch(e){if(e.code==='ENOENT')continue;throw e;}insist(!st.isSymbolicLink(),'Symlink in private object storage');}return current;}
function equals(a,b){return a.bytes===b.bytes&&a.sha256===b.sha256;}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function verified(file,e){insist(equals(fingerprint(file),e),'Audio content checksum mismatch; refusing to restore, replace, or acknowledge');}
function unique(file,data){const tmp=file+'.'+randomUUID()+'.tmp';try{fs.writeFileSync(tmp,data,{flag:'wx',mode:0o600});fs.linkSync(tmp,file);}finally{fs.rmSync(tmp,{force:true});}}
export function storeAudio(root,run,dir,slug,a){insist(SLUG.test(slug),'Invalid meeting slug');checkManifest(a);const idx=privatePath(root,`audio-index/${slug}.json`),index=fs.existsSync(idx)?JSON.parse(fs.readFileSync(idx,'utf8')):null;insist(!index||same(index,a),'Existing meeting audio set differs; refusing overwrite');
 const full=privatePath(root,'objects/'+slug);fs.mkdirSync(full,{recursive:true,mode:0o700});
 for(const e of a){const source=path.join(dir,e.file),object=privatePath(root,`objects/${slug}/${e.file}`),key=privatePath(root,`audio-dedup/${e.sha256}`);verified(source,e);if(fs.existsSync(object))verified(object,e);if(fs.existsSync(key))verified(key,e);
   // Native upload creates a linked files row; do not treat exit code as proof of bytes.
   run(['files','upload',source,'--page',slug]);verified(object,e);fs.chmodSync(object,0o600);
   fs.mkdirSync(path.dirname(key),{recursive:true,mode:0o700});if(!fs.existsSync(key))fs.linkSync(object,key);else{const k=fs.statSync(key),o=fs.statSync(object);if(k.ino!==o.ino||k.dev!==o.dev){const tmp=object+'.'+randomUUID()+'.tmp';try{fs.linkSync(key,tmp);fs.renameSync(tmp,object);}finally{fs.rmSync(tmp,{force:true});}}}verified(object,e);
 }
 const list=a.length?run(['files','list',slug]):'';for(const e of a)insist(list.includes(`${slug} / ${e.file}  [`),'gbrain failed to list the linked attachment');
 if(!index){fs.mkdirSync(path.dirname(idx),{recursive:true,mode:0o700});unique(idx,JSON.stringify(a,null,2)+'\n');}return a;
}
export function verifiedAudio(root,run,slug){insist(SLUG.test(slug),'Invalid meeting slug');const idx=privatePath(root,`audio-index/${slug}.json`);insist(fs.existsSync(idx),'No completed audio ingest for this meeting');const a=JSON.parse(fs.readFileSync(idx,'utf8'));checkManifest(a);const page=run(['get',slug,'--source-id','default']);insist(page.includes(audioMarkdown(slug,a)),'Stored page does not match local audio manifest');const list=a.length?run(['files','list',slug]):'';for(const e of a){insist(list.includes(`${slug} / ${e.file}  [`),'Attachment is not linked in gbrain');verified(privatePath(root,`objects/${slug}/${e.file}`),e);}return a;}
export function restoreAudio(root,run,slug,track,dest){insist(TRACK.test(track),'Use me, remote, or mixed');const e=verifiedAudio(root,run,slug).find(e=>e.track===track);insist(e,'Track not present');const out=path.resolve(dest),parent=fs.realpathSync(path.dirname(out));insist(!out.startsWith(root+'/')&&out!==root&&parent===path.dirname(out),'Restore outside the private brain into a real existing directory');const tmp=path.join(parent,'.crisp-restore-'+randomUUID());try{fs.copyFileSync(privatePath(root,`objects/${slug}/${e.file}`),tmp,fs.constants.COPYFILE_EXCL);fs.chmodSync(tmp,0o600);verified(tmp,e);fs.linkSync(tmp,out);}finally{fs.rmSync(tmp,{force:true});}return e;}
