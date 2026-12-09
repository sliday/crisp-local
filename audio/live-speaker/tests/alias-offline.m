// From audio/live-speaker: xcrun clang -fobjc-arc -Wall -Wextra -Werror \
// tests/alias-offline.m -framework Foundation -o /tmp/crisp-alias-test && /tmp/crisp-alias-test
// No CoreAudio framework linked: all HAL entry points below are synthetic.
#import <CoreAudio/CoreAudio.h>
#import <Foundation/Foundation.h>
#include <assert.h>
#include <string.h>

static NSString *rawUID, *rawName, *publicUID, *publicName;
static NSArray *members;
static NSDictionary *composition;
static UInt32 transport, input, output;
static BOOL exists, createError, blockInventory, extraName;
static unsigned creates;
static OSStatus fakeSize(AudioObjectID d, const AudioObjectPropertyAddress *a, UInt32 q, const void *qual, UInt32 *n) {
    (void)d; (void)q; (void)qual;
    switch (a->mSelector) {
        case kAudioHardwarePropertyDevices: *n = (1 + exists + extraName) * sizeof(AudioObjectID); return blockInventory ? -1 : noErr;
        case kAudioDevicePropertyStreamConfiguration: *n = sizeof(AudioBufferList); return noErr;
        default: return -1;
    }
}
static OSStatus fakeData(AudioObjectID d, const AudioObjectPropertyAddress *a, UInt32 q, const void *qual, UInt32 *n, void *out) {
    (void)q; (void)qual;
    id prop = nil;
    switch (a->mSelector) {
        case kAudioHardwarePropertyDevices: {
            assert(d == kAudioObjectSystemObject);
            AudioObjectID ids[3] = {10, 11, 12};
            if (!exists) ids[1] = 12;
            memcpy(out, ids, *n); return noErr;
        }
        case kAudioDevicePropertyStreamConfiguration: {
            AudioBufferList *list = out;
            list->mNumberBuffers = 1;
            list->mBuffers[0].mNumberChannels = a->mScope == kAudioObjectPropertyScopeInput ? input : output;
            return noErr;
        }
        case kAudioDevicePropertyTransportType: *(UInt32 *)out = transport; return noErr;
        case kAudioObjectPropertyClass: *(UInt32 *)out = kAudioAggregateDeviceClassID; return noErr;
        case kAudioDevicePropertyDeviceUID: prop = d == 10 ? rawUID : d == 11 ? publicUID : @"foreign_UID"; break;
        case kAudioObjectPropertyName: prop = d == 10 ? rawName : publicName; break;
        case kAudioAggregateDevicePropertyFullSubDeviceList: prop = members; break;
        case kAudioAggregateDevicePropertyMainSubDevice: prop = rawUID; break;
        case kAudioAggregateDevicePropertyComposition: prop = composition; break;
        default: return -1;
    }
    *(CFTypeRef *)out = CFBridgingRetain(prop); return noErr;
}
static OSStatus fakeCreate(CFDictionaryRef config, AudioObjectID *out) {
    ++creates;
    NSDictionary *expected = @{@"uid":@"app.crisp-local.blackhole16ch.speaker", @"name":@"Crisp Speaker",
        @"private":@NO, @"master":@"BlackHole16ch_UID", @"subdevices":@[@{@"uid":@"BlackHole16ch_UID"}]};
    assert([expected isEqual:(__bridge NSDictionary *)config]);
    if (createError) return -1;
    exists = YES; *out = 11; return noErr;
}
#define AudioObjectGetPropertyDataSize fakeSize
#define AudioObjectGetPropertyData fakeData
#define AudioHardwareCreateAggregateDevice fakeCreate
#define main aliasMain
#include "../alias.m"
#undef main

static void reset(void) {
    rawUID = @"BlackHole16ch_UID"; rawName = @"BlackHole 16ch";
    publicUID = @"app.crisp-local.blackhole16ch.speaker"; publicName = @"Crisp Speaker";
    members = @[rawUID]; composition = @{};
    transport = kAudioDeviceTransportTypeVirtual; input = output = 16;
    creates = 0; exists = createError = blockInventory = extraName = NO;
}
static unsigned cases;
static void expect(const char *verb, int result, unsigned calls) {
    const char *args[] = {"test-alias", verb, NULL};
    unsigned before = creates;
    assert(aliasMain(2, args) == result); assert(creates == before + calls); ++cases;
}
int main(void) { @autoreleasepool {
    reset(); expect("check", MissingAlias, 0); expect("ensure", Ready, 1);
    expect("ensure", Ready, 0); expect("check", Ready, 0); expect("destroy", Usage, 0);
    reset(); rawUID = @"BlackHole2ch_UID"; rawName = @"BlackHole 2ch"; input = output = 2; expect("ensure", BadCable, 0);
    reset(); rawName = @"BlackHole 2ch"; expect("ensure", BadCable, 0);
    reset(); rawUID = @"unrelated"; expect("ensure", BadCable, 0);
    reset(); transport = kAudioDeviceTransportTypeUSB; expect("ensure", BadCable, 0);
    reset(); input = 2; expect("ensure", BadCable, 0);
    reset(); output = 2; expect("ensure", BadCable, 0);
    reset(); exists = YES; members = @[rawUID, @"BlackHole2ch_UID"]; expect("ensure", Conflict, 0);
    reset(); exists = YES; publicName = @"Other"; expect("ensure", Conflict, 0);
    reset(); extraName = YES; expect("ensure", Conflict, 0);
    reset(); exists = YES; extraName = YES; expect("check", Conflict, 0);
    reset(); exists = YES; composition = @{@"taps":@[@"test-tap"]}; expect("ensure", Conflict, 0);
    reset(); exists = YES; composition = @{@"private":@YES}; expect("ensure", Conflict, 0);
    reset(); blockInventory = YES; expect("ensure", Unconfirmed, 0);
    reset(); createError = YES; expect("ensure", CreateFailed, 1);
    printf("%u offline speaker-alias cases passed. No HAL APIs linked or invoked.\n", cases);
} }
