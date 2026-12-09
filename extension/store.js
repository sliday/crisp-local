// A browser crash may lose the current 2s encoder slice, not previously committed slices.
let db;
const req = (r) =>
  new Promise((ok, no) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
export async function openDB() {
  const r = indexedDB.open("crisp-local-outbox", 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore("sessions", { keyPath: "id" });
    r.result.createObjectStore("chunks", { keyPath: ["id", "track", "seq"] });
  };
  db = await req(r);
}
function tx(names, cb) {
  return new Promise((ok, no) => {
    const t = db.transaction(names, "readwrite", { durability: "strict" });
    t.oncomplete = ok;
    t.onerror = t.onabort = () =>
      no(t.error || Error("Local journal write failed"));
    cb(t);
  });
}
export const sessions = () =>
  req(db.transaction("sessions").objectStore("sessions").getAll());
export const putSession = (s) =>
  tx(["sessions"], (t) => t.objectStore("sessions").put(s));
export const removeSession = (id) =>
  tx(["sessions"], (t) => t.objectStore("sessions").delete(id));
export function append(s, track, blob) {
  const seq = s.counts[track]++;
  return tx(["sessions", "chunks"], (t) => {
    t.objectStore("sessions").put(s);
    t.objectStore("chunks").add({ id: s.id, track, seq, blob });
  });
}
export async function firstChunk(id) {
  const c = await req(
    db
      .transaction("chunks")
      .objectStore("chunks")
      .openCursor(IDBKeyRange.bound([id], [id, []])),
  );
  return c?.value;
}
export const ack = (key) =>
  tx(["chunks"], (t) => t.objectStore("chunks").delete(key));
