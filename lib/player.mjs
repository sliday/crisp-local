import {layout,styles} from './player-layout.mjs';
import {readPlayerReport,renderReport} from './player-markdown.mjs';
import {lstat} from 'node:fs/promises';import {atomic} from './store.mjs';import {fingerprint,groupKey} from './labels.mjs';import path from 'node:path';import {randomBytes} from 'node:crypto';
// Executed inside the self-contained file. Never interpolate a name or transcript into DOM HTML.
function render(d){
const $=q=>document.querySelector(q),el=(t,text)=>{const a=document.createElement(t);if(text!=null)a.textContent=text;return a;};
const stamp=n=>{const s=Math.max(0,Math.floor(n||0)),h=Math.floor(s/3600),m=Math.floor(s/60)%60,sec=s%60;return h?String(h).padStart(2,'0')+':'+String(m).padStart(2,'0')+':'+String(sec).padStart(2,'0'):String(m).padStart(2,'0')+':'+String(sec).padStart(2,'0');};
const fullStamp=n=>new Date(1000*Math.max(0,n)).toISOString().slice(11,19);
const colors=['#e88b68','#7b96f5','#58b8c9','#b88be6','#7cb875','#d8b24c'];
const players={},groups=new Map(),rows=[],playheads=[];
const alias=Object.assign(Object.create(null),d.plan.groups),turns=Object.assign(Object.create(null),d.plan.turns);
const name=(s,i)=>turns[i]||alias[s.key]||s.baseName;
const initial=label=>{const ch=String(label||'?').trim().charAt(0).toUpperCase();return ch||'?';};
const duration=d.segments.reduce((end,s)=>Math.max(end,s.end),1);
let active=null,filter='',speedIdx=0;
const speeds=[1,1.25,1.5,2,0.75];
const machine=/^Meet ([a-z]{3}-[a-z]{4}-[a-z]{3}) (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/.exec(d.title),title=machine?'Meet · '+machine[1]:d.title;
$('h1').textContent=title;document.title=title+' | Crisp Local';
const date=new Date(d.createdAt||machine?.[2]||'');
const uniqueSpeakers=new Set(d.segments.map((s,i)=>name(s,i))).size;
const hasCleaned=d.segments.some(s=>typeof s.cleanText==='string'&&s.cleanText&&s.cleanText!==s.text);
let textView=hasCleaned?'cleaned':'original';
const turnText=s=>(textView==='cleaned'&&typeof s.cleanText==='string'&&s.cleanText)?s.cleanText:s.text;
const textModeEl=$('#text-mode'),btnClean=$('#view-cleaned'),btnOrig=$('#view-original');
if(hasCleaned&&textModeEl){
  textModeEl.hidden=false;
  if(d.cleanupModel)btnClean.title='Cleaned locally with '+d.cleanupModel;
  const setTextView=mode=>{
    textView=mode;
    btnClean.setAttribute('aria-pressed',String(mode==='cleaned'));
    btnOrig.setAttribute('aria-pressed',String(mode==='original'));
    filterRows();
  };
  btnClean.onclick=()=>setTextView('cleaned');
  btnOrig.onclick=()=>setTextView('original');
}
$('#session-meta').textContent=[
  Number.isFinite(date.getTime())?date.toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}):'',
  uniqueSpeakers+(uniqueSpeakers===1?' speaker':' speakers'),
  d.segments.length+' transcript '+(d.segments.length===1?'turn':'turns'),
  stamp(duration),
  d.cleanupModel&&hasCleaned?'Cleaned · '+d.cleanupModel:''
].filter(Boolean).join(' · ');
$('#brain-status').textContent='Private gbrain is opt-in. Opening or copying this review does not ingest it.';
const hasUuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(d.id);
$('#ingest-command').textContent=hasUuid?'bin/crisp ingest '+d.id:'Open a saved recording to see its command.';
$('#copy-ingest').disabled=!hasUuid;

// Tabs: Transcript vs AI Notes
const hasNotes=!!(d.report||d.notes?.summary?.length||d.notes?.actions?.length);
const tabT=$('#tab-transcript'),tabN=$('#tab-notes'),panelT=$('#panel-transcript'),panelN=$('#panel-notes');
$('#tab-transcript-count').textContent=String(d.segments.length);
if(hasNotes){
  tabN.hidden=false;
  const noteCount=(d.notes?.summary?.length||0)+(d.notes?.actions?.length||0);
  $('#tab-notes-count').textContent=noteCount?String(noteCount):'Report';
  if(d.report)paintReport($('#report-body'),d.report);
}
function selectTab(which){
  const notes=which==='notes'&&hasNotes;
  tabT.setAttribute('aria-selected',String(!notes));
  tabN.setAttribute('aria-selected',String(notes));
  panelT.hidden=notes;panelN.hidden=!notes;
}
tabT.onclick=()=>selectTab('transcript');
tabN.onclick=()=>selectTab('notes');
for(const tab of [tabT,tabN]){
  tab.onkeydown=e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){if(!hasNotes)return;e.preventDefault();const next=tab===tabT?tabN:tabT;selectTab(next===tabN?'notes':'transcript');next.focus();}};
}

// Notice banner (only when partial or transcript-only)
const trackKeys=Object.keys(d.inputs).filter(k=>/^(me|remote|mixed)\.[a-z0-9]{1,6}$/.test(d.inputs[k]));
const noticeEl=$('#notice');
if(d.partial){noticeEl.textContent='Interrupted recording: this is a recovered prefix.';noticeEl.hidden=false;}
else if(!trackKeys.length){noticeEl.textContent='Transcript only. No local audio file is available for playback.';noticeEl.hidden=false;}

// Audio elements + Dock player
const trackNames={mixed:'Original recording',me:'My voice',remote:'Meet audio'};
const pbToggle=$('#pb-toggle'),pbBack=$('#pb-back'),pbFwd=$('#pb-fwd'),pbSpeed=$('#pb-speed');
const pbNow=$('#pb-now'),pbDur=$('#pb-dur'),scrubber=$('#scrubber'),dockTracks=$('#dock-tracks');
const trackButtons=new Map();
function audioDur(a){return a&&Number.isFinite(a.duration)&&a.duration>0?a.duration:duration;}
function syncDock(){
  if(!active){pbToggle.textContent='▶';pbToggle.setAttribute('aria-label','Play audio');pbNow.textContent='00:00';pbDur.textContent=stamp(duration);scrubber.value='0';for(const ph of playheads)ph.classList.remove('on');return;}
  const playing=!active.paused&&!active.ended;
  pbToggle.textContent=playing?'⏸':'▶';
  pbToggle.setAttribute('aria-label',playing?'Pause audio':'Play audio');
  const cur=active.currentTime||0,tot=audioDur(active);
  pbNow.textContent=stamp(cur);pbDur.textContent=stamp(tot);
  scrubber.value=String(Math.min(1000,Math.max(0,Math.round(1000*cur/Math.max(0.1,tot)))));
  const pct=Math.min(100,Math.max(0,100*cur/Math.max(0.1,duration)))+'%';
  for(const ph of playheads){ph.style.left=pct;ph.classList.toggle('on',cur>0||playing);}
  for(const [k,b] of trackButtons)b.setAttribute('aria-pressed',String(players[k]===active));
}
function selectTrack(k){
  const next=players[k];if(!next)return;
  const wasPlaying=active&&!active.paused;const pos=active?active.currentTime:0;
  if(active&&active!==next)active.pause();
  active=next;active.playbackRate=speeds[speedIdx];
  try{if(pos>0&&Math.abs(active.currentTime-pos)>.15)active.currentTime=Math.min(pos,audioDur(active));}catch{}
  if(wasPlaying)void active.play().catch(()=>{});
  syncDock();
}
for(const k of trackKeys){
  const f=d.inputs[k],a=el('audio');a.controls=true;a.preload='metadata';a.src='./'+f;
  const lbl=el('label',trackNames[k]||'Meet audio');lbl.append(a);$('#players').append(lbl);
  players[k]=a;
  a.onloadedmetadata=()=>{if(active===a)syncDock();};
  a.onplay=()=>{Object.values(players).forEach(b=>{if(a!==b)b.pause()});active=a;a.playbackRate=speeds[speedIdx];syncDock();};
  a.onpause=()=>{if(active===a)syncDock();};
  a.onended=()=>{if(active===a){for(const r of rows)r.classList.remove('playing');syncDock();}};
  a.ontimeupdate=()=>{if(active!==a)return;syncDock();for(const [i,r] of rows.entries()){const s=d.segments[i];r.classList.toggle('playing',(players[s.track]||players.mixed)===a&&a.currentTime>=s.start&&a.currentTime<s.end);}};
  if(trackKeys.length>1){
    const tb=el('button',trackNames[k]||k);tb.type='button';tb.className='dock-track';tb.setAttribute('aria-pressed','false');
    tb.onclick=()=>selectTrack(k);dockTracks.append(tb);trackButtons.set(k,tb);
  }
}
// Pick the track that actually owns speech turns first so Play immediately works.
const preferredTrack=['mixed','remote','me'].find(k=>players[k]&&d.segments.some(s=>s.track===k))||trackKeys[0];
if(preferredTrack){active=players[preferredTrack];syncDock();}
else{$('#dock-transport').hidden=true;$('#dock-scrub').hidden=true;$('#raw-audio-panel').hidden=true;document.body.classList.add('dock-compact');}

pbToggle.onclick=()=>{if(!active)return;if(active.paused)void active.play().catch(()=>{noticeEl.textContent='Could not play this audio file. Check the local session folder.';noticeEl.hidden=false;});else active.pause();syncDock();};
pbBack.onclick=()=>{if(!active)return;active.currentTime=Math.max(0,(active.currentTime||0)-15);syncDock();};
pbFwd.onclick=()=>{if(!active)return;active.currentTime=Math.min(audioDur(active),(active.currentTime||0)+15);syncDock();};
pbSpeed.onclick=()=>{speedIdx=(speedIdx+1)%speeds.length;const rate=speeds[speedIdx];pbSpeed.textContent=rate+'x';for(const a of Object.values(players))a.playbackRate=rate;};
scrubber.oninput=()=>{if(!active)return;const tot=audioDur(active);active.currentTime=tot*(Number(scrubber.value)/1000);syncDock();};
const lanesToggle=$('#dock-lanes-toggle'),lanesWrap=$('#lanes-wrap');
function setLanes(hide){lanesWrap.hidden=hide;lanesToggle.setAttribute('aria-expanded',String(!hide));lanesToggle.textContent=hide?'Speakers ▸':'Speakers ▾';document.body.classList.toggle('dock-compact',hide);}
lanesToggle.onclick=()=>setLanes(!lanesWrap.hidden);
if(window.matchMedia?.('(max-width: 40rem)').matches&&preferredTrack)setLanes(true);

let playRequest=0;
function waitMedia(a,event){return new Promise((ok,no)=>{const done=()=>{clearTimeout(timer);a.removeEventListener(event,on);a.removeEventListener('error',off);};const on=()=>{done();ok();},off=()=>{done();no(Error('Media unavailable'));},timer=setTimeout(off,3500);a.addEventListener(event,on,{once:true});a.addEventListener('error',off,{once:true});});}
async function play(i){const s=d.segments[i],a=players[s.track]||players.mixed;if(!a)return;const request=++playRequest;active=a;Object.values(players).forEach(x=>x.pause());
 try{if(a.readyState<1)await waitMedia(a,'loadedmetadata');if(request!==playRequest)return;
 if(Math.abs(a.currentTime-s.start)>.04){a.currentTime=s.start;if(a.seeking)await waitMedia(a,'seeked');}
 if(request!==playRequest)return;if(Math.abs(a.currentTime-s.start)>.15)throw Error('Seek unavailable');a.playbackRate=speeds[speedIdx];await a.play();syncDock();}
 catch{if(request===playRequest){a.pause();noticeEl.textContent='Could not play this timestamp. Check the original audio file; the transcript is still available.';noticeEl.hidden=false;syncDock();}}
}

for(const [i,s] of d.segments.entries()){
  if(!groups.has(s.key))groups.set(s.key,[]);groups.get(s.key).push(i);
  const r=el('article'),av=el('span'),h=el('div'),playable=!!(players[s.track]||players.mixed),b=el(playable?'button':'span'),edit=el('button','Correct turn'),p=el('p',turnText(s));
  r.id='turn-'+(i+1);r.tabIndex=-1;av.className='avatar';av.setAttribute('aria-hidden','true');h.className='turn-head';
  const who=el('strong'),whoBadge=el('span');who.className='who';whoBadge.className='who-badge';b.className='stamp';
  if(playable){b.type='button';b.onclick=()=>play(i);}
  edit.type='button';edit.className='edit';edit.onclick=()=>{let v=prompt('Who spoke this turn? Leave empty to remove your override.',turns[i]||name(s,i));if(v===null)return;if(v.trim()&&valid(v))turns[i]=v.trim();else if(!v.trim())delete turns[i];else return;refresh();};
  h.append(who,whoBadge,b,edit);r.append(av,h,p);$('#transcript').append(r);rows.push(r);
}
function valid(s){return !!s.trim()&&s.trim().length<=90&&!/[\x00-\x1f\x7f]/.test(s);}
const query=$('#query'),speaker=$('#speaker');
function filterRows(){
 const q=query.value.trim(),rx=q?new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu'):null;let count=0;
 for(const [i,s] of d.segments.entries()){
  const row=rows[i],text=turnText(s),ranges=rx?[...text.matchAll(rx)]:[];
  row.hidden=!!(filter&&filter!==name(s,i))||!!(rx&&!ranges.length);if(row.hidden)continue;count++;
  const p=row.querySelector('p');if(!rx){p.textContent=text;continue;}p.replaceChildren();let at=0;
  for(const hit of ranges){p.append(text.slice(at,hit.index),el('mark',hit[0]));at=hit.index+hit[0].length;}p.append(text.slice(at));
 }
 $('#matches').textContent=count===0?'No matching turns. Try another word or clear the filters.':count+' of '+rows.length+' transcript '+(rows.length===1?'turn':'turns');$('#reset').hidden=!filter&&!q;
}
function showTurn(index){if(!rows[index])return;selectTab('transcript');filter='';speaker.value='';query.value='';$('#clear').hidden=true;filterRows();const target=rows[index];target.scrollIntoView({block:'center'});target.focus({preventScroll:true});}

const actionOwners=[];
for(const [key,heading] of [['summary','Recap'],['actions','Follow-ups']]){
 const items=(d.notes?.[key]||[]).filter(n=>Number.isInteger(n.index)&&rows[n.index]&&typeof n.text==='string');if(!items.length)continue;
 const box=el('section'),list=el('ul');box.append(el('h2',heading));if(key==='summary')box.append(el('small','Local model notes. Click a timestamp to jump to the source turn.'));
 for(const n of items){const li=el('li'),b=el('button',stamp(d.segments[n.index].start));b.type='button';b.className='jump';b.title='Read the source turn';b.setAttribute('aria-label','Read source turn at '+b.textContent);b.onclick=()=>showTurn(n.index);li.append(b);const body=el('span');if(key==='actions'){const who=el('strong',name(d.segments[n.index],n.index)+': ');actionOwners.push({node:who,index:n.index});body.append(who);}body.append(document.createTextNode(n.text));li.append(body);list.append(li);}box.append(list);$('#notes').append(box);
}
query.oninput=filterRows;speaker.onchange=()=>{filter=speaker.value;refresh();};$('#reset').onclick=()=>{filter='';speaker.value='';query.value='';refresh();query.focus();};

function refresh(){
  const labs=new Map();
  for(const[i,s]of d.segments.entries()){const n=name(s,i);if(!labs.has(n))labs.set(n,[]);labs.get(n).push(i);}
  const keys=[...labs.keys()];
  const colorOf=n=>colors[keys.indexOf(n)%colors.length];
  for(const[i,s]of d.segments.entries()){
    const n=name(s,i),c=colorOf(n),r=rows[i];
    const edited=Object.hasOwn(turns,i)||Object.hasOwn(alias,s.key);
    const badge=edited?'confirmed':s.source==='voice-match'?'suggested':s.source==='voice-cluster'?'unnamed':s.source==='uncertain'?'unclear':'';
    const av=r.querySelector('.avatar');av.textContent=initial(n);av.style.background=c;
    r.style.setProperty('--rail',c);
    r.querySelector('.who').textContent=n;
    const wb=r.querySelector('.who-badge');wb.textContent=badge?'· '+badge:'';wb.hidden=!badge;
    const bt=r.querySelector('.stamp');bt.textContent=stamp(s.start);
    if(bt.tagName==='BUTTON')bt.setAttribute('aria-label','Play '+n+' at '+fullStamp(s.start));
    r.title=edited?'User-confirmed label':s.source||'';
  }
  for(const o of actionOwners)o.node.textContent=name(d.segments[o.index],o.index)+': ';
  speaker.replaceChildren(new Option('All speakers',''),...keys.map(n=>new Option(n,n)));
  if(!labs.has(filter))filter='';
  speaker.value=filter;$('#clear').hidden=!filter;
  filterRows();
  $('#lanes').replaceChildren();playheads.length=0;
  const stats=[];let totalSec=0;
  for(const[n,ids]of labs){
    let sec=0,end=-1;
    for(const i of ids){const s=d.segments[i];sec+=Math.max(0,s.end-Math.max(s.start,end));end=Math.max(end,s.end);}
    stats.push({n,ids,sec,color:colorOf(n)});totalSec+=sec;
  }
  const clip=document.createDocumentFragment();
  for(const {n,ids,sec,color} of stats){
    const pct=totalSec>0?Math.round(100*sec/totalSec):0;
    const line=el('div'),btn=el('button'),dot=el('span'),nm=el('span',n),bar=el('div'),ph=el('span'),pc=el('span',pct+'%');
    line.className='lane';btn.type='button';btn.className='lane-btn'+(filter===n?' active':'');btn.title=`Filter by ${n} (${Math.round(sec)}s)`;btn.setAttribute('aria-pressed',String(filter===n));
    btn.onclick=()=>{filter=filter===n?'':n;refresh();};
    dot.className='lane-dot';dot.style.background=color;dot.setAttribute('aria-hidden','true');nm.className='lane-name';btn.append(dot,nm);
    bar.className='bar';ph.className='playhead';bar.append(ph);playheads.push(ph);
    for(const i of ids){
      const s=d.segments[i],span=el('button');span.type='button';span.className='mark';
      span.style.cssText=`left:${100*s.start/duration}%;width:${Math.max(.35,100*(s.end-s.start)/duration)}%;background:${color}`;
      span.title=`${stamp(s.start)} · ${n}`;
      const playable=!!(players[s.track]||players.mixed);
      span.setAttribute('aria-label',(playable?'Play':'Read')+' turn at '+span.title);
      span.onclick=()=>playable?play(i):showTurn(i);
      bar.append(span);
    }
    pc.className='lane-pct';line.append(btn,bar,pc);clip.append(line);
  }
  $('#lanes').append(clip);syncDock();
  $('#edits').textContent=`${Object.keys(alias).length} group and ${Object.keys(turns).length} turn overrides. Changes stay in this tab until exported.`;
}
let renameable=0;
for(const[k,ids] of groups){
  if(/^(Remote|Unknown|unknown|unresolved|overlap|mixed)$/i.test(k))continue;
  renameable++;
  const l=el('label',d.segments[ids[0]].baseName+' ('+ids.length+(ids.length===1?' turn)':' turns)')),input=el('input');
  input.maxLength=90;input.placeholder='New display name…';input.value=alias[k]||'';
  input.onchange=()=>{if(input.value.trim()&&valid(input.value))alias[k]=input.value.trim();else delete alias[k];filter='';refresh();};
  l.append(input);$('#names').append(l);
}
if(!renameable){const hint=el('p','No speaker groups to rename in this recording. Use “Correct turn” on individual turns above.');hint.className='empty-hint';$('#names').append(hint);}

const save=(fileName,data,type)=>{const a=el('a');const u=URL.createObjectURL(new Blob([data],{type}));a.download=fileName;a.href=u;a.click();setTimeout(()=>URL.revokeObjectURL(u),5000);};
$('#clear').onclick=()=>{filter='';refresh();};
// Participant text is literal speech, not Markdown markup or a link destination.
const literal=v=>String(v).replace(/[\x00-\x1f\x7f]+/g,' ').replace(/[\\\x60*_{}\[\]()<>#!|~+\-]/g,'\\$&');
const documentMarkdown=()=>['# '+literal(title),d.partial?'**Partial recording.**':'',d.report?'## Meeting notes\n\n'+d.report.trim().replace(/^# [^\n]*\n+/,''):'','## Transcript'+(hasCleaned&&textView==='cleaned'?' (Cleaned)':''),...d.segments.map((s,i)=>'**'+literal(name(s,i))+(s.source==='voice-match'&&!Object.hasOwn(turns,i)&&!Object.hasOwn(alias,s.key)?' (suggested)':'')+' | '+fullStamp(s.start)+'**\n\n'+literal(turnText(s)))].filter(Boolean).join('\n\n')+'\n';
const manual=$('#copy-manual'),feedback=$('#copy-status');
async function copy(text,ok){manual.hidden=true;manual.value='';try{await navigator.clipboard.writeText(text);feedback.textContent=ok;}catch{manual.hidden=false;manual.value=text;manual.focus();manual.select();feedback.textContent='Clipboard unavailable. The text is selected below; press ⌘C or Ctrl+C.';}}
$('#copy-md').onclick=()=>copy(documentMarkdown(),'Copied meeting Markdown.');
function localLink(){const u=new URL(location.href);if(u.protocol!=='file:'||u.host)return null;u.search='';const hit=/^#turn-([1-9]\d{0,7})$/.exec(u.hash);const i=hit?Number(hit[1])-1:-1;const ok=i>=0&&i<rows.length;if(!ok)u.hash='';return '['+literal(title+(ok?' · '+fullStamp(d.segments[i].start):''))+'](<'+u.href.replace(/</g,'%3C').replace(/>/g,'%3E')+'>)';}
$('#copy-link').onclick=()=>{const link=localLink();if(link)copy(link,'Copied Markdown link. It opens only on this Mac.');else feedback.textContent='Open the saved review on this Mac to copy its local link.';};
$('#md').onclick=()=>save('meeting.md',documentMarkdown(),'text/markdown;charset=utf-8');
$('#labels').onclick=()=>save('speaker-corrections.json',JSON.stringify({version:1,id:d.id,fingerprint:d.plan.fingerprint,groups:alias,turns},null,2),'application/json');
$('#apply').textContent=`bin/crisp labels ${d.id} ~/Downloads/speaker-corrections.json`;
$('#copy-apply').onclick=()=>copy($('#apply').textContent,'Copied labels command.');
$('#copy-ingest').onclick=()=>{if(hasUuid)copy($('#ingest-command').textContent,'Copied local knowledge base command.');};
refresh();
// The fragment contains only a one-based turn number. Navigation never starts media.
const followTurn=()=>{const hit=/^#turn-([1-9]\d{0,7})$/.exec(location.hash);if(hit&&Number(hit[1])<=rows.length)showTurn(Number(hit[1])-1);};
window.addEventListener('hashchange',followTurn);followTurn();
}
export async function makePlayer(d,m,segments,base=segments,plan={},notes={}){const inputs=m.inputs||Object.fromEntries(['me','remote'].filter(t=>m.counts?.[t]).map(t=>[t,`${t}.webm`]));return writePlayer(d,{id:m.id,title:m.libraryTitle||m.title,createdAt:m.createdAt,asrEngine:m.asrEngine||'',asrModel:m.asrModel||'',cleanupModel:m.cleanupModel||'',notes,partial:!!m.partial,segments:segments.map((s,i)=>({start:s.start,end:s.end,text:s.text,...(typeof s.cleanText==='string'&&s.cleanText&&s.cleanText!==s.text?{cleanText:s.cleanText}:{}),track:s.track,key:groupKey(base[i]),baseName:base[i].speaker,source:s.speakerSource||s.attribution||''})),inputs,plan:{fingerprint:fingerprint(base),groups:plan.groups||{},turns:plan.turns||{}}});}
export async function writePlayer(d,payload){const nonce=randomBytes(16).toString('hex'),inputs={};for(const [track,f] of Object.entries(payload.inputs||{})){if(!['me','remote','mixed'].includes(track)||typeof f!=='string'||!/^(me|remote|mixed)\.[a-z0-9]{1,6}$/.test(f))continue;if(await lstat(path.join(d,f)).then(x=>x.isFile(),()=>false))inputs[track]=f;}const data=JSON.stringify({...payload,inputs,report:await readPlayerReport(d)}).replace(/</g,'\\u003c');await atomic(path.join(d,'player.html'),`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; media-src 'self' file:; base-uri 'none'; form-action 'none'"><title>Crisp Local | Call review</title><style>${styles}</style><body>${layout}<script nonce="${nonce}">(${render.toString().replace('paintReport(',()=> '('+renderReport.toString()+')(') })(${data});</script></html>`);}
