#pragma once
#import "process.h"
#import <CoreAudio/CoreAudio.h>
#import <Foundation/Foundation.h>
#define SOURCE_UID @"BlackHole16ch_UID"
typedef struct {
  AudioDeviceID input, output;
  unsigned inputRate, outputRate, channels;
} Endpoints;
NSArray<NSNumber *> *streamIDs(AudioDeviceID d, AudioObjectPropertyScope scope);
AudioObjectPropertyAddress addr(AudioObjectPropertySelector s,
                                AudioObjectPropertyScope scope);
const char *validate(NSString *output, Endpoints *route);
NSString *resolveAutoOutput(void);
int listing(void);
