// Static body fragment. The renderer fills the placeholders with DOM text nodes.
export const layout = `
<a class="skip" href="#reading-heading">Skip to transcript</a>
<header class="mast"><div class="wrap mast-inner">
  <div class="brand"><svg viewBox="0 0 32 32" width="24" height="24" aria-hidden="true" focusable="false"><rect width="32" height="32" rx="8" fill="currentColor"/><path d="M8 14v4m4-9v14m4-17v20m4-16v12m4-8v4" fill="none" stroke="var(--bg)" stroke-linecap="round" stroke-width="2.3"/></svg>Crisp <span>Local</span></div>
  <span class="eyebrow">Meeting review</span>
</div></header>
<main class="wrap">
  <header class="session">
    <div class="session-top">
      <div class="session-title">
        <h1>Meeting transcript</h1>
        <p id="session-meta"></p>
      </div>
      <div class="actions" role="group" aria-label="Transcript actions">
        <button type="button" id="copy-md">Copy Markdown</button>
        <button type="button" id="copy-link" aria-describedby="link-hint">Copy link</button>
        <button type="button" id="md">Export .md</button>
      </div>
    </div>
    <p id="notice" hidden></p>
    <p id="link-hint" class="sr">The review link opens on this Mac only.</p>
    <p id="copy-status" role="status" aria-atomic="true"></p>
    <textarea id="copy-manual" aria-label="Text to copy manually" rows="4" readonly hidden></textarea>
  </header>

  <div class="mode-bar" role="tablist" aria-label="Review sections">
    <button type="button" role="tab" id="tab-transcript" aria-selected="true" aria-controls="panel-transcript">Transcript <span class="tab-count" id="tab-transcript-count"></span></button>
    <button type="button" role="tab" id="tab-notes" aria-selected="false" aria-controls="panel-notes" hidden>AI Notes <span class="tab-count" id="tab-notes-count"></span></button>
  </div>

  <section id="panel-notes" role="tabpanel" aria-labelledby="tab-notes" hidden>
    <div id="notes"></div>
    <div id="report-body"></div>
  </section>

  <section id="panel-transcript" class="reading" role="tabpanel" aria-labelledby="tab-transcript">
    <h2 id="reading-heading" class="sr">Transcript</h2>
    <div class="filters" role="search" aria-label="Filter transcript">
      <label class="search-field"><span class="sr">Search transcript</span><input type="search" id="query" name="q" placeholder="Search transcript…" autocomplete="off" maxlength="200"></label>
      <label class="speaker-field"><span class="sr">Filter by speaker</span><select id="speaker" name="speaker"></select></label>
      <div class="text-mode" id="text-mode" role="group" aria-label="Transcript text version" hidden>
        <button type="button" id="view-cleaned" aria-pressed="true">Cleaned</button>
        <button type="button" id="view-original" aria-pressed="false">Original</button>
      </div>
      <span class="hit-steps" id="hit-steps" role="group" aria-label="Search results" hidden><button type="button" id="hit-prev" aria-label="Result before" title="Result before (↑ in the search field)">↑</button><button type="button" id="hit-next" aria-label="Next result" title="Next result (↓ in the search field)">↓</button></span>
      <button type="button" id="copy-shown" hidden>Copy these turns</button>
      <button type="button" id="reset" hidden>Clear filters</button>
    </div>
    <p id="matches" role="status" aria-atomic="true"></p>
    <p id="say" class="sr" role="status" aria-atomic="true"></p>
    <div id="transcript"></div>
  </section>

  <section class="tools" aria-labelledby="tools-heading">
    <h2 class="eyebrow" id="tools-heading">Review tools</h2>
    <div class="tools-card">
    <details><summary>Define or correct speakers</summary><div class="detail-body">
      <p>Rename a speaker group here, or use “Correct turn” beside an individual turn. This does not enroll anyone for future calls.</p>
      <div id="names"></div><p id="edits"></p><button type="button" id="labels">Export corrections</button>
      <p>To update the saved transcript and regenerate its review, run this in the project folder:</p>
      <div class="cmd-row"><code id="apply"></code><button type="button" id="copy-apply">Copy command</button></div>
    </div></details>
    <details><summary>Local knowledge base</summary><div class="detail-body">
      <p id="brain-status"></p>
      <p>Optional: from the project folder, run this command to store the review, transcript, and available audio in Crisp’s private local gbrain. This is separate from your default brain.</p>
      <div class="cmd-row"><code id="ingest-command"></code><button type="button" id="copy-ingest">Copy command</button></div>
    </div></details>
    <details id="raw-audio-panel"><summary>Source audio tracks</summary><div class="detail-body">
      <div id="players"></div>
    </div></details>
    </div>
  </section>
</main>

<aside id="dock" aria-label="Audio player and speaker timeline">
  <div class="wrap dock-inner">
    <div class="dock-transport" id="dock-transport">
      <div class="dock-tracks" id="dock-tracks" role="group" aria-label="Audio track"></div>
      <div class="dock-controls">
        <button type="button" class="dock-btn" id="pb-back" aria-label="Back 15 seconds">−15s</button>
        <button type="button" class="dock-play" id="pb-toggle" aria-label="Play audio">▶</button>
        <button type="button" class="dock-btn" id="pb-fwd" aria-label="Forward 15 seconds">+15s</button>
        <button type="button" class="dock-btn" id="pb-speed" aria-label="Playback speed">1x</button>
        <button type="button" class="dock-btn" id="pb-skip" aria-pressed="false">Skip pauses</button>
      </div>
      <div class="dock-right">
        <button type="button" class="dock-btn" id="to-now" title="Go to the turn that plays (G)" hidden>Playing turn</button>
        <button type="button" class="dock-btn" id="clear" hidden>Show everyone</button>
        <button type="button" class="dock-btn" id="dock-lanes-toggle" aria-expanded="true" aria-controls="lanes-wrap">Speakers ▾</button>
        <button type="button" class="dock-btn" id="keys-open" aria-label="Keyboard keys" title="Keyboard keys (?)">?</button>
      </div>
    </div>
    <div class="dock-scrub" id="dock-scrub">
      <span id="pb-now">00:00</span>
      <input type="range" id="scrubber" min="0" max="1000" value="0" step="1" aria-label="Seek audio position">
      <span id="pb-dur">00:00</span>
    </div>
    <p class="dock-keys" aria-hidden="true"><kbd>Space</kbd> play <kbd>J</kbd> <kbd>L</kbd> 15 s <kbd>[</kbd> <kbd>]</kbd> turn <kbd>&lt;</kbd> <kbd>&gt;</kbd> speed <kbd>S</kbd> skip pauses</p>
    <div id="lanes-wrap">
      <div id="lanes"></div>
    </div>
  </div>
</aside>
<dialog id="keys" aria-labelledby="keys-title">
  <h2 id="keys-title">Keyboard keys</h2>
  <dl>
    <dt><kbd>Space</kbd> <kbd>K</kbd></dt><dd>Play or pause</dd>
    <dt><kbd>J</kbd> <kbd>L</kbd></dt><dd>15 seconds back or forward</dd>
    <dt><kbd>[</kbd> <kbd>]</kbd></dt><dd>Turn before or after</dd>
    <dt><kbd>0</kbd> to <kbd>9</kbd></dt><dd>Jump to a tenth of the recording</dd>
    <dt><kbd>&lt;</kbd> <kbd>&gt;</kbd></dt><dd>Slower or faster</dd>
    <dt><kbd>S</kbd></dt><dd>Skip pauses on or off</dd>
    <dt><kbd>G</kbd></dt><dd>Go to the turn that plays now</dd>
    <dt><kbd>/</kbd></dt><dd>Search. Then <kbd>↑</kbd> <kbd>↓</kbd> go through the hits, <kbd>Enter</kbd> plays, <kbd>Esc</kbd> ends</dd>
    <dt><kbd>?</kbd></dt><dd>This list</dd>
  </dl>
  <form method="dialog"><button>Close</button></form>
</dialog>`;

export const styles = `
:root {
  color-scheme:light dark;
  --bg:#f6f7f4; --ink:#17231e; --muted:#56675e; --surface:#ffffff; --surface-2:#eff3f0;
  --line:#d2dad4; --control:#95a49a; --accent:#165e4b; --button:#185442; --button-ink:#ffffff;
  --ok-bg:#e4f3e8; --warn-bg:#fbedd7; --warn:#794b0a; --neutral:#e9eeeb; --focus:#147eab;
  --playing-bg:#eaf5ee; --dock-bg:rgba(255,255,255,.92);
  /* Concentric nested corner tokens: R_outer = R_inner + padding */
  --r-xs:6px; --r-control:8px; --pad-bar:6px; --r-bar:calc(var(--r-control) + var(--pad-bar));
  --pad-card:12px; --r-card:calc(var(--r-control) + var(--pad-card));
  --pad-turn:10px; --r-turn:calc(var(--r-xs) + var(--pad-turn));
  --mono:ui-monospace,SFMono-Regular,Consolas,monospace;
  font:100%/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
  color:var(--ink); background:var(--bg);
}
@media (prefers-color-scheme:dark) {
  :root {
    --bg:#101714; --ink:#edf3ed; --muted:#9fb0a6; --surface:#17201c; --surface-2:#1d2823;
    --line:#2b3831; --control:#576b5f; --accent:#a3ddb9; --button:#b7e5c9; --button-ink:#11291c;
    --ok-bg:#1e3528; --warn-bg:#352c1e; --warn:#f0ca8d; --neutral:#24302a; --focus:#80d2f8;
    --playing-bg:#1b2c23; --dock-bg:rgba(23,32,28,.92);
  }
}
* { box-sizing:border-box; }
body { margin:0; overflow-wrap:anywhere; }
.sr { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
.skip { position:absolute; left:-9999px; top:.5rem; z-index:40; padding:.45rem .8rem; border-radius:var(--r-control); background:var(--button); color:var(--button-ink); font-weight:600; text-decoration:none; }
.skip:focus-visible { left:.75rem; outline:3px solid var(--focus); outline-offset:2px; }
.wrap { width:min(calc(100% - 2rem),54rem); margin-inline:auto; }
.mast { border-bottom:1px solid var(--line); }
.mast-inner,.brand,.actions,.session-top,.turn-head { display:flex; align-items:center; }
.mast-inner { min-height:3rem; justify-content:space-between; gap:.75rem; flex-wrap:wrap; }
.brand { gap:.32rem; font-size:1.05rem; font-weight:720; letter-spacing:-.045em; }
.brand span { color:var(--muted); font-weight:450; }
.brand svg { width:1.45rem; color:var(--accent); flex-shrink:0; }
.eyebrow { font:600 .69rem/1.5 var(--mono); letter-spacing:.08em; text-transform:uppercase; color:var(--muted); }

main { padding-block:1.35rem 14rem; }
body.dock-compact main { padding-bottom:7.5rem; }
h1,h2,h3,p { margin:0; }
.session-top { justify-content:space-between; align-items:flex-start; gap:1rem; flex-wrap:wrap; }
.session-title { flex:1 1 20rem; min-width:0; }
h1 { font-size:clamp(1.45rem,1.2rem + 1.25vw,1.95rem); letter-spacing:-.04em; line-height:1.18; text-wrap:balance; }
#session-meta { margin-top:.32rem; font-size:.85rem; color:var(--muted); font-variant-numeric:tabular-nums; }
#notice { margin-top:.75rem; padding:.55rem .85rem; border-radius:var(--r-bar); background:var(--warn-bg); color:var(--warn); font-size:.85rem; font-weight:550; }
.actions { gap:.4rem; flex-wrap:wrap; }
button,input,select,textarea { font:inherit; color:var(--ink); background:var(--surface); border:1px solid var(--line); border-radius:var(--r-control); max-width:100%; transition:background-color .14s ease,border-color .14s ease,filter .14s ease; }
select option { background-color:var(--surface); color:var(--ink); }
button { min-height:2.25rem; padding:.38rem .78rem; font-size:.84rem; font-weight:600; cursor:pointer; touch-action:manipulation; }
button:hover,summary:hover { background:var(--neutral); }
button:disabled { opacity:.5; cursor:not-allowed; }
#copy-md { background:var(--button); color:var(--button-ink); border-color:var(--button); }
#copy-md:hover { filter:brightness(.92); }
:focus-visible { outline:3px solid var(--focus); outline-offset:2px; }
#copy-status:not(:empty) { margin-top:.5rem; font-size:.84rem; color:var(--accent); }
#copy-manual { width:100%; margin-top:.5rem; padding:.6rem; font:.88rem/1.5 var(--mono); }

/* Segmented concentric pill switcher */
.mode-bar { display:inline-flex; align-items:center; gap:4px; margin-top:1.1rem; padding:4px; background:var(--surface-2); border:1px solid var(--line); border-radius:999px; }
.mode-bar [role=tab] { background:transparent; border-color:transparent; color:var(--muted); min-height:2.05rem; padding:.28rem .85rem; border-radius:999px; display:inline-flex; align-items:center; gap:.45rem; }
.mode-bar [role=tab]:hover { color:var(--ink); background:transparent; }
.mode-bar [role=tab][aria-selected=true] { background:var(--surface); border-color:var(--line); color:var(--ink); box-shadow:0 1px 3px rgba(0,0,0,.08); }
.tab-count { font:600 .71rem/1.2 var(--mono); padding:.1rem .42rem; border-radius:999px; background:var(--neutral); color:var(--muted); font-variant-numeric:tabular-nums; }
.mode-bar [role=tab][aria-selected=true] .tab-count { background:var(--ok-bg); color:var(--accent); }
.text-mode { display:inline-flex; align-items:center; gap:2px; padding:3px; background:var(--surface-2); border:1px solid var(--line); border-radius:var(--r-control); }
.text-mode button { min-height:1.85rem; padding:.2rem .65rem; font-size:.79rem; background:transparent; border-color:transparent; color:var(--muted); border-radius:var(--r-xs); }
.text-mode button:hover { color:var(--ink); background:transparent; }
.text-mode button[aria-pressed=true] { background:var(--surface); border-color:var(--line); color:var(--ink); box-shadow:0 1px 2px rgba(0,0,0,.07); }

/* Concentric cards: 20px outer = 8px inner chips/code + 12px padding */
#panel-notes { margin-top:1.05rem; }
#notes { display:grid; gap:.85rem; margin-bottom:1.15rem; }
#notes section { background:var(--surface); border:1px solid var(--line); border-radius:var(--r-card); padding:var(--pad-card) 16px; }
#notes h2 { font-size:.95rem; letter-spacing:-.015em; }
#notes small { display:block; margin-top:.15rem; color:var(--muted); font-size:.8rem; }
#notes ul { margin:.6rem 0 0; padding:0; list-style:none; display:grid; gap:.5rem; }
#notes li { display:flex; align-items:baseline; gap:.55rem; font-size:.92rem; line-height:1.5; }
.jump { flex-shrink:0; color:var(--accent); background:var(--surface-2); border-color:var(--line); font:600 .76rem/1.3 var(--mono); font-variant-numeric:tabular-nums; min-height:1.75rem; padding:.18rem .5rem; border-radius:var(--r-control); }

#report-body { background:var(--surface); border:1px solid var(--line); border-radius:var(--r-card); padding:16px 18px; font-size:.94rem; line-height:1.62; }
#report-body:empty { display:none; }
#report-body h1 { font-size:1.1rem; line-height:1.3; letter-spacing:-.02em; margin:0 0 .5rem; }
#report-body h2 { font-size:.96rem; line-height:1.35; letter-spacing:-.015em; margin:1.15rem 0 .35rem; color:var(--ink); }
#report-body h3,#report-body h4 { font-size:.92rem; margin:.9rem 0 .25rem; }
#report-body p { margin:.45rem 0; max-width:68ch; white-space:pre-wrap; }
#report-body ul,#report-body ol { margin:.35rem 0 .75rem; padding-inline-start:1.35rem; max-width:68ch; }
#report-body li + li { margin-top:.38rem; }
#report-body blockquote { margin:.6rem 0; padding:.2rem 0 .2rem .85rem; border-left:3px solid var(--accent); color:var(--muted); max-width:68ch; }
#report-body code { background:var(--neutral); padding:.08em .34em; border-radius:var(--r-xs); font-size:.86em; }
#report-body pre { white-space:pre-wrap; overflow-wrap:anywhere; background:var(--neutral); padding:.65rem .8rem; border-radius:var(--r-control); }

/* Concentric filter toolbar: 14px outer = 8px inputs + 6px container padding */
.reading { margin-top:1rem; }
.filters { display:flex; flex-wrap:wrap; gap:6px; align-items:center; padding:var(--pad-bar); background:var(--surface); border:1px solid var(--line); border-radius:var(--r-bar); }
.search-field { flex:2 1 15rem; min-width:0; }
.speaker-field { flex:1 1 10rem; min-width:0; }
input[type=search],select { width:100%; min-width:0; min-height:2.2rem; padding:.35rem .65rem; font-size:.92rem; }
.filters input[type=search] { border-color:transparent; background:transparent; }
.filters input[type=search]:focus-visible { outline:2px solid var(--focus); outline-offset:-2px; }
#matches { margin:.55rem 0 .7rem .15rem; font-size:.82rem; color:var(--muted); font-variant-numeric:tabular-nums; }

/* Concentric transcript turns: 16px outer = 6px inner buttons + 10px padding */
#transcript { display:grid; gap:.25rem; }
#transcript article { position:relative; display:grid; grid-template-columns:28px minmax(0,1fr); gap:.2rem .75rem; padding:var(--pad-turn) 12px; border-radius:var(--r-turn); scroll-margin-block:1.5rem; transition:background-color .14s ease; }
#transcript article:hover { background:var(--surface); }
#transcript article:target,#transcript article:focus { outline:2px solid var(--focus); outline-offset:-2px; background:var(--surface); }
#transcript article.playing { background:var(--playing-bg); }
#transcript article.found { outline:2px solid var(--focus); outline-offset:-2px; }
@media (prefers-contrast:more) {
  :root { --muted:var(--ink); --line:var(--control); }
  #transcript article.found { outline:4px solid var(--ink); outline-offset:-4px; }
  mark { background:#ffd100; color:#000; outline:1px solid #000; }
}
.avatar { grid-row:1/3; width:26px; height:26px; border-radius:50%; display:grid; place-items:center; font-size:.74rem; font-weight:750; color:#101714; margin-top:.08rem; flex-shrink:0; }
.turn-head { gap:.35rem .55rem; flex-wrap:wrap; }
.who { font-size:.88rem; font-weight:680; }
.who-badge { font-size:.75rem; font-weight:500; color:var(--muted); }
.stamp { border:0; background:transparent; min-height:1.7rem; padding:.1rem .42rem; border-radius:var(--r-xs); font:550 .79rem/1.4 var(--mono); color:var(--accent); font-variant-numeric:tabular-nums; }
.stamp:hover { background:var(--ok-bg); }
span.stamp { display:inline-flex; align-items:center; padding-inline:0; }
.edit { margin-inline-start:auto; min-height:1.7rem; padding:.12rem .5rem; font-size:.75rem; border-radius:var(--r-xs); background:transparent; border-color:transparent; color:var(--muted); opacity:0; }
.edit + .edit { margin-inline-start:0; }
#transcript article:hover .edit,#transcript article:focus-within .edit { opacity:1; border-color:var(--line); }
#transcript article p { grid-column:2; max-width:66ch; margin-top:.12rem; padding-left:.75rem; border-left:2px solid var(--rail,var(--line)); line-height:1.6; font-size:.95rem; white-space:pre-wrap; }
mark { background:#ffdf8a; color:#2c2004; border-radius:3px; padding-inline:2px; }

/* Concentric Review tools card & command copy bar */
.tools { margin-top:2rem; }
.tools > h2 { margin:0 0 .55rem .15rem; }
.tools-card { background:var(--surface); border:1px solid var(--line); border-radius:var(--r-card); overflow:hidden; }
.tools-card details + details { border-top:1px solid var(--line); }
summary { list-style:none; padding:.85rem 1.05rem; font-size:.88rem; font-weight:640; cursor:pointer; touch-action:manipulation; display:flex; align-items:center; justify-content:space-between; }
summary::-webkit-details-marker { display:none; }
summary:after { content:''; width:7px; height:7px; border:solid var(--muted); border-width:0 1.5px 1.5px 0; transform:rotate(45deg); transition:transform .16s ease; }
details[open] summary:after { transform:rotate(225deg); }
.detail-body { padding:.15rem 1.05rem 1.05rem; }
.detail-body > p,#edits,.empty-hint { font-size:.86rem; color:var(--muted); }
.detail-body > p:not(:first-child):not(:empty),#names:not(:empty) { margin-top:.65rem; }
#labels { margin-top:.6rem; }
#players audio { display:block; width:min(100%,34rem); margin-top:.3rem; }
#players label { display:block; font-size:.84rem; font-weight:620; }
#players label + label,#names label + label { margin-top:.65rem; }
#names label { display:grid; gap:.25rem; font-size:.84rem; font-weight:620; }
#names input { max-width:24rem; min-height:2.25rem; padding:.38rem .6rem; font-size:.92rem; }
code { font:.83rem/1.5 var(--mono); }
.cmd-row { display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-top:.5rem; padding:4px; background:var(--surface-2); border:1px solid var(--line); border-radius:calc(var(--r-control) + 4px); }
.cmd-row code { flex:1 1 18rem; min-width:0; display:block; padding:.42rem .65rem; background:transparent; border-radius:var(--r-control); overflow-wrap:anywhere; white-space:pre-wrap; }

#dock { position:fixed; left:0; right:0; bottom:0; z-index:25; background:var(--dock-bg); backdrop-filter:blur(12px); border-top:1px solid var(--line); box-shadow:0 -8px 28px rgba(0,0,0,.12); padding:.55rem 0 max(.6rem,env(safe-area-inset-bottom)); }
.dock-inner { display:grid; gap:.45rem; }
.dock-transport { display:grid; grid-template-columns:1fr auto 1fr; align-items:center; gap:.5rem; }
.dock-tracks:not(:empty) { display:inline-flex; align-items:center; gap:2px; padding:3px; background:var(--surface-2); border:1px solid var(--line); border-radius:999px; width:fit-content; }
.dock-controls,.dock-right { display:flex; align-items:center; gap:.35rem; flex-wrap:wrap; }
.dock-controls { justify-content:center; }
.dock-right { justify-content:flex-end; }
.dock-btn { min-height:2rem; padding:.22rem .6rem; font-size:.78rem; background:transparent; border-color:var(--line); color:var(--ink); font-variant-numeric:tabular-nums; }
.dock-track { min-height:1.75rem; padding:.14rem .6rem; font-size:.75rem; background:transparent; border-color:transparent; color:var(--muted); border-radius:999px; }
.dock-track[aria-pressed=true] { background:var(--surface); color:var(--accent); border-color:var(--line); box-shadow:0 1px 2px rgba(0,0,0,.06); }
.dock-play { width:2.35rem; height:2.35rem; min-height:2.35rem; padding:0; border-radius:50%; background:var(--button); color:var(--button-ink); border-color:var(--button); font-size:.9rem; display:grid; place-items:center; }
.dock-play:hover { filter:brightness(.92); }
.dock-btn[aria-pressed="true"] { border-color:currentColor; font-weight:650; }
.hit-steps { display:inline-flex; gap:.35rem; }
.hit-steps[hidden] { display:none; }
.dock-scrub { display:grid; grid-template-columns:auto 1fr auto; align-items:center; gap:.6rem; font:550 .76rem/1 var(--mono); color:var(--muted); font-variant-numeric:tabular-nums; }
dialog { max-width:26rem; border:1px solid var(--line); border-radius:var(--r-card); background:var(--surface); color:var(--ink); padding:1.2rem 1.4rem; }
dialog::backdrop { background:rgba(0,0,0,.35); }
dialog h2 { margin:0 0 .8rem; font-size:1rem; }
dialog dl { display:grid; grid-template-columns:auto 1fr; gap:.5rem 1rem; margin:0 0 1rem; font-size:.86rem; }
dialog dt { white-space:nowrap; } dialog dd { margin:0; color:var(--muted); }
dialog kbd { font:600 .8rem/1 var(--mono); color:var(--ink); }
.dock-keys { display:none; margin:0; text-align:center; font-size:.7rem; line-height:1; color:var(--muted); }
.dock-keys kbd { font:600 .7rem/1 var(--mono); margin-left:.6rem; }
.dock-keys kbd + kbd { margin-left:0; }
@media (hover:hover) and (min-width:40.01rem) { body:not(.dock-compact) .dock-keys { display:block; } }
#scrubber { width:100%; margin:0; accent-color:var(--accent); cursor:pointer; height:1.1rem; border:0; background:transparent; padding:0; }

#lanes { display:grid; gap:.28rem; max-height:8.4rem; overflow-y:auto; padding-right:2px; }
.lane { display:grid; grid-template-columns:minmax(0,9.5rem) minmax(0,1fr) 2.6rem; align-items:center; gap:.5rem; }
.lane-btn { display:flex; align-items:center; gap:.4rem; min-height:1.65rem; padding:.12rem .45rem; font-size:.77rem; font-weight:600; text-align:start; border-color:transparent; background:transparent; border-radius:var(--r-xs); overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.lane-btn:hover { background:var(--neutral); }
.lane-btn.active { background:var(--ok-bg); border-color:var(--accent); color:var(--accent); }
.lane-dot { width:8px; height:8px; border-radius:50%; flex-shrink:0; }
.lane-name { overflow:hidden; text-overflow:ellipsis; }
.bar { position:relative; height:.62rem; background:var(--neutral); border-radius:999px; overflow:hidden; }
.mark { position:absolute; top:0; bottom:0; min-width:3px; min-height:0; padding:0; border:0; border-radius:999px; opacity:.92; }
.mark.dim { opacity:.18; }
.mark:hover { opacity:1; filter:brightness(1.08); }
.mark:focus-visible { z-index:2; outline:2px solid var(--focus); outline-offset:1px; }
.playhead { position:absolute; top:0; bottom:0; width:2px; background:var(--ink); pointer-events:none; z-index:1; left:0; opacity:0; }
.playhead.on { opacity:.85; }
.lane-pct { font:600 .72rem/1 var(--mono); color:var(--muted); text-align:right; font-variant-numeric:tabular-nums; }

[hidden] { display:none !important; }
@media print { #dock,dialog,.mast,.edit,button,input,select { display:none !important; } body { background:#fff; color:#000; padding:0; } }
@media (hover:none) {
  .edit { opacity:1; border-color:var(--line); }
}
@media(max-width:40rem) {
  .wrap { width:calc(100% - 1.5rem); }
  .dock-transport { grid-template-columns:1fr; gap:.35rem; }
  .dock-tracks,.dock-right { justify-content:center; margin-inline:auto; }
  .lane { grid-template-columns:minmax(0,6.8rem) minmax(0,1fr) 2.4rem; gap:.35rem; }
  .stamp,.edit,.jump { min-height:2.25rem; }
  .edit { opacity:1; border-color:var(--line); }
  main { padding-bottom:16rem; }
}
@media(prefers-reduced-motion:reduce) { * { scroll-behavior:auto !important; transition:none !important; } }
`;
