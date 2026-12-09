#import <Foundation/Foundation.h>
#import <CoreAudio/CoreAudio.h>
#include <unistd.h>
static NSString *const cable=@"BlackHole2ch_UID", *const uid=@"app.crisp-local.blackhole2ch.mic", *const name=@"Crisp Microphone";
static AudioObjectPropertyAddress addr(AudioObjectPropertySelector s){return (AudioObjectPropertyAddress){s,kAudioObjectPropertyScopeGlobal,kAudioObjectPropertyElementMain};}
static id property(AudioObjectID d, AudioObjectPropertySelector s){CFTypeRef v=NULL;UInt32 n=sizeof v;AudioObjectPropertyAddress a=addr(s);if(AudioObjectGetPropertyData(d,&a,0,NULL,&n,&v)!=noErr)return nil;return CFBridgingRelease(v);}
static AudioObjectID lookup(NSString *u){CFStringRef key=(__bridge CFStringRef)u;AudioObjectID d=0;UInt32 n=sizeof d;AudioObjectPropertyAddress a=addr(kAudioHardwarePropertyTranslateUIDToDevice);return AudioObjectGetPropertyData(kAudioObjectSystemObject,&a,sizeof key,&key,&n,&d)==noErr?d:0;}
static BOOL correct(AudioObjectID d){return d && [property(d,kAudioObjectPropertyName) isEqual:name] && [property(d,kAudioAggregateDevicePropertyFullSubDeviceList) isEqual:@[cable]];}
int main(int argc,const char **argv){@autoreleasepool{
  if(argc!=2||(strcmp(argv[1],"ensure")&&strcmp(argv[1],"check")&&strcmp(argv[1],"remove")))return 64;
  if(!strcmp(argv[1],"remove")){
    AudioObjectID d=lookup(uid);
    if(!d){puts("Crisp Microphone is already absent.");return 0;}
    if(!correct(d)){fprintf(stderr,"Crisp Microphone has a different configuration. Refusing to remove it.\n");return 3;}
    OSStatus e=AudioHardwareDestroyAggregateDevice(d);if(e!=noErr){fprintf(stderr,"Could not remove Crisp Microphone (%d).\n",(int)e);return 5;}
    puts("Removed Crisp Microphone alias.");return 0;
  }
  if(![property(lookup(cable),kAudioObjectPropertyName) isEqual:@"BlackHole 2ch"]){fprintf(stderr,"Install BlackHole 2ch first. No device was created.\n");return 2;}
  AudioObjectID d=lookup(uid);
  if(d){if(!correct(d)){fprintf(stderr,"Crisp Microphone has a different configuration. Not changing or using it.\n");return 3;}puts("Crisp Microphone is ready.");return 0;}
  if(!strcmp(argv[1],"check"))return 4;
  NSDictionary *spec=@{@kAudioAggregateDeviceUIDKey:uid,@kAudioAggregateDeviceNameKey:name,@kAudioAggregateDeviceIsPrivateKey:@NO,@kAudioAggregateDeviceMainSubDeviceKey:cable,@kAudioAggregateDeviceSubDeviceListKey:@[@{@kAudioSubDeviceUIDKey:cable}]};
  OSStatus e=AudioHardwareCreateAggregateDevice((__bridge CFDictionaryRef)spec,&d);if(e!=noErr){fprintf(stderr,"Could not create Crisp Microphone (%d).\n",(int)e);return 5;}
  for(int i=0;i<40;i++){if(correct(d)){puts("Crisp Microphone is ready.");return 0;}[[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.05]];}
  fprintf(stderr,"Core Audio did not confirm the expected alias. No microphone will open.\n");return 6;
}}
