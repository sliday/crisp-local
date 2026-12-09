#include "bridge.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#define N (48000 * 5)
static float speech[N], noisy[N], clean[N];
static unsigned seed = 42;
static float rnd(void) {
  seed = 1664525u * seed + 1013904223u;
  return ((seed >> 8) / 16777216.f) * 2 - 1;
}
int main(void) {
  Bridge b;
  assert(bridge_init(&b));
  double phase = 0;
  for (int i = 0; i < N; i++) {
    double t = i / 48000., f0 = 120 + 18 * sin(2 * M_PI * 2.7 * t), timbre = 0;
    phase += 2 * M_PI * f0 / 48000.;
    for (int k = 1; k <= 50; k++) {
      double f = k * f0;
      double weight = .15 / k + exp(-pow((f - 570) / 95, 2)) +
                      .5 * exp(-pow((f - 1550) / 160, 2)) +
                      .27 * exp(-pow((f - 2400) / 210, 2));
      timbre += weight * sin(k * phase);
    }
    double envelope =
        t < 1 || t > 4 ? 0 : .19 * (.65 + .35 * sin(2 * M_PI * 4 * t));
    speech[i] = envelope * timbre;
    noisy[i] = speech[i] + .044 * rnd();
  }
  struct timespec begin, end;
  clock_gettime(CLOCK_MONOTONIC, &begin);
  for (int i = 0; i < N; i += FRAME)
    clean_frame(b.rn, noisy + i, clean + i);
  clock_gettime(CLOCK_MONOTONIC, &end);
  double in = 0, out = 0, cs = 0, ss = 0, oo = 0;
  for (int i = 48000 * 42 / 10; i < N; i++) {
    in += (double)noisy[i] * noisy[i];
    out += (double)clean[i] * clean[i];
  }
  for (int i = 48000 * 2; i < 48000 * 4; i++) {
    float ref = speech[i - FRAME];
    cs += ref * clean[i];
    ss += ref * ref;
    oo += clean[i] * clean[i];
  }
  double reduction = 10 * log10(in / out), correlation = cs / sqrt(ss * oo),
         gain = 20 * log10(cs / ss),
         rt = ((end.tv_sec - begin.tv_sec) +
               (end.tv_nsec - begin.tv_nsec) * 1e-9) *
              1000;
  printf("Synthetic 5s voice-like/noise fixture: noise-only attenuation %.2f "
         "dB; voiced interval correlation with clean reference %.3f, projected "
         "gain %.2f dB (10ms alignment); %.1f ms processing, %.3f ms mean per "
         "10ms frame.\n",
         reduction, correlation, gain, rt, rt / (N / FRAME));
  assert(isfinite(reduction) && reduction > 6);
  assert(correlation > .65 && gain > -12 && gain < 4);
  // Hardware callback sizes need not be multiples of 480. Test silence on
  // starvation and bounded latency under backlog.
  float data[256] = {0};
  for (int i = 0; i < 32; i++)
    bridge_feed(&b, data, 256, 1);
  assert(atomic_load(&b.head) > 0);
  for (int i = 0; i < 70; i++)
    bridge_pull(&b, data, 256);
  assert(atomic_load(&b.dropped) > 0 && atomic_load(&b.starved) > 0 &&
         atomic_load(&b.delivered) > 0);
  for (int i = 0; i < 256; i++)
    assert(data[i] == 0);
  bridge_free(&b);
  puts("PASS: DSP, frame carry, bounded FIFO + silence on underrun.");
  return 0;
}
