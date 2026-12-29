// The Werman worker under full CPU load, with a stub in place of the model. No audio device is opened.
#include "../werman/core.h"
#include "../werman/worker.h"
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

static _Atomic int done, realtime;
static double ms(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1e6; }
static _Atomic uint64_t finished;
static double sent[4096], took[4096];

void *werman_create(void) { return malloc(1); }
void werman_destroy(void *c) { free(c); }
int werman_frame(void *c, const float *in, float *out) {
  (void)c;
  thread_time_constraint_policy_data_t p;
  mach_msg_type_number_t n = THREAD_TIME_CONSTRAINT_POLICY_COUNT;
  boolean_t fallback = 0;
  if (thread_policy_get(pthread_mach_thread_np(pthread_self()), THREAD_TIME_CONSTRAINT_POLICY, (thread_policy_t)&p, &n, &fallback) == KERN_SUCCESS && !fallback)
    atomic_store(&realtime, 1);
  for (double end = ms() + 0.5; ms() < end;) {}
  memcpy(out, in, FRAME * sizeof(float));
  uint64_t i = atomic_fetch_add(&finished, 1);
  took[i] = ms() - sent[i];
  return 1;
}
static void *load(void *x) {
  while (!atomic_load(&done)) {}
  return x;
}
static int late(const void *a, const void *b) { return *(double *)a > *(double *)b ? 1 : -1; }

int main(void) {
  static Bridge b;
  if (!bridge_init(&b)) return 1;
  long cores = sysconf(_SC_NPROCESSORS_ONLN) * 2;
  pthread_t busy[256];
  for (long i = 0; i < cores && i < 256; i++) pthread_create(&busy[i], NULL, load, NULL);
  // The sender stands in for the CoreAudio thread, which is always on time.
  mach_timebase_info_data_t base;
  mach_timebase_info(&base);
  uint32_t tick = 1000000ull * base.denom / base.numer;
  thread_time_constraint_policy_data_t p = {10 * tick, tick, 2 * tick, 1};
  thread_policy_set(pthread_mach_thread_np(pthread_self()), THREAD_TIME_CONSTRAINT_POLICY, (thread_policy_t)&p, THREAD_TIME_CONSTRAINT_POLICY_COUNT);
  float frame[FRAME] = {0};
  uint64_t start = mach_absolute_time();
  int n = 0;
  for (; n < 200 && !atomic_load(&b.failed); n++) {
    mach_wait_until(start + (uint64_t)n * 10 * tick);
    sent[n] = ms();
    worker_submit(&b, frame);
  }
  usleep(50000);
  int failed = atomic_load(&b.failed);
  atomic_store(&done, 1);
  uint64_t got = atomic_load(&finished);
  bridge_free(&b);
  qsort(took, got, sizeof(double), late);
  printf("%s  the Werman worker keeps up on a busy Mac (%s, %d of 200 blocks sent, median %.1f ms, slowest %.1f ms)\n",
         failed || !atomic_load(&realtime) || took[got - 1] > 30 ? "FAIL" : "PASS", atomic_load(&realtime) ? "real-time" : "default priority", n,
         got ? took[got / 2] : 0, got ? took[got - 1] : 0);
  return failed || !atomic_load(&realtime) || took[got - 1] > 30;
}
