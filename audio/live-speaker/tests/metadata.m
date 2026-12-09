// Build-time HAL fakes, never compiled into live-speaker.
#import "route.h"
#include <assert.h>
static AudioDeviceID defaultOut = 3, effects = 3;
static unsigned transport = kAudioDeviceTransportTypeBuiltIn,
                srcTransport = kAudioDeviceTransportTypeVirtual,
                cableChannels = 16, outChannels = 2;
static double srcRate = 48000, sinkRate = 44100;
static BOOL alive = YES;
static NSString *cableName = @"BlackHole 16ch";
static NSString *const sink = @"fixture:physical-output";
#define COPY(x)                                                                \
  do {                                                                         \
    __typeof__(x) v = (x);                                                     \
    if (*size < sizeof v)                                                      \
      return -1;                                                               \
    memcpy(data, &v, sizeof v);                                                \
    *size = sizeof v;                                                          \
    return 0;                                                                  \
  } while (0)
OSStatus FakeGet(AudioObjectID d, const AudioObjectPropertyAddress *a,
                 UInt32 qsize, const void *q, UInt32 *size, void *data) {
  switch (a->mSelector) {
  case kAudioHardwarePropertyTranslateUIDToDevice: {
    assert(d == 1 && qsize == sizeof(CFStringRef));
    NSString *key = (__bridge NSString *)*(CFStringRef const *)q;
    AudioDeviceID id = [key isEqual:sink]         ? 3
                       : [key isEqual:SOURCE_UID] ? 2
                                                  : 0;
    COPY(id);
  }
  case kAudioDevicePropertyDeviceUID: {
    CFStringRef s = CFBridgingRetain(d == 2 ? SOURCE_UID : d == 3 ? sink : @"");
    COPY(s);
  }
  case kAudioObjectPropertyName: {
    CFStringRef s = CFBridgingRetain(d == 2 ? cableName : @"Speakers");
    COPY(s);
  }
  case kAudioDevicePropertyDeviceIsAlive: {
    UInt32 n = d == 2 || (d == 3 && alive);
    COPY(n);
  }
  case kAudioDevicePropertyTransportType: {
    UInt32 n = d == 2 ? srcTransport : d == 3 ? transport : 0;
    COPY(n);
  }
  case kAudioDevicePropertyNominalSampleRate: {
    Float64 hz = d == 2 ? srcRate : sinkRate;
    COPY(hz);
  }
  case kAudioHardwarePropertyDefaultOutputDevice:
    COPY(defaultOut);
  case kAudioHardwarePropertyDefaultSystemOutputDevice:
    COPY(effects);
  case kAudioDevicePropertyStreams: {
    AudioStreamID s = d * 10 + (a->mScope == kAudioDevicePropertyScopeInput);
    COPY(s);
  }
  case kAudioStreamPropertyVirtualFormat: {
    AudioStreamBasicDescription fmt = {
        .mFormatID = kAudioFormatLinearPCM,
        .mSampleRate = d / 10 == 2 ? srcRate : sinkRate,
        .mChannelsPerFrame = d / 10 == 2 ? cableChannels : outChannels};
    COPY(fmt);
  }
  }
  return -1;
}
OSStatus FakeSize(AudioObjectID d, const AudioObjectPropertyAddress *a,
                  UInt32 qsize, const void *q, UInt32 *size) {
  (void)d;
  (void)qsize;
  (void)q;
  if (a->mSelector == kAudioDevicePropertyStreams) {
    *size = sizeof(AudioStreamID);
    return noErr;
  }
  return -1;
}
int main(void) {
  @autoreleasepool {
    Endpoints e;
    assert(!validate(sink, &e));
    assert(e.input == 2 && e.output == 3 && e.inputRate == 48000 &&
           e.outputRate == 44100 && e.channels == 2);
    assert(validate(SOURCE_UID, &e));
    assert(validate(@"bogus", &e));
    defaultOut = 2;
    assert(validate(sink, &e));
    defaultOut = 3;
    effects = 0;
    assert(validate(sink, &e));
    effects = 3;
    alive = NO;
    assert(validate(sink, &e));
    alive = YES;
    for (NSNumber *t in @[
           @(kAudioDeviceTransportTypeAggregate),
           @(kAudioDeviceTransportTypeVirtual),
           @(kAudioDeviceTransportTypeUnknown)
         ]) {
      transport = t.unsignedIntValue;
      assert(validate(sink, &e));
    }
    transport = kAudioDeviceTransportTypeBluetooth;
    srcRate = 44100;
    assert(!validate(sink, &e));
    sinkRate = 16000;
    outChannels = 1;
    assert(!validate(sink, &e));
    outChannels = 0;
    assert(validate(sink, &e));
    outChannels = 8;
    assert(validate(sink, &e));
    outChannels = 2;
    srcRate = 22050;
    assert(validate(sink, &e));
    srcRate = 48000;
    sinkRate = 12345;
    assert(validate(sink, &e));
    sinkRate = 44100;
    cableChannels = 2;
    assert(validate(sink, &e));
    cableChannels = 16;
    cableName = @"Fake";
    assert(validate(sink, &e));
    cableName = @"BlackHole 16ch";
    srcTransport = kAudioDeviceTransportTypeAggregate;
    assert(validate(sink, &e));
    puts("PASS: native metadata guard over synthetic HAL fixtures: pinned "
         "input, physical sinks, directions, rates, alive/defaults.");
    return 0;
  }
}
