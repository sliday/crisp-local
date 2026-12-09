// Device-free verification: actual core and callback bridge, no audio frameworks.
#include "bridge.h"
#include "core.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec+t.tv_nsec/1e9; }
int main(void) {
  Bridge b; assert(bridge_init(&b));
  void *dsp = werman_create(); assert(dsp);
  float in[FRAME], out[FRAME], expected[2][FRAME], actual[FRAME], stereo[2*FRAME];
  double seconds = 0; unsigned frames = 0;
  for (;;) {
    size_t n = fread(in, sizeof(float), FRAME, stdin);
    if (!n) break;
    assert(n == FRAME);
    double t = now(); assert(werman_frame(dsp, in, out)); seconds += now()-t;
    memcpy(expected[frames % 2], out, sizeof(out));
    // Test the live worker too, non-aligned input slices and channel selection.
    for (size_t j=0; j<FRAME; j++) { stereo[2*j]=in[j]; stereo[2*j+1]=.9f; }
    bridge_feed(&b, stereo, 137, 2); bridge_feed(&b, stereo + 274, FRAME-137, 2);
    if (frames % 2 == 1) {
      double deadline = now()+2.;
      while (atomic_load(&b.head) < (uint64_t)(frames+1)*FRAME && now()<deadline) usleep(100);
      assert(!atomic_load(&b.failed) && atomic_load(&b.head) == (uint64_t)(frames+1)*FRAME);
      for (int j=0;j<2;j++) {
        bridge_pull(&b, actual, FRAME);
        assert(!memcmp(expected[j], actual, sizeof(actual)));
        assert(fwrite(actual,sizeof(float),FRAME,stdout) == FRAME);
      }
    }
    frames++;
  }
  assert(frames && !(frames % 2) && !ferror(stdin));
  bridge_pull(&b, actual, FRAME);
  for (size_t j=0;j<FRAME;j++) assert(actual[j] == 0.f);
  assert(atomic_load(&b.starved) == FRAME && !atomic_load(&b.dropped));
  // Simulate a worker overload. Even queued, nonzero output must be silenced.
  for (size_t j=0; j<FRAME; j++) actual[j]=.5f;
  bridge_publish(&b,actual); bridge_publish(&b,actual);
  atomic_store(&b.failed,1); bridge_pull(&b,actual,FRAME);
  for (size_t j=0;j<FRAME;j++) assert(actual[j]==0.f);
  fprintf(stderr,"%u frames, DSP-only mean %.3f ms/10ms, backend latency %u samples; worker matches core bit-for-bit, underrun silent.\n",frames,1000*seconds/frames,werman_latency());
  werman_destroy(dsp); bridge_free(&b); return 0;
}
