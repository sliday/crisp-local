#include "process.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
// Feed irregular sizes through the actual capture/downmix + RNNoise + render
// functions. A lone right-channel voice must survive; channels 3..16 must never
// leak.
static double phase;
static unsigned seed = 123;
static float voice(unsigned i, double hz) {
  double time = i / hz;
  phase += 2 * M_PI * (125 + 18 * sin(2 * M_PI * 2.7 * time)) / hz;
  double v = 0;
  for (int k = 1; k < 35; k++) {
    double f = k * 129;
    v += sin(k * phase) * (.18 / k + exp(-pow((f - 560) / 110, 2)) +
                           .5 * exp(-pow((f - 1500) / 180, 2)));
  }
  seed = 1664525u * seed + 1013904223u;
  return (float)(.22 * v * (.75 + .25 * sin(2 * M_PI * 4 * time)) +
                 .006 * ((seed >> 8) / 8388608. - 1));
}
static void pipeline(unsigned in, unsigned out, int mainCh) {
  Processor p = {0};
  assert(bridge_init(&p.bridge));
  rate_init(&p.input, in, 48000);
  rate_init(&p.output, 48000, out);
  unsigned fi = 0, fo = 0;
  double energy = 0;
  unsigned steps = 400;
  for (unsigned k = 1; k <= steps; k++) {
    // Alternate chunks between ~4 and ~16 ms, matching the clocks on average.
    unsigned ti = (in * k) / 100 + (k % 2 ? in / 180 : 0),
             to = (out * k) / 100 + (k % 2 ? out / 180 : 0);
    float src[900 * 16] = {0}, dst[1700 * 2];
    unsigned n = ti - fi;
    assert(n <= 900 && to - fo <= 1700);
    for (unsigned i = 0; i < n; i++) {
      float x = voice(fi + i, (double)in);
      src[i * 16 + mainCh] = x;
      if (mainCh != 15)
        src[i * 16 + 7] = NAN;
    }
    process_input(&p, src, n);
    process_output(&p, dst, 2, to - fo);
    for (unsigned i = 0; i < to - fo; i++) {
      assert(isfinite(dst[i * 2]) && fabsf(dst[i * 2]) <= 1 &&
             dst[i * 2] == dst[i * 2 + 1]);
      if (fo + i > out)
        energy += dst[i * 2] * dst[i * 2];
    }
    fi = ti;
    fo = to;
  }
  double rms = sqrt(energy / (fo - out));
  if (mainCh < 2)
    assert(rms > .003);
  else
    assert(rms < 1e-6);
  assert(atomic_load(&p.bridge.dropped) == 0);
  assert(atomic_load(&p.bridge.starved) < 3000);
  printf("%u -> RNNoise 48000 -> %u Hz; ch%u RMS %.5f, no drift drops\n", in,
         out, mainCh + 1, rms);
  bridge_free(&p.bridge);
}
static double tone(unsigned from, unsigned to, unsigned freq) {
  Rate r;
  rate_init(&r, from, to);
  size_t n = 0;
  double sum = 0;
  for (unsigned i = 0; i < from; i++) {
    rate_accept(&r, (float)sin(2 * M_PI * i * freq / from));
    while (!r.need) {
      float y = rate_emit(&r);
      if (n >= 1000)
        sum += y * y;
      n++;
    }
  }
  assert(n == to);
  return sqrt(sum / (n - 1000));
}
int main(void) {
  assert(supported_input_rate(44100) && !supported_input_rate(32000));
  assert(!supported_output_rate(7999));
  unsigned rates[] = {16000, 24000, 32000, 44100, 48000, 88200, 96000};
  for (unsigned i = 0; i < sizeof rates / sizeof rates[0]; i++)
    assert(fabs(tone(48000, rates[i], 1100) - sqrt(.5)) < .008);
  assert(tone(48000, 16000, 12000) < .01);
  assert(fabs(tone(44100, 48000, 1000) - sqrt(.5)) < .008);
  pipeline(48000, 44100, 1);
  pipeline(44100, 48000, 0);
  pipeline(44100, 16000, 1);
  pipeline(48000, 96000, 1);
  pipeline(48000, 44100, 15);
  puts("PASS: rate counts, passband, anti-aliasing, capture/downmix -> RNNoise "
       "-> bounded stereo output across irregular callbacks.");
  return 0;
}
