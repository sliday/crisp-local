const $=id=>document.getElementById(id),set=t=>{$('status').textContent=t;};
const bridge=async data=>{const r=await chrome.runtime.sendNativeMessage('app.crisp_local.bridge',data);if(!r||r.error)throw Error(r?.error||'Local helper unavailable.');return r;};
const labels = new Map(Object.entries({recording:'In progress or awaiting final audio',queued:'Queued for transcription',processing:'Processing audio',reviewed:'Review ready',ingested:'Saved to private brain',imported:'Imported',needs_attention:'Needs attention'}));
const dayFormat = new Intl.DateTimeFormat(undefined,{weekday:'long',month:'short',day:'numeric',year:'numeric'});
const timeFormat = new Intl.DateTimeFormat(undefined,{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function el(tag, cls, text) {
  const node=document.createElement(tag); if(cls) node.className=cls;
  if(text!==undefined) node.textContent=text; return node;
}
function recordingRow(x,date){
  const row=el('article','row'), valid=Number.isFinite(date.getTime());
  const time=el('time','clock',valid?timeFormat.format(date):'--:--');
  if(valid){time.dateTime=date.toISOString();time.title=date.toLocaleString();}
  // Strip only the exact machine-generated title. Never rewrite named imports.
  const generated=!x.imported && /^Meet ([a-z]{3}-[a-z]{4}-[a-z]{3}) \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.exec(x.title);
  const name=generated?generated[1]:x.title||'Untitled recording';
  const identity=el('div','identity'); identity.append(el('div','source',x.imported?'Imported audio':'Google Meet'),el('h4','',name));
  const completed=x.state==='reviewed'||x.state==='ingested';
  const states=el('div','state-cell'), attention=x.state==='needs_attention'||(completed&&!x.review);
  const state=completed&&!x.review?'Review unavailable':labels.get(x.state)||'Status unavailable';
  const badge=el('span','badge '+(x.partial||attention?'warn':completed&&x.review?'ok':''),x.partial?'Partial recording':state);
  states.append(badge); if(x.partial)states.append(el('span','note',state));
  const actions=el('div','actions');
  function renderDefaultActions(){
    const buttons=[];
    for(const [kind,text] of [...(x.review?[['review','Open review']]:[]),['folder','Show in Finder']]){
      const btn=el('button',kind==='review'?'primary':'',text); btn.type='button';
      btn.setAttribute('aria-label',text+' for '+name+(valid?', '+date.toLocaleString():''));
      btn.onclick=()=>bridge({op:'open-item',id:x.id,kind}).catch(e=>set(e.message)); buttons.push(btn);
    }
    if(x.state!=='recording'&&x.state!=='processing'){
      const del=el('button','danger-ghost','Delete'); del.type='button';
      del.setAttribute('aria-label','Delete '+name+(valid?', '+date.toLocaleString():''));
      del.onclick=()=>{
        const confirmBtn=el('button','danger','Confirm delete'); confirmBtn.type='button';
        const cancelBtn=el('button','','Cancel'); cancelBtn.type='button';
        const timer=typeof setTimeout==='function'?setTimeout(()=>{if(actions.isConnected!==false)renderDefaultActions();},6000):null;
        cancelBtn.onclick=()=>{if(timer)clearTimeout(timer);renderDefaultActions();};
        confirmBtn.onclick=async()=>{
          if(timer)clearTimeout(timer);
          confirmBtn.disabled=true; cancelBtn.disabled=true;
          try{await bridge({op:'delete-item',id:x.id});set('Deleted recording.');await refresh();}
          catch(e){set(e.message);renderDefaultActions();}
        };
        actions.replaceChildren(confirmBtn,cancelBtn);
      };
      buttons.push(del);
    }
    actions.replaceChildren(...buttons);
  }
  renderDefaultActions();
  row.append(time,identity,states,actions);return row;
}
async function refresh(){
  const button=$('refresh'); if(button.disabled)return;button.disabled=true;
  try{const res=await bridge({op:'library'});const {items}=res;const ingestBox=$('auto-ingest');if(ingestBox&&typeof res.autoIngest==='boolean')ingestBox.checked=res.autoIngest;if(res.settings||res.models)syncAsrControls(res.settings||{},res.models||{});const groups=new Map();
    for(const x of items){const date=new Date(x.at),day=Number.isFinite(date.getTime())?dayFormat.format(date):'Date unavailable';
      if(!groups.has(day)){const section=el('section','day'),rows=el('div','rows');section.append(el('h3','',day),rows);groups.set(day,{section,rows});}
      groups.get(day).rows.append(recordingRow(x,date));
    }
    $('count').textContent=String(items.length);$('library').replaceChildren(...Array.from(groups.values(),g=>g.section));
    if(!items.length)$('library').append(el('p','state','No recordings yet. After everyone agrees, click Record in a joined Meet call.'));
    $('list-status').textContent=items.length+' recent recording'+(items.length===1?'':'s')+'.';
  }catch{const message='Could not load recordings from the local helper. Check that Crisp is installed, then refresh the list.';
    $('count').textContent='';$('library').replaceChildren(el('p','state',message));$('list-status').textContent=message;
  }finally{button.disabled=false;}
}
// Search is transient: the query goes only to the native helper, and only on submit.
const queryInput=$('search-query'), resultList=$('search-results'), searchStatus=$('search-status');
let searchVersion=0;
function searchView(active){
  $('recent-recordings').hidden=active;
  $('refresh').hidden=active;
  $('results-heading').hidden=!active;
  resultList.replaceChildren(); resultList.hidden=true;
  searchStatus.textContent='';
}
function resetSearch(){
  ++searchVersion; queryInput.setCustomValidity('');
  $('clear-search').hidden=!queryInput.value; searchView(false);
}
function turnTime(seconds){
  if(!Number.isFinite(seconds)||seconds<0)return '';
  const s=Math.floor(seconds), h=Math.floor(s/3600), m=Math.floor(s/60)%60;
  return (h?h+':'+String(m).padStart(2,'0'):String(m))+':'+String(s%60).padStart(2,'0');
}
function searchHit(hit,version){
  const turn=Number.isSafeInteger(hit.index)&&hit.index>=0;
  const generated=typeof hit.title==='string'&&/^Meet ([a-z]{3}-[a-z]{4}-[a-z]{3}) \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.exec(hit.title);
  const title=generated?'Meet · '+generated[1]:hit.title||'Untitled recording';
  if(!turn && hit.index!==null)throw Error('Invalid result');
  const row=el('li','search-hit'), body=el('div','hit-body'), date=new Date(hit.at);
  const dateLabel=hit.at!=null && Number.isFinite(date.getTime()) ? date.toLocaleString() : '';
  const stamp=turn?turnTime(hit.start):'';
  body.append(el('div','source',[turn?'Transcript':'Title',stamp,dateLabel].filter(Boolean).join(' · ')),el('h3','',title));
  if(turn && hit.snippet)body.append(el('p','hit-snippet',hit.snippet));
  const actions=el('div','actions');
  function action(text,request,primary){
    const button=el('button',primary?'primary':'',text); button.type='button';
    button.setAttribute('aria-label',[text,title,stamp,dateLabel].filter(Boolean).join(', '));
    button.onclick=async()=>{
      if(version!==searchVersion || button.disabled)return;
      button.disabled=true;
      try{
        const reply=await bridge(request);
        if(request.op==='open-turn' && version===searchVersion){
          const url=new URL(reply.url);
          if(url.protocol!=='file:' || url.host || url.search || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(request.id) || !url.pathname.endsWith('/sessions/'+request.id+'/player.html') || url.hash!=='#turn-'+(request.index+1))throw Error('Invalid local review');
          await chrome.tabs.create({url:url.href});
        }
      }catch{if(version===searchVersion)searchStatus.textContent='Could not open this local recording. Try searching again.';}
      finally{button.disabled=false;}
    };
    actions.append(button);
  }
  if(turn)action('Open turn',{op:'open-turn',id:hit.id,index:hit.index},true);
  else {
    if(hit.review)action('Open review',{op:'open-item',id:hit.id,kind:'review'},true);
    action('Show in Finder',{op:'open-item',id:hit.id,kind:'folder'},false);
  }
  row.append(body,actions);return row;
}
queryInput.oninput=resetSearch;
$('clear-search').onclick=()=>{queryInput.value='';resetSearch();queryInput.focus();};
$('library-search').onsubmit=async event=>{
  event.preventDefault();
  const query=queryInput.value.trim();
  if(!query || query.length>160){resetSearch();queryInput.setCustomValidity('Enter 1 to 160 characters to search.');queryInput.reportValidity();return;}
  const version=++searchVersion;
  searchView(true); $('clear-search').hidden=false; searchStatus.textContent='Searching this Mac…';
  try{
    const {hits,limited}=await bridge({op:'search',query});
    if(version!==searchVersion)return;
    resultList.replaceChildren(...hits.map(hit=>searchHit(hit,version)));resultList.hidden=!hits.length;
    const summary=hits.length?`${hits.length} ${hits.length===1?'match':'matches'}`:'No matches';
    searchStatus.textContent=`${summary} for “${query}”.`+(limited?' Search limits reached; some recordings or matches may be omitted.':'');
  }catch{if(version===searchVersion)searchStatus.textContent='Could not search recordings on this Mac. Check that the local helper is installed, then try again.';}
};
// Storage is not display text. Unknown stages and extra fields never reach the DOM.
const traceLabels = new Map([
  ['widget-start', 'Record clicked in Meet'],
  ['toolbar-start', 'Recording requested from the extension toolbar'],
  ['document-check', 'Checking the active Meet tab'],
  ['document-failed', 'Could not verify the active Meet tab'],
  ['start-busy', 'A recording start is already in progress'],
  ['already-active', 'Recorder is already active'],
  ['mic-check', 'Checking microphone permission'],
  ['mic-denied', 'Microphone permission was not granted'],
  ['offscreen-open', 'Opening the background recorder'],
  ['offscreen-failed', 'Could not open the background recorder'],
  ['settings-failed', 'Could not access local recording settings'],
  ['helper-connect', 'Connecting to the local helper'],
  ['helper-failed', 'Could not connect to the local helper'],
  ['helper-ready', 'Local helper connected'],
  ['capture-request', 'Requesting tab audio from the browser'],
  ['capture-failed', 'Browser did not grant tab audio'],
  ['proof-request', 'Requesting permission to capture call audio'],
  ['proof-failed', 'Could not authorize call audio capture'],
  ['relay-arm', 'Preparing the call audio relay'],
  ['relay-arm-failed', 'Could not prepare the call audio relay'],
  ['main-start', 'Connecting to audio in the Meet page'],
  ['main-failed', 'Could not connect to audio in the Meet page'],
  ['observer-late', 'Audio capture was not ready when Meet loaded'],
  ['invalid-proof', 'Call audio authorization was not valid'],
  ['main-ready', 'Meet audio connection is ready'],
  ['engine-start', 'Starting the background recorder'],
  ['engine-verified', 'Background recorder verified'],
  ['engine-recording', 'Recording started'],
  ['engine-failed', 'Background recorder could not start'],
  ['engine-no-reply', 'Background recorder did not reply'],
  ['engine-audio-timeout', 'Browser audio did not start in time'],
  ['relay-handshake-failed', 'Call audio relay could not connect'],
  ['relay-engine-timeout', 'Call audio relay did not connect in time'],
  ['engine-mic-failed', 'Recorder could not open the microphone'],
  ['engine-journal-failed', 'Recorder could not access local audio storage'],
  ['engine-audio-failed', 'Browser audio or the noise filter could not start'],
  ['engine-encoder-failed', 'Recorder could not start audio encoding'],
  ['engine-busy', 'Another recorder is open'],
  ['engine-helper-failed', 'Recorder could not reach the local helper'],
  ['stop-pending', 'Stop requested while recording was starting'],
  ['tab-changed', 'Meet tab changed during startup'],
  ['start-cancelled', 'Recording start cancelled'],
]);
const traceKey = 'crispStartTrace';
const traceLimit = 80;
const traceClock = new Intl.DateTimeFormat(undefined, {
  year:'numeric', month:'short', day:'numeric', hour:'2-digit', minute:'2-digit', second:'2-digit', fractionalSecondDigits:3,
});
function renderTrace(value) {
  const rows = [];
  for (const entry of (Array.isArray(value) ? value.slice(-traceLimit).reverse() : [])) {
    const label = traceLabels.get(entry?.stage);
    if (!label || !Number.isSafeInteger(entry.at) || entry.at < 0 || entry.at > 8640000000000000) continue;
    const time = document.createElement('time'), item = document.createElement('li');
    const date = new Date(entry.at);
    time.dateTime = date.toISOString();
    time.textContent = traceClock.format(date);
    item.append(time, ' ' + label);
    rows.push(item);
  }
  $('trace-list').replaceChildren(...rows);
  $('trace-list').hidden = !rows.length;
  $('trace-status').textContent = rows.length ? '' : Array.isArray(value) && value.length
    ? 'No recognized recording steps in recent history.' : 'No recording start steps yet.';
}
async function watchTrace() {
  let receivedChange = false;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !Object.hasOwn(changes, traceKey)) return;
    receivedChange = true;
    renderTrace(changes[traceKey].newValue);
  });
  try {
    const saved = await chrome.storage.local.get(traceKey);
    if (!receivedChange) renderTrace(saved[traceKey]);
  } catch {
    if (!receivedChange) $('trace-status').textContent = 'Could not load recording diagnostics.';
  }
}
void watchTrace();
const verifiedPhases = new Map([
  ['idle', 'Background recorder ready (idle).'],
  ['starting', 'Background recorder is starting.'],
  ['recording', 'Background recorder is recording.'],
  ['stopping', 'Background recorder is stopping.'],
]);
$('check-recorder').onclick = async () => {
  const button = $('check-recorder'), result = $('check-result');
  if (button.disabled) return;
  button.disabled = true;
  result.textContent = 'Checking the background recorder…';
  let message = 'Could not verify the background recorder.';
  try {
    const r = await chrome.runtime.sendMessage({type:'crisp:diagnose-engine'});
    if (r?.unboundFailure === false) {
      if (r.verified === true) message = verifiedPhases.get(r.phase) || message;
      else if (r.verified === false && r.phase === 'idle') message = 'Recorder not started yet.';
    }
  } catch { /* Do not display raw transport errors. */ }
  finally { result.textContent = message; button.disabled = false; }
};
const validBackends = new Set(['werman', 'werman-gentle', 'classic']);
const {noiseBackend='werman'}=await chrome.storage.local.get(['noiseBackend']);
$('backend').value=validBackends.has(noiseBackend)?noiseBackend:'werman';
$('backend').onchange=async()=>{
  const next=validBackends.has($('backend').value)?$('backend').value:'werman';
  const note=$('backend-status');
  try{await chrome.storage.local.set({noiseBackend:next});if(note)note.textContent='Filter saved. Applies to the next recording.';}
  catch{if(note)note.textContent='Could not save noise filter setting.';}
};
const micButton=$('check-mic');
if(micButton) micButton.onclick=async()=>{
  const out=$('mic-perm-status');
  if(micButton.disabled)return;
  micButton.disabled=true;
  if(out)out.textContent='Checking microphone permission…';
  try{
    const stream=await navigator.mediaDevices.getUserMedia({audio:true,video:false});
    stream.getTracks().forEach(t=>t.stop());
    if(out)out.textContent='Microphone access is ready for Crisp Local.';
  }catch{
    if(out)out.textContent='Microphone access was denied or unavailable. Check browser site permissions or toggle Mic: Off in Meet.';
  }finally{micButton.disabled=false;}
};
let defaultCleanupPromptText='';
function syncAsrControls(settings, models){
  const asrSel=$('asr-engine'), wWrap=$('whisper-model-wrap'), wSel=$('whisper-model'), cSel=$('cleanup-model'), rSel=$('review-model'), pBox=$('cleanup-prompt');
  if(!asrSel||!cSel||!pBox)return;
  if(typeof models.defaultCleanupPrompt==='string'&&models.defaultCleanupPrompt) defaultCleanupPromptText=models.defaultCleanupPrompt;
  asrSel.value=settings.asrEngine==='whisper'?'whisper':'parakeet';
  if(wSel){
    const wList=Array.isArray(models.whisperModels)?models.whisperModels:[];
    const opts=[el('option','',wList.length?'Auto ('+wList[0].name+')':'No local .bin models found')];
    opts[0].value='';
    for(const m of wList){const o=el('option','',`${m.name}${m.sizeMB?` (${m.sizeMB} MB)`:''}`);o.value=m.name;opts.push(o);}
    wSel.replaceChildren(...opts);
    wSel.value=typeof settings.whisperModel==='string'?settings.whisperModel:'';
  }
  if(wWrap) wWrap.hidden=asrSel.value!=='whisper';
  const oList=Array.isArray(models.ollamaModels)?models.ollamaModels:[];
  const cOpts=[el('option','','Off (original ASR only)')]; cOpts[0].value='';
  const seen=new Set(['']);
  for(const m of oList){
    const o=el('option','',`${m.name}${m.sizeGB?` (${m.sizeGB} GB)`:''}`);
    o.value=m.name; cOpts.push(o); seen.add(m.name);
  }
  if(settings.cleanupModel&&!seen.has(settings.cleanupModel)){
    const o=el('option','',`${settings.cleanupModel} (saved)`);
    o.value=settings.cleanupModel; cOpts.push(o);
  }
  cSel.replaceChildren(...cOpts);
  cSel.value=typeof settings.cleanupModel==='string'?settings.cleanupModel:'';
  if(rSel){
    const rOpts=[el('option','','Default (gemma4:e4b-mlx)')]; rOpts[0].value='';
    const rSeen=new Set(['']);
    for(const m of oList){
      const o=el('option','',`${m.name}${m.sizeGB?` (${m.sizeGB} GB)`:''}`);
      o.value=m.name; rOpts.push(o); rSeen.add(m.name);
    }
    if(settings.reviewModel&&!rSeen.has(settings.reviewModel)){
      const o=el('option','',`${settings.reviewModel} (saved)`);
      o.value=settings.reviewModel; rOpts.push(o);
    }
    rSel.replaceChildren(...rOpts);
    rSel.value=typeof settings.reviewModel==='string'?settings.reviewModel:'';
  }
  pBox.placeholder=defaultCleanupPromptText||pBox.placeholder;
  if(typeof settings.cleanupPrompt==='string') pBox.value=settings.cleanupPrompt;
}
const asrSel=$('asr-engine'), wWrap=$('whisper-model-wrap'), saveAsrBtn=$('save-asr'), resetPromptBtn=$('reset-prompt');
if(asrSel) asrSel.onchange=()=>{ if(wWrap) wWrap.hidden=asrSel.value!=='whisper'; };
if(resetPromptBtn) resetPromptBtn.onclick=()=>{ const pBox=$('cleanup-prompt'); if(pBox) pBox.value=''; };
if(saveAsrBtn) saveAsrBtn.onclick=async()=>{
  const out=$('asr-status');
  if(saveAsrBtn.disabled)return;
  saveAsrBtn.disabled=true;
  try{
    const patch={
      asrEngine:$('asr-engine')?.value==='whisper'?'whisper':'parakeet',
      whisperModel:$('whisper-model')?.value||'',
      cleanupModel:$('cleanup-model')?.value||'',
      reviewModel:$('review-model')?.value||'',
      cleanupPrompt:($('cleanup-prompt')?.value||'').trim(),
    };
    const saved=await bridge({op:'set-settings',...patch});
    if(out) out.textContent=`Saved: ${saved.asrEngine==='whisper'?'Whisper':'Parakeet v3'} ASR · Cleanup ${saved.cleanupModel||'Off'} · Notes ${saved.reviewModel||'Default'}. Applies to next recording.`;
  }catch{
    if(out) out.textContent='Could not save transcription settings.';
  }finally{saveAsrBtn.disabled=false;}
};
const autoIngestBox=$('auto-ingest');
if(autoIngestBox) autoIngestBox.onchange=async()=>{
  const next=Boolean(autoIngestBox.checked), out=$('ingest-status');
  autoIngestBox.disabled=true;
  try{
    await bridge({op:'set-settings',autoIngest:next});
    if(out)out.textContent=next?'Auto-ingest enabled. Finished recordings will save to Crisp Private Brain.':'Auto-ingest paused. Recordings remain local until ingested.';
  }catch{
    autoIngestBox.checked=!next;
    if(out)out.textContent='Could not save auto-ingest setting.';
  }finally{autoIngestBox.disabled=false;}
};
const ingestNowBtn=$('ingest-now');
if(ingestNowBtn) ingestNowBtn.onclick=async()=>{
  const out=$('ingest-status');
  if(ingestNowBtn.disabled)return;
  ingestNowBtn.disabled=true;
  if(out)out.textContent='Ingesting reviewed recordings into Crisp Private Brain…';
  try{
    const r=await bridge({op:'ingest-reviewed'});
    const msg=r.ingested?`Saved ${r.ingested} recording${r.ingested===1?'':'s'} to Crisp Private Brain.`+(r.failed?` ${r.failed} failed.`:''):r.failed?`${r.failed} recording${r.failed===1?'':'s'} could not be ingested.`:'All reviewed recordings are already in Crisp Private Brain.';
    if(out)out.textContent=msg;
    await refresh();
  }catch{
    if(out)out.textContent='Could not run private gbrain ingest. Check Bun/gbrain installation.';
  }finally{ingestNowBtn.disabled=false;}
};
$('refresh').onclick=refresh;await refresh();
