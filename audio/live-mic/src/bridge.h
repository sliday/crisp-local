#pragma once
#ifndef CRISP_WERMAN
#include "rnnoise.h"
#define DSP_NAME "RNNoise"
#else
#define DSP_NAME "Werman"
#endif
#include <stdatomic.h>
#include <stddef.h>
#include <stdint.h>
#define FRAME 480u
#define FIFO 8192u
// Output FIFO: one producer (classic capture callback or Werman worker),
// one consumer (virtual output callback).
typedef struct {
#ifdef CRISP_WERMAN
  struct WermanWorker *worker;
#else
  DenoiseState *rn;
#endif
  _Atomic int failed;
  float raw[FRAME], clean[FRAME], fifo[FIFO];
  unsigned nraw;
  _Atomic uint64_t head, tail, dropped, starved, delivered;
  int primed; // output IOProc only
} Bridge;
int bridge_init(Bridge *b);
void bridge_free(Bridge *b);
#ifndef CRISP_WERMAN
void clean_frame(DenoiseState *rn, const float *in,
                 float *out); // normalized mono floats
#endif
void bridge_publish(Bridge *b, const float *clean);
void bridge_feed(Bridge *b, const float *src, size_t frames, unsigned stride);
void bridge_pull(Bridge *b, float *mono, size_t n);
