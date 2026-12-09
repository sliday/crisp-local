import {
  openDB,
  sessions,
  putSession,
  removeSession,
  append,
  firstChunk,
  ack,
} from "../../extension/store.js";
import {noiseNodes} from "../../extension/dsp/nodes.js";
import {registerWidgetControl} from "./controller-widget.js";
import { deliver } from "../../extension/delivery.js";
const $ = (id) => document.getElementById(id),
  base = "http://127.0.0.1:47832",
  target = Number(new URL(location.href).searchParams.get("tab"));
let token = "",
  live = null,
  phase = "idle",
  busy = false,
  flushing = false,
  notice = "",
  micPending = false,
  healthy = true;
const status = (t) => {
  $("status").textContent = t;
};
function buttons() {
  const idle = phase === "idle";
  $("preflight").hidden = !idle;
  $("levels").hidden = phase !== "recording";
  $("start").disabled =
    !healthy || !idle || target < 0 || !token || !$("consent").checked;
  $("stop").disabled = phase !== "recording";
  $("mic").disabled = phase !== "recording" || micPending;
  $("devices").disabled = !idle;
  $("includeMic").disabled =
    $("title").disabled =
    $("consent").disabled =
      !idle;
  $("device").disabled = !!live?.mic || !["idle", "recording"].includes(phase);
}
async function msg(m) {
  const r = await chrome.runtime.sendMessage(m);
  if (!r || r.error) throw Error(r?.error || "Recorder broker unavailable");
  return r;
}
function showMic() {
  const mic = !!live?.mic;
  $("mic").classList.toggle("live", mic);
  $("mic").textContent = mic
    ? "Turn my recorder mic OFF"
    : "Turn my recorder mic ON";
  void msg({ type: "badge", live: phase === "recording", mic }).catch(() => {});
  buttons();
}
async function api(url, method, body, json = false) {
  let r;
  try { r = await fetch(base + url, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": json ? "application/json" : "audio/webm",
    },
    body: json ? JSON.stringify(body) : body,
    signal: AbortSignal.timeout(15000),
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
  });
  } catch (e) { disconnected(); throw e; }
  if (r.status === 401) disconnected();
  if (!r.ok) throw Error("Local service: HTTP " + r.status);
  return r;
}
async function drain() {
  if (flushing) return;
  flushing = true;
  try {
    if (!token && !await connectLocal()) return;
    const saved = await sessions(),
      errors = [];
    for (const s of saved) {
      try {
        if (await deliver(s, { firstChunk, api, ack, removeSession }))
          notice = `Delivered: ${s.title} (${s.counts.me} / ${s.counts.remote} chunks).`;
      } catch (e) {
        errors.push(s.title + ": " + e.message);
      }
    }
    $("transport").textContent = errors.length
      ? "Delivery pending (audio stays here): " + errors.join("; ")
      : notice || "Local delivery ready.";
  } catch (e) {
    $("transport").textContent =
      "Delivery pending: " + e.message + ". Persisted chunks stay on this Mac.";
  } finally {
    flushing = false;
    await pending();
  }
}
async function pending() {
  const rows = await sessions();
  const rest = rows.filter((s) => s.id !== live?.session?.id);
  $("retry").hidden = rest.length === 0 || phase !== "idle";
  if (rest.some((s) => s.state === "writing" || s.state === "broken"))
    $("transport").textContent = rest.some((s) => !s.counts.remote)
      ? "A session has no committed remote prefix; its files are retained. Other recoverable sessions can still be delivered."
      : "Interrupted capture. Recover to finalize only the journaled prefix.";
}
async function recover() {
  if (phase !== "idle" || busy) return;
  busy = true;
  try {
    for (const s of await sessions()) {
      if (s.state !== "ready") {
        if (!s.counts.remote) continue; // No remote prefix; preserve for inspection without blocking later sessions.
        s.state = "ready";
        s.partial = true;
        s.micWindows = [];
        await putSession(s);
      }
    }
    await drain();
  } catch (e) {
    $("transport").textContent = e.message;
  } finally {
    busy = false;
  }
}
async function acquireMic() {
  const deviceId = $("device").value;
  return navigator.mediaDevices.getUserMedia({
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: true,
      noiseSuppression: false,
      autoGainControl: true,
    },
    video: false,
  });
}
function connectMic(l, stream) {
  l.mic = stream;
  l.micSource = l.ctx.createMediaStreamSource(stream);
  l.micSource.connect(l.filters.me);
  if (typeof l.t0 === "number")
    l.micBegan = Math.max(0, l.ctx.currentTime - l.t0);
  stream.getAudioTracks()[0].onended = () => {
    micOff();
    status("Microphone disconnected. Others are still recording.");
  };
}
function micOff() {
  if (!live) return;
  live.micSource?.disconnect();
  if (typeof live.micBegan === "number") {
    const end = live.ctx.currentTime - live.t0;
    if (end > live.micBegan) live.session.micWindows.push([live.micBegan, end]);
    delete live.micBegan;
  }
  live.mic?.getTracks().forEach((t) => t.stop());
  live.mic = null;
  live.micSource = null;
  showMic();
}
async function micOn() {
  const l = live;
  if (!l || phase !== "recording") return;
  micPending = true;
  buttons();
  try {
    const stream = await acquireMic();
    if (phase !== "recording" || live !== l) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    connectMic(l, stream);
    showMic();
    status(
      "Recording others AND your independent microphone. Meet mute does not mute this recorder.",
    );
  } finally {
    micPending = false;
    buttons();
  }
}
async function choose() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  try {
    const list = (await navigator.mediaDevices.enumerateDevices()).filter(
      (d) => d.kind === "audioinput" && d.deviceId,
    );
    $("device").replaceChildren(
      new Option("System default microphone", ""),
      ...list.map(
        (d, i) => new Option(d.label || "Microphone " + (i + 1), d.deviceId),
      ),
    );
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }
}
function closeMedia(l) {
  for(const n of Object.values(l.filters||{})){n.port.postMessage("close");n.disconnect();}
  l.remote?.getTracks().forEach((t) => t.stop());
  l.mic?.getTracks().forEach((t) => t.stop());
  l.silent?.stop();
  for (const t of ["meOut", "otherOut"])
    l[t]?.stream.getTracks().forEach((x) => x.stop());
  if (l.ctx && l.ctx.state !== "closed") void l.ctx.close().catch(() => {});
}
function makeRecorder(l, track, stream) {
  const rec = new MediaRecorder(stream, {
    mimeType: "audio/webm;codecs=opus",
    audioBitsPerSecond: 64000,
  });
  rec.ondataavailable = ({ data }) => {
    if (!data.size) return;
    l.writes = l.writes.then(async () => {
      if (l.journalError) return;
      try {
        await append(l.session, track, data);
        void drain();
      } catch (e) {
        l.journalError = e;
        void stop("Disk write failed; audio is incomplete");
      }
    });
  };
  rec.onerror = () => {
    l.encoderError = true;
    void stop("Encoder interrupted");
  };
  return rec;
}
function paintLevels(l) {
  const samples = new Float32Array(1024);
  let last = -Infinity;
  function tick() {
    if (l !== live || phase !== "recording") return;
    const now = l.ctx.currentTime;
    if (now - last > 0.1) {
      last = now;
      for (const [meter, id] of [
        [l.meMeter, "meLevel"],
        [l.remoteMeter, "remoteLevel"],
      ]) {
        meter.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(
          samples.reduce((sum, n) => sum + n * n, 0) / samples.length,
        );
        $(id).value = Math.max(
          0,
          Math.min(
            100,
            ((20 * Math.log10(Math.max(rms, 1e-5)) + 60) * 100) / 60,
          ),
        );
      }
      const t = Math.max(0, Math.floor(now - l.t0));
      $("elapsed").textContent =
        Math.floor(t / 60) + ":" + String(t % 60).padStart(2, "0");
    }
    window.requestAnimationFrame?.(tick);
  }
  tick();
}
async function start() {
  if (phase !== "idle" || !$("consent").checked || !token || target < 0) return;
  phase = "starting";
  notice = "";
  buttons();
  status("Opening the Meet audio stream…");
  const l = (live = { writes: Promise.resolve(), recs: [], mic: null });
  try {
    // Resume from the Start click before any permission prompt consumes its user activation.
    l.ctx = new AudioContext({sampleRate:48000,latencyHint:"interactive"});
    let deadline;
    try {
      await Promise.race([
        l.ctx.resume(),
        new Promise((_, no) => {
          deadline = setTimeout(
            () => no(Error("Browser audio is suspended. Click Start again.")),
            8000,
          );
        }),
      ]);
    } finally {
      clearTimeout(deadline);
    }
    // The helper may have exited or rotated its local key since this window opened.
    if (!await connectLocal()) throw Error('Could not reconnect to this Mac. The recorder will retry automatically.');
    l.filters=await noiseNodes(l.ctx,()=>{l.encoderError=true;void stop("Noise suppression failed");},$("noiseBackend").value||"werman");
    if ($("includeMic").checked) l.mic = await acquireMic();
    const { id } = await msg({ type: "stream" });
    l.remote = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: id },
      },
      video: false,
    });
    const source = l.ctx.createMediaStreamSource(l.remote);
    source.connect(l.filters.remote);
    l.filters.remote.connect(l.ctx.destination); // Only cleaned remote audio plays, never the mic.
    l.meOut = l.ctx.createMediaStreamDestination();
    l.otherOut = l.ctx.createMediaStreamDestination();
    l.meMeter = l.ctx.createAnalyser();
    l.remoteMeter = l.ctx.createAnalyser();
    for (const n of [l.meMeter, l.remoteMeter]) n.fftSize = 1024;
    l.meMeter.connect(l.meOut);
    l.filters.me.connect(l.meMeter);
    l.filters.remote.connect(l.remoteMeter);
    l.remoteMeter.connect(l.otherOut);
    l.silent = l.ctx.createConstantSource();
    l.silent.offset.value = 0;
    l.silent.connect(l.meOut);
    l.silent.connect(l.otherOut);
    l.silent.start();
    if (l.mic) connectMic(l, l.mic);
    l.recs = [
      makeRecorder(l, "me", l.meOut.stream),
      makeRecorder(l, "remote", l.otherOut.stream),
    ];
    const title =
      $("title").value.trim() || "Meet " + new Date().toLocaleString();
    const { id: sid } = await (
      await api("/sessions", "POST", { title }, true)
    ).json();
    if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(sid))
      throw Error("Unexpected session ID");
    l.session = {
      id: sid,
      title,
      state: "writing",
      counts: { me: 0, remote: 0 },
      micWindows: [],
    };
    await putSession(l.session);
    if (l.encoderError || l.ended || l.remote.getAudioTracks()[0].readyState === "ended")
      throw Error("Meet tab closed during startup");
    l.t0 = l.ctx.currentTime;
    if (l.mic) l.micBegan = 0;
    l.recs.forEach((r) => r.start(2000));
    l.remote.getAudioTracks()[0].onended = () =>
      void stop("Meet capture ended");
    phase = "recording";
    paintLevels(l);
    status(
      l.mic
        ? "Recording others AND your independent microphone. Meet mute does not mute this recorder."
        : "Recording others. Your recorder mic is OFF.",
    );
    showMic();
  } catch (e) {
    l.recs.filter((r) => r.state !== "inactive").forEach((r) => r.stop());
    closeMedia(l);
    if (
      l.session &&
      l.recs.every((r) => r.state === "inactive") &&
      typeof l.t0 !== "number"
    )
      await removeSession(l.session.id).catch(() => {});
    live = null;
    phase = "idle";
    status("Not recording: " + e.message);
    buttons();
  }
}
async function stop(why = "Stopped") {
  if (phase === "starting") {
    if (live) live.ended = true;
    return;
  }
  if (phase !== "recording") return;
  phase = "stopping";
  const l = live;
  micOff();
  buttons();
  status("Stopping and saving final audio…");
  try {
    await Promise.all(
      l.recs.map((r) =>
        r.state === "inactive"
          ? Promise.resolve()
          : new Promise((resolve) => {
              r.addEventListener("stop", resolve, { once: true });
              r.stop();
            }),
      ),
    );
    await l.writes;
    // Counts are authoritative only when the atomic journal transaction succeeded.
    if (!l.journalError) {
      l.session.state = l.encoderError ? "broken" : "ready";
      if (l.encoderError) l.session.micWindows = [];
      await putSession(l.session);
    }
    status(
      l.journalError || l.encoderError
        ? "Capture interrupted. Recover the durable prefix."
        : why + ". Audio saved to the local delivery queue.",
    );
  } catch (e) {
    status("Capture interrupted: " + e.message);
  } finally {
    closeMedia(l);
    live = null;
    phase = "idle";
    $("includeMic").checked = false;
    $("consent").checked = true;
    showMic();
    await drain();
  }
}
registerWidgetControl(target,()=>({phase,mic:!!live?.mic,elapsed:phase==='recording'?Math.floor(live.ctx.currentTime-live.t0):0}),()=>{micOff();status('Recorder mic turned OFF from the in-call control.');},()=>stop('Stopped from Meet'));
function changed(id) {
  if (id === target && live) void stop("Meet tab closed or navigated");
}
chrome.tabs.onRemoved.addListener(changed);
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.status === "loading" || change.url) changed(id);
});
window.addEventListener("beforeunload", (event) => {
  if (phase !== "idle") {
    event.preventDefault();
    event.returnValue = "Stop the recorder first.";
  }
});
$("consent").onchange = buttons;
$("start").onclick = start;
$("stop").onclick = () => stop();
$("retry").onclick = recover;
$("mic").onclick = () =>
  live?.mic
    ? (micOff(), status("Recording others. Your recorder mic is OFF."))
    : micOn().catch((e) => status("Recorder mic unavailable: " + e.message));
$("devices").onclick = () =>
  choose().catch((e) => status("Microphone selection failed: " + e.message));
function disconnected() {
  token = ''; buttons();
  if (phase === 'idle') status('Reconnecting to this Mac…');
}
async function connectLocal() {
  try {
    const r = await chrome.runtime.sendNativeMessage('app.crisp_local.bridge', {op:'connect'});
    if (!r || typeof r.token !== 'string' || !r.token) throw Error(r?.error || 'No response');
    token = r.token;
    if (phase === 'idle') status(target < 0 ? 'Connected. To record, open Crisp Local from the Meet tab.' : 'Ready. Start only after everyone agrees.');
    return true;
  } catch (e) {
    token = '';
    if (phase === 'idle') status('Local helper unavailable. Retrying automatically. ' + e.message);
    return false;
  } finally { buttons(); }
}
void navigator.locks.request(
  "crisp-controller",
  { ifAvailable: true },
  async (lock) => {
    if (!lock) {
      status("Another recorder window is open. Use that window.");
      document
        .querySelectorAll("button,input,select")
        .forEach((e) => (e.disabled = true));
      return;
    }
    try {
      await openDB();
      await chrome.storage.local.remove('token'); // discard obsolete manual pairing
      await connectLocal();
      showMic();
      await pending();
    } catch (e) {
      healthy = false;
      status("Local storage unavailable: " + e.message);
      buttons();
      return;
    }
    setInterval(() => void drain(), 5000);
    await new Promise(() => {});
  },
);
