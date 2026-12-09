#include "bridge.h"
#ifdef CRISP_WERMAN
#include "worker.h"
#endif
#include <math.h>
#include <string.h>
int bridge_init(Bridge *b) {
  memset(b, 0, sizeof(*b));
  atomic_init(&b->head, 0);
  atomic_init(&b->tail, 0);
  atomic_init(&b->dropped, 0);
  atomic_init(&b->starved, 0);
  atomic_init(&b->delivered, 0);
  atomic_init(&b->failed, 0);
#ifdef CRISP_WERMAN
  return atomic_is_lock_free(&b->head) && worker_start(b);
#else
  if (rnnoise_get_frame_size() != FRAME || !atomic_is_lock_free(&b->head))
    return 0;
  b->rn = rnnoise_create(NULL);
  if (!b->rn)
    return 0;
  float in[FRAME] = {0}, out[FRAME];
  clean_frame(b->rn, in,
              out); // trigger tables and allocations outside realtime callback
  return 1;
#endif
}
#ifdef CRISP_WERMAN
void bridge_free(Bridge *b) { worker_stop(b); }
#else
void bridge_free(Bridge *b) { rnnoise_destroy(b->rn); }
void clean_frame(DenoiseState *rn, const float *in, float *out) {
  float tmp[FRAME];
  for (unsigned i = 0; i < FRAME; i++)
    tmp[i] = isfinite(in[i]) ? fmaxf(-1, fminf(1, in[i])) * 32768.f : 0;
  rnnoise_process_frame(rn, tmp, tmp);
  for (unsigned i = 0; i < FRAME; i++)
    out[i] = fmaxf(-1, fminf(1, tmp[i] / 32768.f));
}
#endif
void bridge_feed(Bridge *b, const float *src, size_t n, unsigned stride) {
  while (n) {
    size_t take = FRAME - b->nraw;
    if (take > n)
      take = n;
    for (size_t i = 0; i < take; i++)
      b->raw[b->nraw++] = src[i * stride];
    src += take * stride;
    n -= take;
    if (b->nraw == FRAME) {
      b->nraw = 0;
#ifdef CRISP_WERMAN
      worker_submit(b, b->raw);
#else
      clean_frame(b->rn, b->raw, b->clean);
      bridge_publish(b, b->clean);
#endif
    }
  }
}
void bridge_publish(Bridge *b, const float *clean) {
  uint64_t w = atomic_load_explicit(&b->head, memory_order_relaxed),
           r = atomic_load_explicit(&b->tail, memory_order_acquire);
  if (w - r + FRAME > FIFO) {
    atomic_fetch_add_explicit(&b->dropped, FRAME, memory_order_relaxed);
    return;
  }
  for (unsigned j = 0; j < FRAME; j++)
    b->fifo[(w + j) & (FIFO - 1)] = clean[j];
  atomic_store_explicit(&b->head, w + FRAME, memory_order_release);
}
void bridge_pull(Bridge *b, float *mono, size_t n) {
  if (atomic_load_explicit(&b->failed, memory_order_acquire)) {
    memset(mono, 0, n * sizeof(float));
    atomic_fetch_add_explicit(&b->starved, n, memory_order_relaxed);
    return;
  }
  uint64_t r = atomic_load_explicit(&b->tail, memory_order_relaxed),
           w = atomic_load_explicit(&b->head, memory_order_acquire),
           available =
               w - r; /* Different devices have independent clocks. Bound delay
                         instead of accumulating an ever-growing backlog. */
  if (available > FRAME * 6) {
    uint64_t discard = available - FRAME * 3;
    r += discard;
    available -= discard;
    atomic_fetch_add_explicit(&b->dropped, discard, memory_order_relaxed);
  }
  if (!b->primed && available >= FRAME * 2)
    b->primed = 1;
  size_t take = b->primed ? (n < available ? n : (size_t)available) : 0;
  for (size_t i = 0; i < take; i++)
    mono[i] = b->fifo[(r + i) & (FIFO - 1)];
  if (take < n) {
    memset(mono + take, 0, (n - take) * sizeof(float));
    b->primed = 0;
    atomic_fetch_add_explicit(&b->starved, n - take, memory_order_relaxed);
  }
  atomic_fetch_add_explicit(&b->delivered, take, memory_order_relaxed);
  atomic_store_explicit(&b->tail, r + take, memory_order_release);
}
