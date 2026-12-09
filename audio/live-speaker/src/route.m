#import "route.h"
#define GLOBAL kAudioObjectPropertyScopeGlobal
#define IN kAudioDevicePropertyScopeInput
#define OUT kAudioDevicePropertyScopeOutput
AudioObjectPropertyAddress addr(AudioObjectPropertySelector s,
                                AudioObjectPropertyScope scope) {
  return (AudioObjectPropertyAddress){s, scope,
                                      kAudioObjectPropertyElementMain};
}
static BOOL get(AudioObjectID d, AudioObjectPropertySelector sel, void *v,
                UInt32 n) {
  AudioObjectPropertyAddress a = addr(sel, GLOBAL);
  UInt32 size = n;
  return !AudioObjectGetPropertyData(d, &a, 0, NULL, &size, v) && n == size;
}
static UInt32 number(AudioObjectID d, AudioObjectPropertySelector sel) {
  UInt32 v = 0;
  return get(d, sel, &v, sizeof v) ? v : 0;
}
static NSString *text(AudioObjectID d, AudioObjectPropertySelector sel) {
  CFStringRef s = NULL;
  return get(d, sel, &s, sizeof s) && s ? CFBridgingRelease(s) : @"";
}
static NSArray<NSNumber *> *ids(AudioObjectID d,
                                AudioObjectPropertySelector sel,
                                AudioObjectPropertyScope scope) {
  AudioObjectPropertyAddress a = addr(sel, scope);
  UInt32 size = 0;
  if (AudioObjectGetPropertyDataSize(d, &a, 0, NULL, &size) || !size ||
      size % sizeof(AudioObjectID) || size > 65536)
    return @[];
  NSMutableData *buf = [NSMutableData dataWithLength:size];
  UInt32 actual = size;
  if (AudioObjectGetPropertyData(d, &a, 0, NULL, &actual, buf.mutableBytes) ||
      actual != size)
    return @[];
  const AudioObjectID *v = buf.bytes;
  NSMutableArray *result = [NSMutableArray array];
  for (unsigned i = 0; i < size / sizeof *v; i++)
    [result addObject:@(v[i])];
  return result;
}
NSArray<NSNumber *> *streamIDs(AudioDeviceID d,
                               AudioObjectPropertyScope scope) {
  return ids(d, kAudioDevicePropertyStreams, scope);
}
static BOOL physical(AudioDeviceID d) {
  switch (number(d, kAudioDevicePropertyTransportType)) {
  case kAudioDeviceTransportTypeBuiltIn:
  case kAudioDeviceTransportTypeUSB:
  case kAudioDeviceTransportTypeBluetooth:
  case kAudioDeviceTransportTypeBluetoothLE:
  case kAudioDeviceTransportTypePCI:
  case kAudioDeviceTransportTypeThunderbolt:
  case kAudioDeviceTransportTypeFireWire:
  case kAudioDeviceTransportTypeDisplayPort:
  case kAudioDeviceTransportTypeHDMI:
    return YES;
  default:
    return NO;
  }
}
static double rate(AudioDeviceID d) {
  Float64 hz = 0;
  return get(d, kAudioDevicePropertyNominalSampleRate, &hz, sizeof hz) &&
                 isfinite(hz)
             ? hz
             : 0;
}
// AUHAL converts native PCM to/from our interleaved Float32 client buffers.
// Reject mixed rates and channel layouts we cannot map unambiguously.
static unsigned channels(AudioDeviceID d, AudioObjectPropertyScope scope,
                         double hz) {
  unsigned n = 0;
  for (NSNumber *s in streamIDs(d, scope)) {
    AudioStreamBasicDescription fmt = {0};
    if (!get(s.unsignedIntValue, kAudioStreamPropertyVirtualFormat, &fmt,
             sizeof fmt) ||
        fmt.mFormatID != kAudioFormatLinearPCM || fmt.mSampleRate != hz ||
        !fmt.mChannelsPerFrame || fmt.mChannelsPerFrame > 64 ||
        n > 64 - fmt.mChannelsPerFrame)
      return 0;
    n += fmt.mChannelsPerFrame;
  }
  return n;
}
static AudioDeviceID lookup(NSString *uid) {
  CFStringRef key = (__bridge CFStringRef)uid;
  AudioDeviceID id = 0;
  UInt32 n = sizeof id;
  AudioObjectPropertyAddress a =
      addr(kAudioHardwarePropertyTranslateUIDToDevice, GLOBAL);
  return !AudioObjectGetPropertyData(kAudioObjectSystemObject, &a, sizeof key,
                                     &key, &n, &id) &&
                 n == sizeof id &&
                 [text(id, kAudioDevicePropertyDeviceUID) isEqual:uid]
             ? id
             : 0;
}
static BOOL source(AudioDeviceID d, double hz) {
  return number(d, kAudioDevicePropertyDeviceIsAlive) &&
         [text(d, kAudioDevicePropertyDeviceUID) isEqual:SOURCE_UID] &&
         [text(d, kAudioObjectPropertyName) isEqual:@"BlackHole 16ch"] &&
         number(d, kAudioDevicePropertyTransportType) ==
             kAudioDeviceTransportTypeVirtual &&
         supported_input_rate(hz) && channels(d, IN, hz) == 16 &&
         channels(d, OUT, hz) == 16;
}
const char *validate(NSString *output, Endpoints *route) {
  AudioDeviceID input = lookup(SOURCE_UID), sink = lookup(output);
  if (!sink || !physical(sink) || input == sink)
    return "Choose an existing physical output UID (not BlackHole, an alias, "
           "aggregate or virtual device).";
  if (!number(sink, kAudioDevicePropertyDeviceIsAlive))
    return "Physical output is disconnected.";
  double sr = input ? rate(input) : 0, dr = rate(sink);
  unsigned c = channels(sink, OUT, dr);
  if (!input || !source(input, sr))
    return "Requires standard BlackHole 16ch (BlackHole16ch_UID), live duplex "
           "16-channel PCM at 44.1 or 48 kHz.";
  if (!supported_output_rate(dr) || (c != 1 && c != 2))
    return "Requires an active mono/stereo physical PCM output at 16, 24, 32, "
           "44.1, 48, 88.2 or 96 kHz.";
  if (!physical(number(kAudioObjectSystemObject,
                       kAudioHardwarePropertyDefaultOutputDevice)) ||
      !physical(number(kAudioObjectSystemObject,
                       kAudioHardwarePropertyDefaultSystemOutputDevice)))
    return "Keep both macOS default output and sound-effects output physical. "
           "Choose the cable only inside the call app.";
  *route = (Endpoints){input, sink, (unsigned)sr, (unsigned)dr, c};
  return NULL;
}
NSString *resolveAutoOutput(void) {
  AudioDeviceID defOut = number(kAudioObjectSystemObject,
                                kAudioHardwarePropertyDefaultOutputDevice);
  NSArray *all =
      ids(kAudioObjectSystemObject, kAudioHardwarePropertyDevices, GLOBAL);
  for (NSNumber *candidate in (defOut ? [@[@(defOut)] arrayByAddingObjectsFromArray:all] : all)) {
    AudioDeviceID d = candidate.unsignedIntValue;
    double hz = rate(d);
    unsigned c = channels(d, OUT, hz);
    if (physical(d) && (c == 1 || c == 2) && supported_output_rate(hz) &&
        number(d, kAudioDevicePropertyDeviceIsAlive)) {
      NSString *u = text(d, kAudioDevicePropertyDeviceUID);
      if (u.length)
        return u;
    }
  }
  return nil;
}
int listing(void) {
  NSMutableArray *all = [NSMutableArray array];
  NSArray *devices =
      ids(kAudioObjectSystemObject, kAudioHardwarePropertyDevices, GLOBAL);
  if (!devices.count) {
    fputs("Could not enumerate Core Audio devices.\n", stderr);
    return 1;
  }
  AudioDeviceID defOut = number(kAudioObjectSystemObject,
                                kAudioHardwarePropertyDefaultOutputDevice);
  for (NSNumber *i in devices) {
    AudioDeviceID d = i.unsignedIntValue;
    double hz = rate(d);
    unsigned c = channels(d, OUT, hz);
    BOOL p = physical(d) && c > 0;
    [all addObject:@{
      @"uid" : text(d, kAudioDevicePropertyDeviceUID),
      @"name" : text(d, kAudioObjectPropertyName),
      @"defaultOutput" : @(d == defOut),
      @"inputCandidate" : @(source(d, hz)),
      @"physicalOutput" : @(p),
      @"outputSupported" :
          @((BOOL)(p && (c == 1 || c == 2) && supported_output_rate(hz) &&
                   number(d, kAudioDevicePropertyDeviceIsAlive))),
      @"outputRate" : @(hz),
      @"outputChannels" : @(c)
    }];
  }
  NSData *json =
      [NSJSONSerialization dataWithJSONObject:all
                                      options:NSJSONWritingPrettyPrinted
                                        error:nil];
  if (!json)
    return 1;
  fwrite(json.bytes, 1, json.length, stdout);
  puts("");
  return 0;
}
