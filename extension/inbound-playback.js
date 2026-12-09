// Classic MV3 worker: importScripts('inbound-playback.js'). No ambient Chrome
// calls or listeners. Instantiate once per worker, pass fresh *engine* status,
// never content-script claims. This is for independent Meet receiver tracks,
// not chrome.tabCapture (which suppresses playback itself), desktop/system
// loopback, or a clone of a local mic. The offscreen monitor must default OFF.
// A trusted producer must establish takeoverEligible for a default physical
// speaker path with normal gain. An offscreen AudioContext cannot inherit a
// custom Meet sink, per-element gain, or tab gain. Unknown => stay native.
// tabs.update mutes this tab only; it does not affect a separate offscreen
// document. Only the already-filtered remote branch may reach its destination.
//
// storage.session survives worker suspension but NOT extension reload/update.
// Before muting, write a minimal rollback lease to trusted storage.local, then
// journal progress in storage.session. On every wake reconcile with the actual
// engine; a local-only lease is rollback authority, NEVER authority to resume.
// Use release(recordingStatus) on Stop; navigated(id)/removed(id) for tab
// events, muted(id,change.mutedInfo) on onUpdated. These veto pending takes.
// User/foreign changes relinquish the route for this recording, including after
// worker restart. Never emulate previous MutedInfo.reason (Chrome authors it).
// Chrome has no compare-and-set for tabs.update: mute owner is rechecked just
// before restoration. An independent click racing the IPC itself is not atomic.
(() => {
  'use strict';
  const key = 'crisp:inbound-playback:v1';
  const valid = t => t && Number.isSafeInteger(t.tabId) && t.tabId >= 0 && /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(t.room);
  const bound = (a,b) => valid(a) && valid(b) && a.tabId === b.tabId && a.room === b.room;
  const recording = (a,b) => bound(a,b) && (a.playbackId ?? null) === (b.playbackId ?? null);
  const hasId = t => (typeof t?.playbackId === 'string' && t.playbackId.length > 0) || Number.isSafeInteger(t?.playbackId);
  const eligible = r => valid(r) && hasId(r) && r.phase === 'recording' && r.mode === 'meet-inbound' && Number.isSafeInteger(r.remoteSources) && r.remoteSources > 0 && r.takeoverEligible === true;
  const room = url => /^https:\/\/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?(?:[?#].*)?$/.exec(url || '')?.[1];
  const target = l => ({tabId:l.tabId, room:l.room, ...(l.playbackId != null ? {playbackId:l.playbackId} : {})});
  const matches = (l,t) => bound(l,t) && (t.playbackId == null || recording(l,t));

  globalThis.createInboundPlayback = function createInboundPlayback({chrome,monitor}) {
    const {session,local} = chrome.storage, self = chrome.runtime.id;
    if (!self || !session || !local || typeof monitor !== 'function') throw Error('Playback dependencies missing');
    const owned = info => info?.muted === true && info.reason === 'extension' && info.extensionId === self;
    const correct = (t,tab) => tab?.id === t.tabId && room(tab.url) === t.room && (!tab.pendingUrl || room(tab.pendingUrl) === t.room);
    // One recorder globally, and therefore one transaction queue and one lease.
    let tail = Promise.resolve();
    const queue = fn => { const p = tail.then(fn); tail = p.catch(() => {}); return p; };
    const pending = new Set();
    const cancel = test => { for (const job of pending) if (test(job.t)) job.cancelled = true; };
    const write = (store,l) => store.set({[key]:l});
    const forget = async () => { await local.remove(key); await session.remove(key); };
    function validLease(l) {
      return valid(l) && l.owner === self && (l.step === 'yielded' || (l.before?.muted === false && ['prepared','enabling','active','releasing','reload'].includes(l.step)));
    }
    async function read() {
      const s = (await session.get(key))[key];
      if (validLease(s)) return s;
      const b = (await local.get(key))[key];
      return validLease(b) && b.before?.muted === false && b.step !== 'yielded' ? {...b,step:'reload'} : null;
    }
    async function tabById(id) {
      try { return await chrome.tabs.get(id); } catch (e) {
        if (/no tab with id|invalid tab id|tab not found/i.test(e?.message || '')) return null;
        throw e;
      }
    }
    async function off(l) {
      const r = await monitor({...target(l),enabled:false});
      if (!r || !['idle','starting','recording','stopping'].includes(r.phase) ||
          (r.phase === 'recording' && recording(r,l) && r.monitoring !== false)) throw Error('Monitor disconnect not confirmed');
    }
    async function unwind(l,{yieldRoute=false, gone=false, disconnected=false}={}) {
      if (l.step !== 'yielded') {
        // If the worker disappears during disconnect, a fresh worker must retry
        // that intent, even if an old engine is still reporting monitoring=true.
        // The preexisting local write-ahead lease still covers storage failure.
        await write(session,{...l,step:'releasing'}).catch(() => {});
        if (!disconnected && l.step !== 'prepared') await off(l);
        const tab = gone ? null : await tabById(l.tabId);
        // Navigation does not invalidate rollback on the very same tab. This
        // must never become a blind unmute, even when engine/URL has changed.
        if (owned(tab?.mutedInfo)) {
          await chrome.tabs.update(l.tabId,{muted:false});
          if (owned((await tabById(l.tabId))?.mutedInfo)) throw Error('Tab restoration not confirmed');
        }
      }
      if (!yieldRoute) return forget();
      await write(session,{...l,step:'yielded'}); await local.remove(key);
    }
    async function takeInner(t,r,job) {
      if (!eligible(r) || !matches(r,t) || job.cancelled) return false;
      const old = await read();
      if (old) {
        if (old.step !== 'active' || !recording(old,r)) return false;
        const tab = await tabById(t.tabId);
        if (correct(t,tab) && owned(tab.mutedInfo) && !job.cancelled) return true;
        await unwind(old,{yieldRoute:true}); return false;
      }
      let tab = await tabById(t.tabId);
      if (job.cancelled || !correct(t,tab) || tab.mutedInfo?.muted !== false) return false;
      // In particular, do not act on a delayed 'recording' notification from a
      // previous capture in the same room. Off is idempotent and acknowledges
      // the live engine, without sending any captured audio to speakers.
      const fresh = await monitor({...target(r),enabled:false});
      if (!eligible(fresh) || !recording(r,fresh) || fresh.monitoring !== false || job.cancelled) return false;
      const l = {...target(r),owner:self,before:{...tab.mutedInfo},step:'prepared'};
      await write(local,l); await write(session,l);
      try {
        tab = await tabById(t.tabId);
        if (job.cancelled || !correct(t,tab) || tab.mutedInfo?.muted !== false ||
            tab.mutedInfo.reason !== l.before.reason || tab.mutedInfo.extensionId !== l.before.extensionId) {
          await forget(); return false;
        }
        await chrome.tabs.update(t.tabId,{muted:true});
        tab = await tabById(t.tabId);
        if (job.cancelled || !correct(t,tab) || !owned(tab.mutedInfo)) {
          await unwind(l,{yieldRoute:true}); return false;
        }
        l.step = 'enabling'; await write(session,l);
        // Storage I/O may yield long enough for a user to unmute or navigate.
        // Sample ownership on both sides of the engine IPC (not just the earlier
        // tabs.update result); an offscreen monitor is independent of tab gain.
        tab = await tabById(t.tabId);
        if (job.cancelled || !correct(t,tab) || !owned(tab.mutedInfo)) {
          await unwind(l,{yieldRoute:true,disconnected:true}); return false;
        }
        const ack = await monitor({...target(l),enabled:true});
        tab = await tabById(t.tabId);
        if (!eligible(ack) || !recording(ack,l) || ack.monitoring !== true || job.cancelled || !correct(t,tab) || !owned(tab.mutedInfo)) {
          await unwind(l,{yieldRoute:true}); return false;
        }
        await write(session,{...l,step:'active'}); return true;
      } catch {
        // Even a rejected enable can have reached the engine. Disconnect first;
        // if that cannot be confirmed retain rollback authority for recovery.
        await unwind(l,{yieldRoute:true}); return false;
      }
    }
    return {
      take(t,r) {
        if (!eligible(r) || !matches(r,t)) return Promise.resolve(false);
        const job = {t:target(r),cancelled:false}; pending.add(job);
        return queue(() => takeInner(t,r,job)).finally(() => pending.delete(job));
      },
      release(t) {
        cancel(x => matches(x,t));
        return queue(async () => {
          const l = await read();
          // Hold a session-only veto until a later recording or idle status.
          // The off ACK itself can produce engine-change before Stop commits.
          if (l && matches(l,t)) await unwind(l,{yieldRoute:true});
          else if (!l && valid(t) && hasId(t)) await write(session,{...target(t),owner:self,step:'yielded'});
        });
      },
      navigated(tabId) {
        // Same-URL reload is a navigation as well: there may be no useful room
        // to infer from change.url, and the engine may already have stopped.
        cancel(x => x.tabId === tabId);
        return queue(async () => { const l = await read(); if (l?.tabId === tabId) await unwind(l,{yieldRoute:true}); });
      },
      removed(tabId) {
        cancel(x => x.tabId === tabId);
        return queue(async () => { const l = await read(); if (l?.tabId === tabId) await unwind(l,{gone:true}); });
      },
      muted(tabId,info) {
        if (!info || owned(info)) return Promise.resolve();
        if (info.reason !== 'extension' || info.extensionId !== self) cancel(x => x.tabId === tabId);
        return queue(async () => {
          const l = await read(); if (l?.tabId !== tabId || l.step === 'yielded') return;
          const tab = await tabById(tabId);
          if (!owned(tab?.mutedInfo)) await unwind(l,{yieldRoute:true});
        });
      },
      reconcile(status) {
        return queue(async () => {
          // Prefer the getter form for events that overlap an in-flight take:
          // a snapshot taken before connect is not proof of a later disconnect.
          const r = typeof status === 'function' ? await status() : status;
          if (!['idle','starting','recording','stopping'].includes(r?.phase)) throw Error('Missing recorder state');
          const l = await read();
          const same = l && recording(r,l) && r.phase === 'recording';
          if (same && eligible(r) && r.monitoring === true && l.step === 'active') {
            const tab = await tabById(l.tabId);
            if (correct(l,tab) && owned(tab.mutedInfo)) return true;
          }
          // A lost/stale ack (or a user unmute while the worker was asleep)
          // never authorizes another enable. Only explicit take can begin one.
          if (r?.monitoring === true && valid(r) && (!same || l.step === 'yielded')) await off(r);
          if (l && !(same && l.step === 'yielded')) {
            // Status must be fresh. For a live matching recording ask the engine
            // to disconnect; when it no longer exists there is nothing to stop.
            await unwind(l,{yieldRoute:!!same && (l.step !== 'active' || eligible(r)),disconnected:!same || r.monitoring === false});
          }
          return false;
        });
      },
    };
  };
})();
