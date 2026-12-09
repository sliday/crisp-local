#include "process.h"
#include <math.h>
#include <string.h>
bool supported_input_rate(double hz) { return hz == 44100 || hz == 48000; }
bool supported_output_rate(double hz) {
  return hz == 16000 || hz == 24000 || hz == 32000 || hz == 44100 ||
         hz == 48000 || hz == 88200 || hz == 96000;
}
void rate_init(Rate *r, unsigned from, unsigned to) {
  memset(r, 0, sizeof(*r));
  r->from = from;
  r->to = to;
  r->need = 1;
  if (from == to)
    return;
  double cutoff = .92 * fmin(1., (double)to / from);
  for (unsigned j = 0; j < PHASES; j++) {
    double sum = 0;
    for (unsigned k = 0; k < TAPS; k++) {
      double x = (double)k - (TAPS / 2) + (double)j / PHASES;
      double sinc =
          fabs(x) < 1e-10 ? cutoff : sin(M_PI * cutoff * x) / (M_PI * x);
      double window = .5 + .5 * cos(M_PI * x / (TAPS / 2));
      sum += (r->filter[j][k] = (float)(sinc * window));
    }
    for (unsigned k = 0; k < TAPS; k++)
      r->filter[j][k] /= (float)sum;
  }
}
void rate_accept(Rate *r, float sample) {
  r->history[r->write++ % TAPS] = sample;
  r->need--;
}
float rate_emit(Rate *r) {
  unsigned latest = r->write - 1;
  float y = 0;
  if (r->from == r->to)
    y = r->history[latest % TAPS];
  else {
    const float *f = r->filter[(r->phase * PHASES) / r->to];
    for (unsigned k = 0; k < TAPS; k++)
      y += f[k] * r->history[(latest - k) % TAPS];
  }
  r->phase += r->from;
  r->need = r->phase / r->to;
  r->phase %= r->to;
  return y;
}
static float bounded(float v) {
  return isfinite(v) ? fmaxf(-1, fminf(1, v)) : 0;
}
void process_input(Processor *p, const float *src, unsigned n) {
  float block[FRAME];
  unsigned count = 0;
  for (unsigned i = 0; i < n; i++) {
    rate_accept(&p->input,
                .5f * (bounded(src[16 * i]) + bounded(src[16 * i + 1])));
    while (!p->input.need) {
      block[count++] = rate_emit(&p->input);
      if (count == FRAME) {
        bridge_feed(&p->bridge, block, count, 1);
        count = 0;
      }
    }
  }
  if (count)
    bridge_feed(&p->bridge, block, count, 1);
}
void process_output(Processor *p, float *dst, unsigned channels, unsigned n) {
  Rate *r = &p->output;
  while (n) {
    // Small chunks bound stack use at the lowest allowed sink rate (16k).
    unsigned take = n < 128 ? n : 128;
    unsigned need = r->need + (r->phase + (take - 1) * r->from) / r->to;
    float block[3 * 128];
    bridge_pull(&p->bridge, block, need);
    unsigned j = 0;
    for (unsigned i = 0; i < take; i++) {
      while (r->need)
        rate_accept(r, block[j++]);
      float y = bounded(rate_emit(r));
      for (unsigned c = 0; c < channels; c++)
        *dst++ = y;
    }
    n -= take;
  }
}
