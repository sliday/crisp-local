#pragma once
#include "bridge.h"
#include <stdbool.h>
#define TAPS 32u
#define PHASES 256u
// Streaming rational SRC: integer phase, bounded storage, no RT allocations.
typedef struct {
  unsigned from, to, phase, need, write;
  float filter[PHASES][TAPS], history[TAPS];
} Rate;
typedef struct {
  Bridge bridge;
  Rate input, output;
} Processor;
bool supported_input_rate(double rate);
bool supported_output_rate(double rate);
void rate_init(Rate *r, unsigned from, unsigned to);
void rate_accept(Rate *r, float sample);
float rate_emit(Rate *r);
void process_input(Processor *p, const float *interleaved16, unsigned frames);
void process_output(Processor *p, float *dst, unsigned channels,
                    unsigned frames);
