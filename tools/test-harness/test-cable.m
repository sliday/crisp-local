// Temporary public aggregate devices for hermetic live-audio tests.
//   test-cable hold NAME UID SUBDEVICE_UID   create, print READY, destroy on stdin EOF / SIGTERM / SIGINT
//   test-cable sweep                         destroy leftovers from a killed run (UID prefix only)
//   test-cable users                         JSON: every running device + the processes doing I/O on it
#import <CoreAudio/CoreAudio.h>
#import <Foundation/Foundation.h>
#include <signal.h>
#include <unistd.h>

static NSString *const prefix = @"app.crisp-local.test.";

static AudioObjectPropertyAddress addr(AudioObjectPropertySelector s, AudioObjectPropertyScope scope) {
  return (AudioObjectPropertyAddress){s, scope, kAudioObjectPropertyElementMain};
}
static UInt32 number(AudioObjectID id, AudioObjectPropertySelector s) {
  AudioObjectPropertyAddress a = addr(s, kAudioObjectPropertyScopeGlobal);
  UInt32 v = 0, n = sizeof(v);
  return AudioObjectGetPropertyData(id, &a, 0, NULL, &n, &v) ? 0 : v;
}
static NSString *text(AudioObjectID id, AudioObjectPropertySelector s) {
  AudioObjectPropertyAddress a = addr(s, kAudioObjectPropertyScopeGlobal);
  CFStringRef v = NULL;
  UInt32 n = sizeof(v);
  if (AudioObjectGetPropertyData(id, &a, 0, NULL, &n, &v) || !v) return @"";
  return CFBridgingRelease(v);
}
static NSArray<NSNumber *> *ids(AudioObjectID id, AudioObjectPropertySelector s, AudioObjectPropertyScope scope) {
  AudioObjectPropertyAddress a = addr(s, scope);
  UInt32 n = 0;
  if (AudioObjectGetPropertyDataSize(id, &a, 0, NULL, &n) || !n) return @[];
  NSMutableData *d = [NSMutableData dataWithLength:n];
  if (AudioObjectGetPropertyData(id, &a, 0, NULL, &n, d.mutableBytes)) return @[];
  const AudioObjectID *v = d.bytes;
  NSMutableArray *out = [NSMutableArray array];
  for (UInt32 i = 0; i < n / sizeof(*v); i++) [out addObject:@(v[i])];
  return out;
}
static NSArray<NSNumber *> *devices(void) {
  return ids(kAudioObjectSystemObject, kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal);
}
static AudioObjectID find(NSString *uid) {
  for (NSNumber *d in devices())
    if ([text(d.unsignedIntValue, kAudioDevicePropertyDeviceUID) isEqual:uid]) return d.unsignedIntValue;
  return 0;
}
static int hold(NSString *name, NSString *uid, NSString *sub) {
  if (![uid hasPrefix:prefix]) {
    fprintf(stderr, "Refused: test cable UID must start with %s\n", prefix.UTF8String);
    return 64;
  }
  if (!find(sub)) {
    fprintf(stderr, "Missing sub-device %s\n", sub.UTF8String);
    return 2;
  }
  AudioObjectID made = find(uid);
  if (made) AudioHardwareDestroyAggregateDevice(made);
  NSDictionary *spec = @{
    @kAudioAggregateDeviceNameKey : name,
    @kAudioAggregateDeviceUIDKey : uid,
    @kAudioAggregateDeviceSubDeviceListKey : @[ @{@kAudioSubDeviceUIDKey : sub} ],
    @kAudioAggregateDeviceMainSubDeviceKey : sub,
    @kAudioAggregateDeviceIsPrivateKey : @NO,
  };
  signal(SIGPIPE, SIG_IGN);
  sigset_t set;
  sigemptyset(&set);
  sigaddset(&set, SIGTERM);
  sigaddset(&set, SIGINT);
  sigaddset(&set, SIGHUP);
  pthread_sigmask(SIG_BLOCK, &set, NULL);
  OSStatus err = AudioHardwareCreateAggregateDevice((__bridge CFDictionaryRef)spec, &made);
  if (err) {
    fprintf(stderr, "Create failed: %d\n", (int)err);
    return 5;
  }
  for (int i = 0; i < 100 && !ids(made, kAudioDevicePropertyStreams, kAudioObjectPropertyScopeOutput).count; i++)
    usleep(20000);
  puts("READY");
  fflush(stdout);
  dispatch_async(dispatch_get_global_queue(0, 0), ^{
    char c;
    while (read(STDIN_FILENO, &c, 1) > 0) {}
    kill(getpid(), SIGTERM);
  });
  int got;
  sigwait(&set, &got);
  // With a client attached, a destroy can report success and leave the device in place.
  for (int i = 0; i < 40; i++) {
    AudioHardwareDestroyAggregateDevice(made);
    usleep(50000);
    if (!(made = find(uid))) return 0;
  }
  return 6;
}
static int sweep(void) {
  int n = 0;
  for (NSNumber *d in devices())
    if ([text(d.unsignedIntValue, kAudioDevicePropertyDeviceUID) hasPrefix:prefix] &&
        !AudioHardwareDestroyAggregateDevice(d.unsignedIntValue)) n++;
  printf("%d\n", n);
  return 0;
}
static int users(void) {
  NSMutableDictionary *out = [NSMutableDictionary dictionary];
  for (NSNumber *d in devices())
    if (number(d.unsignedIntValue, kAudioDevicePropertyDeviceIsRunningSomewhere))
      out[text(d.unsignedIntValue, kAudioDevicePropertyDeviceUID)] = [NSMutableArray array];
  for (NSNumber *p in ids(kAudioObjectSystemObject, kAudioHardwarePropertyProcessObjectList, kAudioObjectPropertyScopeGlobal)) {
    AudioObjectID o = p.unsignedIntValue;
    for (int in = 0; in < 2; in++) {
      if (!number(o, in ? kAudioProcessPropertyIsRunningInput : kAudioProcessPropertyIsRunningOutput)) continue;
      for (NSNumber *d in ids(o, kAudioProcessPropertyDevices, in ? kAudioObjectPropertyScopeInput : kAudioObjectPropertyScopeOutput)) {
        NSString *uid = text(d.unsignedIntValue, kAudioDevicePropertyDeviceUID);
        if (!out[uid]) out[uid] = [NSMutableArray array];
        [out[uid] addObject:@{@"pid" : @(number(o, kAudioProcessPropertyPID)),
                              @"bundle" : text(o, kAudioProcessPropertyBundleID),
                              @"direction" : in ? @"input" : @"output"}];
      }
    }
  }
  NSData *j = [NSJSONSerialization dataWithJSONObject:out options:NSJSONWritingSortedKeys error:nil];
  fwrite(j.bytes, 1, j.length, stdout);
  puts("");
  return 0;
}
int main(int argc, const char **argv) {
  @autoreleasepool {
    if (argc == 5 && !strcmp(argv[1], "hold")) return hold(@(argv[2]), @(argv[3]), @(argv[4]));
    if (argc == 2 && !strcmp(argv[1], "sweep")) return sweep();
    if (argc == 2 && !strcmp(argv[1], "users")) return users();
    fputs("Usage: test-cable hold NAME UID SUBDEVICE_UID | sweep | users\n", stderr);
    return 64;
  }
}
