// Idempotency belongs to the receiver as well. If a response is lost, resend the
// exact retained Blob or finish counts, never infer an acknowledgement.
export async function deliver(s, { firstChunk, api, ack, removeSession }) {
  let c;
  while ((c = await firstChunk(s.id))) {
    await api(`/sessions/${s.id}/${c.track}/${c.seq}`, "PUT", c.blob);
    await ack([c.id, c.track, c.seq]);
  }
  if (s.state !== "ready") return false;
  await api(
    `/sessions/${s.id}/finish`,
    "POST",
    {
      counts: s.counts,
      micWindows: s.micWindows ?? [],
      ...(s.partial ? { partial: true } : {}),
    },
    true,
  );
  await removeSession(s.id);
  return true;
}
