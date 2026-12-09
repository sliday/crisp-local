// A normal page parser has already created <head> before a parser-loaded script runs.
// A fresh empty top Document provides the real early-install surface, without rewriting timing guards.
const init=async()=>{
  const g=globalThis.fixtureGuards;
  // Fetch is not execution. Ensure the source exists BEFORE clearing the old document.
  const source=await fetch('/observer.js'); if(!source.ok)throw Error('Observer not available: '+await source.text());
  document.open();
  if(document.readyState!=='loading'||document.head||document.body||document.scripts.length)throw Error('Could not create an early empty document');
  await import('/observer.js');
  document.write(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Crisp one-click RTC loopback rehearsal</title></head><body><h1>Crisp one-click RTC loopback rehearsal</h1><p>Only generated local audio. No meeting, input devices or speakers. Keep this page visible until the result appears. Do not grant any device or sharing permissions.</p><button id="run" disabled>Run one-click loopback test</button> <button id="baseline" disabled>Run observer-only test</button><pre id="log" role="status">Preparing…</pre></body></html>`);
  document.close();
  if(!g?.ready)throw Error(g?.error||'Hardware guards unavailable');
  await import('/oneclick-fixture.js');
};
// document.open() from an active parser script can be ignored. Run after the original parser exits.
setTimeout(()=>init().catch(e=>{ const msg=document.createElement('pre');msg.textContent='FAIL: '+e.message; (document.body||document.appendChild(document.createElement('html'))).append(msg); }),0);
