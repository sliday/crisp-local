import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir,access} from 'node:fs/promises';
const root=new URL('../',import.meta.url);
test('shipped extension never requests desktop, tab, or system playback capture',async()=>{
 const files=(await readdir(root)).filter(f=>/\.(?:js|html)$/.test(f));
 for(const name of files){
  const s=await readFile(new URL(name,root),'utf8');
  assert.doesNotMatch(s,/\b(?:getDisplayMedia|getMediaStreamId|chooseDesktopMedia)\s*\(/,name);
  if(name!=='background-recorder.js'&&name!=='options.js')assert.doesNotMatch(s,/\bgetUserMedia\s*\(/,name);
 }
 const manifest=JSON.parse(await readFile(new URL('manifest.json',root)));
 for(const p of ['desktopCapture','tabCapture','audioCapture'])assert(!manifest.permissions.includes(p));
 for(const name of ['mic-permission.html','mic-permission-page.js','mic-permission.js'])await assert.rejects(access(new URL(name,root)),{code:'ENOENT'});
});
test('widget exposes explicit Mic: On/Off consent control and live Mic off mute',async()=>{
 const widget=await readFile(new URL('meet-widget.js',root),'utf8');
 assert.match(widget,/capturePolicy:'meeting-two-sided-v1'/);
 assert.match(widget,/Mic: On/);
 assert.match(widget,/Mic: Off/);
 assert.match(widget,/Mic off/);
});
