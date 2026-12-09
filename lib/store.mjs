import {promises as fs, constants as F} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID, randomBytes, createHash} from 'node:crypto';
export const home=path.resolve(process.env.CRISP_HOME || path.join(os.homedir(),'Library/Application Support/CrispLocal'));
export const sessions=path.join(home,'sessions');
export const tracks=['me','remote'];
export const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function fail(status,message){throw Object.assign(new Error(message),{status});}
export function dir(id){if(!uuid.test(id)) fail(400,'Invalid session ID');return path.join(sessions,id);}
export async function atomic(file, data){const tmp=file+'.'+randomUUID()+'.tmp';let h;try{h=await fs.open(tmp,'wx',0o600); await h.writeFile(data);await h.sync();await h.close();h=null;await fs.rename(tmp,file);}finally{await h?.close();await fs.rm(tmp,{force:true});}}
export const json=(file,v)=>atomic(file,JSON.stringify(v,null,2)+'\n');
export const read=async file=>JSON.parse(await fs.readFile(file,'utf8'));
export const meta=id=>read(path.join(dir(id),'session.json'));
export const save=m=>json(path.join(dir(m.id),'session.json'),m);
export async function init(){await fs.mkdir(sessions,{recursive:true,mode:0o700});let h;try{h=await fs.open(path.join(home,'token'),'wx',0o600);await h.writeFile(randomBytes(32).toString('hex')+'\n');}catch(e){if(e.code!=='EEXIST')throw e;}finally{await h?.close();}const token=(await fs.readFile(path.join(home,'token'),'utf8')).trim();if(!/^[a-f0-9]{64}$/.test(token))fail(500,'Invalid pairing file');return token;}
export async function create(title,source='meet'){if(typeof title!=='string'||title.length>512)fail(400,'Invalid title');const id=randomUUID();await fs.mkdir(dir(id),{mode:0o700});const m={id,title:title.trim()||'Untitled meeting',createdAt:new Date().toISOString(),source,state:'recording'};await Promise.all(tracks.map(t=>fs.mkdir(path.join(dir(id),t),{mode:0o700})));await save(m);return m;}
const piece=(id,t,n)=>path.join(dir(id),t,String(n).padStart(6,'0')+'.part');
export async function put(id,t,n,data){if(!tracks.includes(t)||!Number.isInteger(n)||n<0||n>99999||!data.length)fail(400,'Invalid chunk');const m=await meta(id);const f=piece(id,t,n);try{const old=await fs.readFile(f);if(!old.equals(data))fail(409,'Conflicting retry');return;}catch(e){if(e.code!=='ENOENT')throw e;}if(m.state!=='recording')fail(409,'Session closed'); const stat=await fs.statfs(dir(id));if(stat.bavail*stat.bsize<512*1024**2+data.length)fail(507,'Under 512 MiB free; save locally and free space');await atomic(f,data);}
export function countCheck(c){if(!c||!tracks.every(t=>Number.isSafeInteger(c[t])&&c[t]>=0&&c[t]<=100000)||c.remote<1)fail(400,'Invalid final track counts');}
async function assemble(id,t,count){const folder=path.join(dir(id),t);const names=(await fs.readdir(folder)).filter(f=>f.endsWith('.part'));if(names.length!==count)fail(409,`${t}: expected ${count} parts, found ${names.length}`);if(!count)return;const out=path.join(dir(id),t+'.webm'),tmp=out+'.assembling';const h=await fs.open(tmp,'w',0o600);try{for(let n=0;n<count;n++){let b;try{b=await fs.readFile(piece(id,t,n));}catch(e){if(e.code==='ENOENT')fail(409,`${t}: missing chunk ${n}`);throw e;}await h.writeFile(b);}await h.sync();}finally{await h.close();}await fs.rename(tmp,out);}
export function micIntervals(arr){if(arr==null)return [];let last=0;if(!Array.isArray(arr)||arr.length>4096||arr.some(p=>{if(!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite)||p[0]<last||p[1]<p[0]||p[1]>86400)return true;last=p[1];return false;}))fail(400,'Invalid mic timeline');return arr;}
export async function finish(id,counts,extras={}){countCheck(counts);const micWindows=micIntervals(extras.micWindows);const m=await meta(id);if(m.state!=='recording'){if(!m.counts||!tracks.every(t=>counts[t]===m.counts[t]))fail(409,'Final counts do not match');return m;}for(const t of tracks)await assemble(id,t,counts[t]);Object.assign(m,{state:'queued',counts,micWindows,partial:extras.partial===true,endedAt:new Date().toISOString()});await save(m);return m;}
export async function list(){const ids=(await fs.readdir(sessions)).filter(x=>uuid.test(x));return (await Promise.all(ids.map(async id=>{try{return await meta(id);}catch{return null;}}))).filter(Boolean).sort((a,b)=>a.createdAt.localeCompare(b.createdAt));}
