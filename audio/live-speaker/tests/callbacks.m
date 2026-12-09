// Exercise actual callback functions, not a second implementation. The input
// AudioUnitRender is a fixture; test never creates/initializes/starts any unit.
#define main unusedSpeakerMain
#define AudioUnitRender fakeRender
#import "../src/main.m"
#undef main
#include <assert.h>
static unsigned renders;
static int mode;
OSStatus fakeRender(AudioUnit unit, AudioUnitRenderActionFlags *flags,
                    const AudioTimeStamp *ts, UInt32 bus, UInt32 n,
                    AudioBufferList *list) {
  (void)unit;
  (void)ts;
  assert(bus == 1);
  renders++;
  if (mode == 1)
    return -1;
  if (mode == 2) {
    list->mBuffers[0].mDataByteSize = 0;
    return noErr;
  }
  memset(list->mBuffers[0].mData, 0, n * 16 * sizeof(float));
  if (mode == 3)
    *flags |= kAudioUnitRenderAction_OutputIsSilence;
  return noErr;
}
int main(void) {
  static Route r;
  r.e.channels = 2;
  assert(bridge_init(&r.dsp.bridge));
  rate_init(&r.dsp.input, 48000, 48000);
  rate_init(&r.dsp.output, 48000, 44100);
  AudioTimeStamp t = {0};
  AudioUnitRenderActionFlags flags = 0;
  float out[512];
  AudioBufferList b = {1, {{2, sizeof(out), out}}};
  for (unsigned i = 0; i < 8; i++) {
    assert(!capture(&r, &flags, &t, 1, 256, NULL));
    assert(!play(&r, &flags, &t, 0, 256, &b));
  }
  assert(renders == 8 && !atomic_load(&r.bad) && atomic_load(&r.plays) == 8);
  for (mode = 1; mode <= 2; mode++) {
    atomic_store(&r.bad, 0);
    assert(!capture(&r, &flags, &t, 1, 256, NULL));
    assert(atomic_load(&r.bad));
    for (unsigned i = 0; i < 512; i++)
      out[i] = 1;
    flags = 0;
    assert(!play(&r, &flags, &t, 0, 256, &b));
    assert(flags & kAudioUnitRenderAction_OutputIsSilence);
    for (unsigned i = 0; i < 512; i++)
      assert(out[i] == 0);
  }
  atomic_store(&r.bad, 0);
  unsigned before = renders;
  assert(!capture(&r, &flags, &t, 1, MAX_FRAMES + 1, NULL));
  assert(renders == before && atomic_load(&r.bad));
  atomic_store(&r.bad, 0);
  b.mBuffers[0].mNumberChannels = 1;
  assert(!play(&r, &flags, &t, 0, 256, &b));
  assert(atomic_load(&r.bad));
  b.mBuffers[0].mNumberChannels = 2;
  atomic_store(&r.bad, 0);
  assert(!changed(0, 0, NULL, &r));
  assert(atomic_load(&r.bad));
  atomic_store(&r.bad, 0);
  unitChanged(&r, NULL, 0, 0, 0);
  assert(atomic_load(&r.bad));
  bridge_free(&r.dsp.bridge);
  puts("PASS: fake-render callback errors, invalid size/layout, saturating "
       "failure latch, device change -> silence.");
  return 0;
}
