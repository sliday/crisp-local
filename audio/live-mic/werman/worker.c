#include "worker.h"
#include "core.h"
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
// Capture never waits for the DSP. If the worker cannot keep up, fail closed
// rather than deliver seconds-old buffered microphone audio later.
#define SLOTS 8u
typedef struct WermanWorker {
  Bridge *b;
  void *core;
  pthread_t thread;
  _Atomic uint64_t head, tail;
  _Atomic int stop;
  float in[SLOTS][FRAME];
} Worker;
// A busy Mac must not delay the 10 ms blocks. Without this the thread still works at normal priority.
static void make_realtime(void) {
  mach_timebase_info_data_t base;
  if (mach_timebase_info(&base) != KERN_SUCCESS || !base.numer) return;
  uint32_t ms = (uint32_t)(1000000ull * base.denom / base.numer);
  thread_time_constraint_policy_data_t p = {10 * ms, 4 * ms, 10 * ms, 1};
  thread_policy_set(pthread_mach_thread_np(pthread_self()), THREAD_TIME_CONSTRAINT_POLICY, (thread_policy_t)&p, THREAD_TIME_CONSTRAINT_POLICY_COUNT);
}
static void *run(void *arg) {
  Worker *w = arg;
  make_realtime();
  const struct timespec nap = {0, 500000};
  while (!atomic_load(&w->stop) && !atomic_load(&w->b->failed)) {
    uint64_t r = atomic_load_explicit(&w->tail, memory_order_relaxed);
    if (r == atomic_load_explicit(&w->head, memory_order_acquire)) {
      nanosleep(&nap, NULL); continue;
    }
    float out[FRAME];
    if (!werman_frame(w->core, w->in[r % SLOTS], out)) {
      atomic_store(&w->b->failed, 1); break;
    }
    atomic_store_explicit(&w->tail, r + 1, memory_order_release);
    bridge_publish(w->b, out);
  }
  return NULL;
}
int worker_start(Bridge *b) {
  Worker *w = calloc(1, sizeof(*w));
  if (!w) return 0;
  w->b = b;
  atomic_init(&w->head, 0); atomic_init(&w->tail, 0); atomic_init(&w->stop, 0);
  w->core = werman_create();
  if (!w->core || pthread_create(&w->thread, NULL, run, w)) {
    werman_destroy(w->core); free(w); return 0;
  }
  b->worker = w; return 1;
}
void worker_submit(Bridge *b, const float *in) {
  Worker *w = b->worker;
  uint64_t i = atomic_load_explicit(&w->head, memory_order_relaxed);
  if (i - atomic_load_explicit(&w->tail, memory_order_acquire) >= SLOTS) {
    atomic_store(&b->failed, 1); return;
  }
  memcpy(w->in[i % SLOTS], in, sizeof(w->in[0]));
  atomic_store_explicit(&w->head, i + 1, memory_order_release);
}
void worker_stop(Bridge *b) {
  Worker *w = b->worker;
  atomic_store(&w->stop, 1); pthread_join(w->thread, NULL);
  werman_destroy(w->core); free(w); b->worker = NULL;
}
