#import <CoreAudio/CoreAudio.h>
#import <Foundation/Foundation.h>
#include <stddef.h>
#include <string.h>

// Deliberately distinct from the outgoing microphone cable and alias.
static NSString *const cableUID = @"BlackHole16ch_UID";
static NSString *const cableName = @"BlackHole 16ch";
static NSString *const aliasUID = @"app.crisp-local.blackhole16ch.speaker";
static NSString *const aliasName = @"Crisp Speaker";

static AudioObjectPropertyAddress addr(AudioObjectPropertySelector key, AudioObjectPropertyScope scope) {
    return (AudioObjectPropertyAddress){key, scope, kAudioObjectPropertyElementMain};
}
static id object(AudioObjectID d, AudioObjectPropertySelector key) {
    AudioObjectPropertyAddress a = addr(key, kAudioObjectPropertyScopeGlobal);
    CFTypeRef value = NULL;
    UInt32 size = sizeof(value);
    if (AudioObjectGetPropertyData(d, &a, 0, NULL, &size, &value) != noErr) return nil;
    return CFBridgingRelease(value);
}
static BOOL numberIs(AudioObjectID d, AudioObjectPropertySelector key, UInt32 expected) {
    AudioObjectPropertyAddress a = addr(key, kAudioObjectPropertyScopeGlobal);
    UInt32 n = 0, size = sizeof(n);
    return AudioObjectGetPropertyData(d, &a, 0, NULL, &size, &n) == noErr && size == sizeof(n) && n == expected;
}
static NSData *bytes(AudioObjectID d, AudioObjectPropertyAddress a) {
    UInt32 n = 0;
    if (AudioObjectGetPropertyDataSize(d, &a, 0, NULL, &n) != noErr || !n) return nil;
    NSMutableData *data = [NSMutableData dataWithLength:n];
    if (AudioObjectGetPropertyData(d, &a, 0, NULL, &n, data.mutableBytes) != noErr || n > data.length) return nil;
    data.length = n;
    return data;
}
static BOOL has16(AudioObjectID d, AudioObjectPropertyScope scope) {
    NSData *data = bytes(d, addr(kAudioDevicePropertyStreamConfiguration, scope));
    const AudioBufferList *list = data.bytes;
    size_t header = offsetof(AudioBufferList, mBuffers);
    if (data.length < header || list->mNumberBuffers > (data.length - header) / sizeof(AudioBuffer)) return NO;
    uint64_t channels = 0;
    for (UInt32 i = 0; i < list->mNumberBuffers; ++i) channels += list->mBuffers[i].mNumberChannels;
    return channels == 16;
}
static BOOL duplex16(AudioObjectID d) {
    return has16(d, kAudioObjectPropertyScopeInput) && has16(d, kAudioObjectPropertyScopeOutput);
}
static BOOL correctAlias(AudioObjectID d) {
    if (!numberIs(d, kAudioObjectPropertyClass, kAudioAggregateDeviceClassID) ||
        ![object(d, kAudioObjectPropertyName) isEqual:aliasName] ||
        ![object(d, kAudioAggregateDevicePropertyFullSubDeviceList) isEqual:@[cableUID]] ||
        ![object(d, kAudioAggregateDevicePropertyMainSubDevice) isEqual:cableUID] || !duplex16(d)) return NO;
    NSDictionary *spec = object(d, kAudioAggregateDevicePropertyComposition);
    if (![spec isKindOfClass:NSDictionary.class]) return NO;
    id privacy = spec[@kAudioAggregateDeviceIsPrivateKey], taps = spec[@"taps"];
    return (!privacy || [privacy isEqual:@NO]) && (!taps || [taps isEqual:@[]]);
}

enum { Ready = 0, BadCable = 2, Conflict = 3, MissingAlias = 4, CreateFailed = 5, Unconfirmed = 6, Usage = 64 };
// Inspect the whole public inventory, so a same-name/different-UID device
// cannot silently produce two indistinguishable choices in an application's UI.
static int inspect(void) {
    NSData *devices = bytes(kAudioObjectSystemObject, addr(kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal));
    if (!devices.length || devices.length % sizeof(AudioObjectID)) return Unconfirmed;
    const AudioObjectID *ids = devices.bytes;
    AudioObjectID cable = 0, alias = 0;
    for (NSUInteger i = 0; i < devices.length / sizeof(*ids); ++i) {
        AudioObjectID d = ids[i];
        NSString *uid = object(d, kAudioDevicePropertyDeviceUID), *name = object(d, kAudioObjectPropertyName);
        if (![uid isKindOfClass:NSString.class] || ![name isKindOfClass:NSString.class]) return Unconfirmed;
        if ([uid isEqual:cableUID]) {
            if (cable || ![name isEqual:cableName]) return BadCable;
            cable = d;
        }
        if ([uid isEqual:aliasUID]) {
            if (alias || ![name isEqual:aliasName]) return Conflict;
            alias = d;
        } else if ([name caseInsensitiveCompare:aliasName] == NSOrderedSame) return Conflict;
    }
    if (!cable || !numberIs(cable, kAudioDevicePropertyTransportType, kAudioDeviceTransportTypeVirtual) ||
        !duplex16(cable)) return BadCable;
    if (!alias) return MissingAlias;
    return correctAlias(alias) ? Ready : Conflict;
}
static int report(int status) {
    switch (status) {
        case Ready: puts("Crisp Speaker is ready. This is a 16-channel device: send stereo L/R to outputs 1/2, not another pair."); break;
        case BadCable: fputs("Requires stock BlackHole 16ch (BlackHole16ch_UID), with 16 input and output channels. No fallback to 2ch.\n", stderr); break;
        case MissingAlias: fputs("Crisp Speaker is absent. Use speaker-alias ensure to create it explicitly.\n", stderr); break;
        case Conflict: fputs("A conflicting Crisp Speaker name, UID or configuration exists. Refusing to use or modify it.\n", stderr); break;
        case Unconfirmed: fputs("Could not confirm the expected Core Audio configuration. Do not select the alias.\n", stderr); break;
    }
    return status;
}
static AudioObjectID findAlias(void) {
    NSData *devices = bytes(kAudioObjectSystemObject, addr(kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal));
    if (!devices.length || devices.length % sizeof(AudioObjectID)) return kAudioObjectUnknown;
    const AudioObjectID *ids = devices.bytes;
    for (NSUInteger i = 0; i < devices.length / sizeof(*ids); ++i) {
        NSString *uid = object(ids[i], kAudioDevicePropertyDeviceUID);
        if ([uid isKindOfClass:NSString.class] && [uid isEqual:aliasUID]) return ids[i];
    }
    return kAudioObjectUnknown;
}
int main(int argc, const char **argv) { @autoreleasepool {
    if (argc != 2 || (strcmp(argv[1], "check") && strcmp(argv[1], "ensure") && strcmp(argv[1], "remove"))) {
        fputs("Usage: speaker-alias check | ensure | remove\n", stderr); return Usage;
    }
    if (!strcmp(argv[1], "remove")) {
        AudioObjectID alias = findAlias();
        if (alias == kAudioObjectUnknown) { puts("Crisp Speaker is already absent."); return Ready; }
        if (!correctAlias(alias)) { fputs("Refusing to remove a conflicting Crisp Speaker configuration.\n", stderr); return Conflict; }
        OSStatus err = AudioHardwareDestroyAggregateDevice(alias);
        if (err != noErr) { fprintf(stderr, "Could not remove Crisp Speaker (%d).\n", (int)err); return CreateFailed; }
        puts("Removed Crisp Speaker alias.");
        return Ready;
    }
    int state = inspect();
    if (state != MissingAlias || strcmp(argv[1], "ensure")) return report(state);
    NSDictionary *spec = @{@kAudioAggregateDeviceUIDKey:aliasUID, @kAudioAggregateDeviceNameKey:aliasName,
                           @kAudioAggregateDeviceIsPrivateKey:@NO, @kAudioAggregateDeviceMainSubDeviceKey:cableUID,
                           @kAudioAggregateDeviceSubDeviceListKey:@[@{@kAudioSubDeviceUIDKey:cableUID}]};
    AudioObjectID created = kAudioObjectUnknown;
    OSStatus err = AudioHardwareCreateAggregateDevice((__bridge CFDictionaryRef)spec, &created);
    if (err != noErr) { fprintf(stderr, "Could not create Crisp Speaker (%d).\n", (int)err); return CreateFailed; }
    // HAL publishes asynchronously. Never repair, destroy, or change defaults.
    for (int i = 0; i < 40; ++i) {
        if (inspect() == Ready) return report(Ready);
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.05]];
    }
    return report(Unconfirmed);
} }
