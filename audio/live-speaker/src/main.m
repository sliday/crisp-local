#import "route.h"
#import <AVFoundation/AVFoundation.h>
#import <AudioToolbox/AudioToolbox.h>
#include <signal.h>
#include <unistd.h>
#define MAX_FRAMES 8192u
#define GLOBAL kAudioObjectPropertyScopeGlobal
#define IN kAudioDevicePropertyScopeInput
#define OUT kAudioDevicePropertyScopeOutput
static volatile sig_atomic_t stopped;
static void halt(int sig) {
  (void)sig;
  stopped = 1;
}
typedef struct {
  Processor dsp;
  Endpoints e;
  AudioUnit input, output;
  float raw[MAX_FRAMES * 16];
  _Atomic int bad;
  _Atomic uint64_t captures, plays;
} Route;
static void silence(AudioBufferList *buf) {
  if (buf)
    for (unsigned i = 0; i < buf->mNumberBuffers; i++) {
      AudioBuffer *b = &buf->mBuffers[i];
      if (b->mData)
        memset(b->mData, 0, b->mDataByteSize);
    }
}
static OSStatus capture(void *ctx, AudioUnitRenderActionFlags *flags,
                        const AudioTimeStamp *ts, UInt32 bus, UInt32 n,
                        AudioBufferList *unused) {
  (void)unused;
  Route *r = ctx;
  if (atomic_load(&r->bad) || stopped)
    return noErr;
  if (n > MAX_FRAMES || bus != 1) {
    atomic_store(&r->bad, 1);
    return noErr;
  }
  if (!n)
    return noErr;
  AudioBufferList b = {1, {{16, n * 16 * sizeof(float), r->raw}}};
  if (AudioUnitRender(r->input, flags, ts, 1, n, &b) || b.mNumberBuffers != 1 ||
      b.mBuffers[0].mData != r->raw || b.mBuffers[0].mNumberChannels != 16 ||
      b.mBuffers[0].mDataByteSize != 16 * n * sizeof(float)) {
    atomic_store(&r->bad, 1);
    return noErr;
  }
  if (*flags & kAudioUnitRenderAction_OutputIsSilence)
    memset(r->raw, 0, n * 16 * sizeof(float));
  process_input(&r->dsp, r->raw, n);
  atomic_fetch_add_explicit(&r->captures, 1, memory_order_relaxed);
  return noErr;
}
static OSStatus play(void *ctx, AudioUnitRenderActionFlags *flags,
                     const AudioTimeStamp *ts, UInt32 bus, UInt32 n,
                     AudioBufferList *b) {
  (void)ts;
  Route *r = ctx;
  unsigned c = r->e.channels;
  if (!b || b->mNumberBuffers != 1 || !b->mBuffers[0].mData || n > MAX_FRAMES ||
      bus || b->mBuffers[0].mNumberChannels != c ||
      b->mBuffers[0].mDataByteSize != n * c * sizeof(float))
    atomic_store(&r->bad, 1);
  if (!atomic_load(&r->bad) && !stopped) {
    process_output(&r->dsp, b->mBuffers[0].mData, c, n);
    atomic_fetch_add_explicit(&r->plays, 1, memory_order_relaxed);
  }
  if (atomic_load(&r->bad) || stopped) {
    silence(b);
    *flags |= kAudioUnitRenderAction_OutputIsSilence;
  }
  return noErr;
}
static OSStatus changed(AudioObjectID d, UInt32 n,
                        const AudioObjectPropertyAddress *a, void *ctx) {
  (void)d;
  (void)n;
  (void)a;
  atomic_store(&((Route *)ctx)->bad, 1);
  return noErr;
}
static void unitChanged(void *ctx, AudioUnit unit, AudioUnitPropertyID prop,
                        AudioUnitScope scope, AudioUnitElement elem) {
  (void)unit;
  (void)prop;
  (void)scope;
  (void)elem;
  atomic_store(&((Route *)ctx)->bad, 1);
}
static BOOL permission(void) {
  AVAuthorizationStatus s =
      [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
  if (s != AVAuthorizationStatusNotDetermined)
    return s == AVAuthorizationStatusAuthorized;
  dispatch_semaphore_t sem = dispatch_semaphore_create(0);
  __block BOOL granted = NO;
  [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio
                           completionHandler:^(BOOL ok) {
                             granted = ok;
                             dispatch_semaphore_signal(sem);
                           }];
  while (dispatch_semaphore_wait(
      sem, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_MSEC * 50))) {
    if (stopped)
      return NO;
    [[NSRunLoop currentRunLoop]
        runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.01]];
  }
  return granted;
}
static BOOL pinned(AudioUnit u, AudioDeviceID want, BOOL input) {
  UInt32 d = 0, n = sizeof(d), ei = 0, eo = 0;
  if (AudioUnitGetProperty(u, kAudioOutputUnitProperty_CurrentDevice,
                           kAudioUnitScope_Global, 0, &d, &n) ||
      d != want)
    return NO;
  n = sizeof(ei);
  if (AudioUnitGetProperty(u, kAudioOutputUnitProperty_EnableIO,
                           kAudioUnitScope_Input, 1, &ei, &n))
    return NO;
  n = sizeof(eo);
  if (AudioUnitGetProperty(u, kAudioOutputUnitProperty_EnableIO,
                           kAudioUnitScope_Output, 0, &eo, &n))
    return NO;
  return ei == (unsigned)input && eo == (unsigned)!input;
}
static OSStatus setup(Route *r, BOOL input) {
  AudioComponentDescription desc = {kAudioUnitType_Output,
                                    kAudioUnitSubType_HALOutput,
                                    kAudioUnitManufacturer_Apple, 0, 0};
  AudioComponent comp = AudioComponentFindNext(NULL, &desc);
  if (!comp)
    return kAudio_ParamError;
  AudioUnit *slot = input ? &r->input : &r->output;
  OSStatus err = AudioComponentInstanceNew(comp, slot);
  if (err)
    return err;
  AudioUnit u = *slot;
  UInt32 yes = 1, no = 0;
  AudioDeviceID device = input ? r->e.input : r->e.output;
#define SET(prop, scope, bus, val)                                             \
  do {                                                                         \
    err = AudioUnitSetProperty(u, prop, scope, bus, &(val), sizeof(val));      \
    if (err)                                                                   \
      return err;                                                              \
  } while (0)
  if (input) {
    SET(kAudioOutputUnitProperty_EnableIO, kAudioUnitScope_Input, 1, yes);
    SET(kAudioOutputUnitProperty_EnableIO, kAudioUnitScope_Output, 0, no);
  }
  // Output units default to output-only. Verify before initializing either
  // unit.
  SET(kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0,
      device);
  if (!pinned(u, device, input))
    return kAudio_ParamError;
  unsigned c = input ? 16 : r->e.channels;
  unsigned hz = input ? r->e.inputRate : r->e.outputRate;
  AudioStreamBasicDescription fmt = {.mSampleRate = hz,
                                     .mFormatID = kAudioFormatLinearPCM,
                                     .mFormatFlags =
                                         kAudioFormatFlagsNativeFloatPacked,
                                     .mBytesPerPacket = 4 * c,
                                     .mFramesPerPacket = 1,
                                     .mBytesPerFrame = 4 * c,
                                     .mChannelsPerFrame = c,
                                     .mBitsPerChannel = 32};
  SET(kAudioUnitProperty_StreamFormat,
      input ? kAudioUnitScope_Output : kAudioUnitScope_Input, input ? 1 : 0,
      fmt);
  // AUHAL owns its slice size. Never change a device buffer setting.
  AudioStreamBasicDescription actual = {0};
  UInt32 size = sizeof(actual);
  err = AudioUnitGetProperty(u, kAudioUnitProperty_StreamFormat,
                             input ? kAudioUnitScope_Output
                                   : kAudioUnitScope_Input,
                             input ? 1 : 0, &actual, &size);
  if (err || actual.mSampleRate != fmt.mSampleRate ||
      actual.mChannelsPerFrame != c || actual.mFormatID != fmt.mFormatID ||
      actual.mFormatFlags != fmt.mFormatFlags || actual.mBitsPerChannel != 32 ||
      actual.mBytesPerFrame != 4 * c || actual.mFramesPerPacket != 1)
    return err ?: kAudio_ParamError;
  AURenderCallbackStruct cb = {input ? capture : play, r};
  if (input) {
    SET(kAudioOutputUnitProperty_SetInputCallback, kAudioUnitScope_Global, 0,
        cb);
  } else {
    SET(kAudioUnitProperty_SetRenderCallback, kAudioUnitScope_Input, 0, cb);
  }
#undef SET
  return AudioUnitInitialize(u);
}
typedef struct {
  AudioObjectID id;
  AudioObjectPropertyAddress a;
} Watch;
static Watch watches[150];
static size_t nw;
static BOOL watch(Route *r, AudioObjectID d, AudioObjectPropertySelector sel,
                  AudioObjectPropertyScope scope) {
  if (nw >= sizeof(watches) / sizeof(watches[0]))
    return NO;
  Watch w = {d, addr(sel, scope)};
  if (AudioObjectAddPropertyListener(d, &w.a, changed, r))
    return NO;
  watches[nw++] = w;
  return YES;
}
static BOOL guardDevice(Route *r, AudioDeviceID d,
                        AudioObjectPropertyScope scope) {
  if (!watch(r, d, kAudioDevicePropertyDeviceIsAlive, GLOBAL) ||
      !watch(r, d, kAudioDevicePropertyNominalSampleRate, GLOBAL) ||
      !watch(r, d, kAudioDevicePropertyStreams, scope))
    return NO;
  // Different built-in/Bluetooth data sources can represent different
  // endpoints.
  AudioObjectPropertyAddress data = addr(kAudioDevicePropertyDataSource, scope);
  if (AudioObjectHasProperty(d, &data) && !watch(r, d, data.mSelector, scope))
    return NO;
  NSArray *streams = streamIDs(d, scope);
  if (!streams.count)
    return NO;
  for (NSNumber *s in streams)
    if (!watch(r, s.unsignedIntValue, kAudioStreamPropertyVirtualFormat,
               GLOBAL))
      return NO;
  return YES;
}
static BOOL sameEndpoints(NSString *uid, Route *r) {
  Endpoints e = {0};
  const char *why = validate(uid, &e);
  return !why && e.input == r->e.input && e.output == r->e.output &&
         e.inputRate == r->e.inputRate && e.outputRate == r->e.outputRate &&
         e.channels == r->e.channels;
}
static BOOL stillValid(NSString *uid, Route *r) {
  return sameEndpoints(uid, r) && pinned(r->input, r->e.input, YES) &&
         pinned(r->output, r->e.output, NO);
}
static int run(NSString *uid, Endpoints e) {
  static Route r;
  r.e = e;
  signal(SIGINT, halt);
  signal(SIGTERM, halt);
  signal(SIGHUP, halt);
  if (!permission()) {
    fputs("BlackHole input access not granted; no playback. Check Microphone "
          "privacy for the launching app.\n",
          stderr);
    return 1;
  }
  if (!bridge_init(&r.dsp.bridge)) {
    fputs("Local RNNoise unavailable.\n", stderr);
    return 1;
  }
  rate_init(&r.dsp.input, e.inputRate, 48000);
  rate_init(&r.dsp.output, 48000, e.outputRate);
  BOOL runningIn = NO, runningOut = NO, listenIn = NO, listenOut = NO;
  OSStatus err = 0;
  int rc = 1, tick = 0;
  uint64_t lastIn = 0, lastOut = 0;
  if (!sameEndpoints(uid, &r) || !guardDevice(&r, e.input, IN) ||
      !guardDevice(&r, e.output, OUT) ||
      !watch(&r, kAudioObjectSystemObject, kAudioHardwarePropertyDevices,
             GLOBAL) ||
      !watch(&r, kAudioObjectSystemObject,
             kAudioHardwarePropertyDefaultOutputDevice, GLOBAL) ||
      !watch(&r, kAudioObjectSystemObject,
             kAudioHardwarePropertyDefaultSystemOutputDevice, GLOBAL)) {
    fputs("Cannot monitor endpoints safely.\n", stderr);
    goto end;
  }
  if (stopped || atomic_load(&r.bad) || !sameEndpoints(uid, &r) ||
      (err = setup(&r, YES)) || (err = setup(&r, NO)))
    goto end;
  if ((err = AudioUnitAddPropertyListener(
           r.input, kAudioOutputUnitProperty_CurrentDevice, unitChanged, &r)))
    goto end;
  listenIn = YES;
  if ((err = AudioUnitAddPropertyListener(
           r.output, kAudioOutputUnitProperty_CurrentDevice, unitChanged, &r)))
    goto end;
  listenOut = YES;
  if (stopped || atomic_load(&r.bad) || !stillValid(uid, &r))
    goto end;
  if ((err = AudioOutputUnitStart(r.input)))
    goto end;
  runningIn = YES;
  if (stopped || atomic_load(&r.bad) || !pinned(r.output, e.output, NO) ||
      (err = AudioOutputUnitStart(r.output)))
    goto end;
  runningOut = YES;
  fprintf(stderr,
          "LIVE: BlackHole 16ch channels 1+2 (%u Hz) -> local RNNoise -> %s "
          "(%u Hz). Ctrl-C stops.\n",
          e.inputRate, uid.UTF8String, e.outputRate);
  pid_t parent = getppid();
  while (!stopped && !atomic_load(&r.bad) && getppid() == parent) {
    // Let HAL deliver property notifications even when they target the CLI main
    // run loop.
    if (CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.1, false) ==
        kCFRunLoopRunFinished)
      usleep(100000);
    if (++tick % 20 == 0) {
      @autoreleasepool {
        uint64_t in = atomic_load(&r.captures), out = atomic_load(&r.plays);
        if (!stillValid(uid, &r) || in == lastIn || out == lastOut) {
          atomic_store(&r.bad, 1);
          break;
        }
        lastIn = in;
        lastOut = out;
      }
    }
  }
  rc = stopped && !atomic_load(&r.bad) ? 0 : 1;
end:
  atomic_store(&r.bad, 1);
  if (runningOut)
    AudioOutputUnitStop(r.output);
  if (runningIn)
    AudioOutputUnitStop(r.input);
  if (listenIn)
    AudioUnitRemovePropertyListenerWithUserData(
        r.input, kAudioOutputUnitProperty_CurrentDevice, unitChanged, &r);
  if (listenOut)
    AudioUnitRemovePropertyListenerWithUserData(
        r.output, kAudioOutputUnitProperty_CurrentDevice, unitChanged, &r);
  if (r.output) {
    AudioUnitUninitialize(r.output);
    AudioComponentInstanceDispose(r.output);
  }
  if (r.input) {
    AudioUnitUninitialize(r.input);
    AudioComponentInstanceDispose(r.input);
  }
  while (nw) {
    Watch w = watches[--nw];
    AudioObjectRemovePropertyListener(w.id, &w.a, changed, &r);
  }
  bridge_free(&r.dsp.bridge);
  fprintf(stderr,
          "Stopped%s. Core Audio status %d; delivered=%llu silent=%llu "
          "trimmed=%llu (48 kHz frames). No fallback.\n",
          rc ? " (guard, callback or setup failure)" : "", (int)err,
          (unsigned long long)atomic_load(&r.dsp.bridge.delivered),
          (unsigned long long)atomic_load(&r.dsp.bridge.starved),
          (unsigned long long)atomic_load(&r.dsp.bridge.dropped));
  return rc;
}
int main(int argc, const char **argv) {
  @autoreleasepool {
    if (argc == 2 && !strcmp(argv[1], "list"))
      return listing();
    BOOL live =
        argc == 5 && !strcmp(argv[1], "run") && !strcmp(argv[4], "--consent");
    BOOL check = argc == 4 && !strcmp(argv[1], "check");
    if (!(live || check) || strcmp(argv[2], "--output") || !*argv[3]) {
      fputs("Usage: live-speaker list | check --output UID | run --output UID "
            "--consent\n",
            stderr);
      return 64;
    }
    NSString *uid = [NSString stringWithUTF8String:argv[3]];
    if (!uid)
      return 64;
    if ([uid isEqual:@"auto"]) {
      uid = resolveAutoOutput();
      if (!uid) {
        fputs("Refused: No supported physical output device found.\n", stderr);
        return 1;
      }
    }
    Endpoints e = {0};
    const char *why = validate(uid, &e);
    if (why) {
      fprintf(stderr, "Refused: %s\n", why);
      return 1;
    }
    if (check) {
      printf("Metadata only: BlackHole16ch_UID %u Hz -> RNNoise 48000 Hz -> %s "
             "%u Hz (%u channels); no streams opened.\n",
             e.inputRate, uid.UTF8String, e.outputRate, e.channels);
      return 0;
    }
    return run(uid, e);
  }
}
