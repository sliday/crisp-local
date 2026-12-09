#import <CoreAudio/CoreAudio.h>
#import <Foundation/Foundation.h>
#include <math.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static AudioObjectPropertyAddress addr(AudioObjectPropertySelector s,
                                       AudioObjectPropertyScope scope) {
  return (AudioObjectPropertyAddress){s, scope,
                                      kAudioObjectPropertyElementMain};
}
static BOOL getp(AudioObjectID id, AudioObjectPropertySelector sel,
                 AudioObjectPropertyScope scope, void *v, UInt32 n) {
  AudioObjectPropertyAddress a = addr(sel, scope);
  UInt32 actual = n;
  return AudioObjectGetPropertyData(id, &a, 0, NULL, &actual, v) == 0 &&
         actual == n;
}
static NSArray<NSNumber *> *ids(AudioObjectID id,
                                AudioObjectPropertySelector sel,
                                AudioObjectPropertyScope scope) {
  AudioObjectPropertyAddress a = addr(sel, scope);
  UInt32 n = 0;
  if (AudioObjectGetPropertyDataSize(id, &a, 0, NULL, &n) || !n || n % 4 ||
      n > (1 << 20))
    return @[];
  NSMutableData *d = [NSMutableData dataWithLength:n];
  if (AudioObjectGetPropertyData(id, &a, 0, NULL, &n, d.mutableBytes))
    return @[];
  UInt32 *v = d.mutableBytes;
  NSMutableArray *out = [NSMutableArray array];
  for (unsigned i = 0; i < n / 4; i++)
    [out addObject:@(v[i])];
  return out;
}
static NSString *text(AudioDeviceID id, AudioObjectPropertySelector s) {
  CFStringRef v = NULL;
  if (!getp(id, s, kAudioObjectPropertyScopeGlobal, &v, sizeof(v)) || !v)
    return @"";
  return CFBridgingRelease(v);
}
static UInt32 number(AudioDeviceID id, AudioObjectPropertySelector sel) {
  UInt32 n = 0;
  getp(id, sel, kAudioObjectPropertyScopeGlobal, &n, sizeof(n));
  return n;
}
static NSString *transportName(UInt32 t) {
  switch (t) {
  case kAudioDeviceTransportTypeBuiltIn: return @"built-in";
  case kAudioDeviceTransportTypeUSB: return @"usb";
  case kAudioDeviceTransportTypeBluetooth: return @"bluetooth";
  case kAudioDeviceTransportTypeBluetoothLE: return @"bluetooth-le";
  case kAudioDeviceTransportTypeVirtual: return @"virtual";
  case kAudioDeviceTransportTypeAggregate: return @"aggregate";
  case kAudioDeviceTransportTypeHDMI: return @"hdmi";
  case kAudioDeviceTransportTypeDisplayPort: return @"displayport";
  case kAudioDeviceTransportTypeThunderbolt: return @"thunderbolt";
  default: return @"other";
  }
}
static NSArray<NSNumber *> *allDevices(void) {
  return ids(kAudioObjectSystemObject, kAudioHardwarePropertyDevices,
             kAudioObjectPropertyScopeGlobal);
}
static AudioDeviceID findDevice(NSString *uid) {
  for (NSNumber *n in allDevices())
    if ([text(n.unsignedIntValue, kAudioDevicePropertyDeviceUID) isEqual:uid])
      return n.unsignedIntValue;
  return kAudioObjectUnknown;
}
static BOOL streamInfo(AudioDeviceID id, BOOL input, unsigned *channels,
                       double *rate) {
  NSArray *ss = ids(id, kAudioDevicePropertyStreams,
                    input ? kAudioDevicePropertyScopeInput
                          : kAudioDevicePropertyScopeOutput);
  unsigned ch = 0;
  double r = 0.0;
  for (NSNumber *s in ss) {
    AudioStreamBasicDescription fmt = {0};
    if (getp(s.unsignedIntValue, kAudioStreamPropertyVirtualFormat,
             kAudioObjectPropertyScopeGlobal, &fmt, sizeof(fmt))) {
      ch += fmt.mChannelsPerFrame;
      if (r == 0.0)
        r = fmt.mSampleRate;
    }
  }
  if (channels)
    *channels = ch;
  if (rate)
    *rate = r;
  return ch > 0;
}
static double toDb(double lin) {
  return lin > 1e-6 ? 20.0 * log10(lin) : -120.0;
}
static void printJson(id obj) {
  NSData *j = [NSJSONSerialization dataWithJSONObject:obj
                                              options:NSJSONWritingPrettyPrinted
                                                error:nil];
  fwrite(j.bytes, 1, j.length, stdout);
  fputc('\n', stdout);
}

static int cmdInventory(void) {
  AudioDeviceID defIn =
      number(kAudioObjectSystemObject, kAudioHardwarePropertyDefaultInputDevice);
  AudioDeviceID defOut =
      number(kAudioObjectSystemObject, kAudioHardwarePropertyDefaultOutputDevice);
  AudioDeviceID defSys = number(kAudioObjectSystemObject,
                                kAudioHardwarePropertyDefaultSystemOutputDevice);
  NSMutableArray *devs = [NSMutableArray array];
  BOOL hasBH2 = NO, hasBH16 = NO, hasMicAlias = NO, hasSpkAlias = NO;
  for (NSNumber *n in allDevices()) {
    AudioDeviceID id = n.unsignedIntValue;
    NSString *uid = text(id, kAudioDevicePropertyDeviceUID);
    NSString *name = text(id, kAudioObjectPropertyName);
    unsigned inCh = 0, outCh = 0;
    double inRate = 0, outRate = 0;
    streamInfo(id, YES, &inCh, &inRate);
    streamInfo(id, NO, &outCh, &outRate);
    if ([uid isEqual:@"BlackHole2ch_UID"]) hasBH2 = YES;
    if ([uid isEqual:@"BlackHole16ch_UID"]) hasBH16 = YES;
    if ([uid isEqual:@"app.crisp-local.blackhole2ch.mic"]) hasMicAlias = YES;
    if ([uid isEqual:@"app.crisp-local.blackhole16ch.speaker"]) hasSpkAlias = YES;
    [devs addObject:@{
      @"uid" : uid,
      @"name" : name,
      @"transport" : transportName(number(id, kAudioDevicePropertyTransportType)),
      @"alive" : @(number(id, kAudioDevicePropertyDeviceIsAlive) != 0),
      @"inChannels" : @(inCh),
      @"outChannels" : @(outCh),
      @"inRate" : @((unsigned)inRate),
      @"outRate" : @((unsigned)outRate),
      @"defaultInput" : @(id == defIn),
      @"defaultOutput" : @(id == defOut),
      @"defaultSystemOutput" : @(id == defSys)
    }];
  }
  printJson(@{
    @"hasBlackHole2ch" : @(hasBH2),
    @"hasBlackHole16ch" : @(hasBH16),
    @"hasCrispMicAlias" : @(hasMicAlias),
    @"hasCrispSpeakerAlias" : @(hasSpkAlias),
    @"devices" : devs
  });
  return 0;
}

typedef struct {
  float *txBuf, *rxBuf;
  size_t txLen, rxCap;
  _Atomic size_t txPos, rxPos;
  _Atomic uint64_t outCallbacks, inCallbacks, xtalkCallbacks;
  _Atomic uint32_t xtalkPeakMicro;
  double rate;
} LoopState;

static OSStatus loopOutProc(AudioDeviceID id, const AudioTimeStamp *now,
                            const AudioBufferList *in, const AudioTimeStamp *it,
                            AudioBufferList *out, const AudioTimeStamp *ot,
                            void *ctx) {
  (void)id; (void)now; (void)in; (void)it; (void)ot;
  LoopState *st = ctx;
  if (!out || !out->mNumberBuffers)
    return noErr;
  size_t pos = atomic_load_explicit(&st->txPos, memory_order_relaxed);
  size_t frames = 0;
  for (UInt32 bi = 0; bi < out->mNumberBuffers; bi++) {
    AudioBuffer *b = &out->mBuffers[bi];
    if (!b->mData || !b->mNumberChannels)
      continue;
    memset(b->mData, 0, b->mDataByteSize);
    float *dst = b->mData;
    size_t n = b->mDataByteSize / (b->mNumberChannels * sizeof(float));
    frames = n;
    if (out->mNumberBuffers == 1) {
      // Interleaved: write probe to channels 0 & 1 only, leave 2..N zero.
      unsigned ch = b->mNumberChannels;
      unsigned limit = ch < 2 ? ch : 2;
      for (size_t i = 0; i < n; i++) {
        float s = (pos + i < st->txLen) ? st->txBuf[pos + i] : 0.0f;
        for (unsigned c = 0; c < limit; c++)
          dst[i * ch + c] = s;
      }
    } else if (bi < 2) {
      // Non-interleaved: write probe to buffers 0 & 1 only.
      for (size_t i = 0; i < n; i++)
        dst[i] = (pos + i < st->txLen) ? st->txBuf[pos + i] : 0.0f;
    }
  }
  atomic_store_explicit(&st->txPos, pos + frames, memory_order_relaxed);
  atomic_fetch_add_explicit(&st->outCallbacks, 1, memory_order_relaxed);
  return noErr;
}

static OSStatus loopInProc(AudioDeviceID id, const AudioTimeStamp *now,
                           const AudioBufferList *in, const AudioTimeStamp *it,
                           AudioBufferList *out, const AudioTimeStamp *ot,
                           void *ctx) {
  (void)id; (void)now; (void)it; (void)ot;
  if (out)
    for (UInt32 i = 0; i < out->mNumberBuffers; i++)
      if (out->mBuffers[i].mData)
        memset(out->mBuffers[i].mData, 0, out->mBuffers[i].mDataByteSize);
  LoopState *st = ctx;
  if (!in || !in->mNumberBuffers)
    return noErr;
  const AudioBuffer *b = &in->mBuffers[0];
  if (!b->mData || !b->mNumberChannels)
    return noErr;
  unsigned stride = b->mNumberChannels;
  size_t n = b->mDataByteSize / (stride * sizeof(float));
  const float *src = b->mData;
  size_t pos = atomic_load_explicit(&st->rxPos, memory_order_relaxed);
  for (size_t i = 0; i < n && pos < st->rxCap; i++)
    st->rxBuf[pos++] = src[i * stride];
  atomic_store_explicit(&st->rxPos, pos, memory_order_relaxed);
  atomic_fetch_add_explicit(&st->inCallbacks, 1, memory_order_relaxed);
  return noErr;
}

static OSStatus xtalkInProc(AudioDeviceID id, const AudioTimeStamp *now,
                            const AudioBufferList *in, const AudioTimeStamp *it,
                            AudioBufferList *out, const AudioTimeStamp *ot,
                            void *ctx) {
  (void)id; (void)now; (void)it; (void)ot;
  if (out)
    for (UInt32 i = 0; i < out->mNumberBuffers; i++)
      if (out->mBuffers[i].mData)
        memset(out->mBuffers[i].mData, 0, out->mBuffers[i].mDataByteSize);
  LoopState *st = ctx;
  if (!in || !in->mNumberBuffers)
    return noErr;
  float peak = 0.0f;
  for (UInt32 bi = 0; bi < in->mNumberBuffers; bi++) {
    const AudioBuffer *b = &in->mBuffers[bi];
    if (!b->mData)
      continue;
    size_t count = b->mDataByteSize / sizeof(float);
    const float *src = b->mData;
    for (size_t i = 0; i < count; i++) {
      float v = fabsf(src[i]);
      if (v > peak)
        peak = v;
    }
  }
  uint32_t micro = (uint32_t)fmin(1000000.0f, peak * 1000000.0f);
  uint32_t cur = atomic_load_explicit(&st->xtalkPeakMicro, memory_order_relaxed);
  while (micro > cur &&
         !atomic_compare_exchange_weak_explicit(
             &st->xtalkPeakMicro, &cur, micro, memory_order_relaxed,
             memory_order_relaxed)) {
  }
  atomic_fetch_add_explicit(&st->xtalkCallbacks, 1, memory_order_relaxed);
  return noErr;
}

static int cmdBusLoopback(NSString *outUid, NSString *inUid,
                          NSString *xtalkUid, double seconds, double freq) {
  AudioDeviceID outDev = findDevice(outUid);
  AudioDeviceID inDev = findDevice(inUid);
  AudioDeviceID xtalkDev = xtalkUid ? findDevice(xtalkUid) : kAudioObjectUnknown;
  if (!outDev || !inDev || (xtalkUid && !xtalkDev)) {
    printJson(@{
      @"ok" : @NO,
      @"error" : @"Device UID not found",
      @"outFound" : @(outDev != 0),
      @"inFound" : @(inDev != 0),
      @"xtalkFound" : @(xtalkDev != 0)
    });
    return 1;
  }
  double outRate = 0, inRate = 0;
  streamInfo(outDev, NO, NULL, &outRate);
  streamInfo(inDev, YES, NULL, &inRate);
  if (outRate < 8000 || inRate < 8000 || outRate != inRate) {
    printJson(@{
      @"ok" : @NO,
      @"error" : @"Mismatched or invalid sample rates",
      @"outRate" : @(outRate),
      @"inRate" : @(inRate)
    });
    return 1;
  }
  size_t totalFrames = (size_t)(outRate * seconds);
  LoopState st = {0};
  st.txLen = totalFrames;
  st.rxCap = totalFrames + (size_t)outRate;
  st.txBuf = calloc(st.txLen, sizeof(float));
  st.rxBuf = calloc(st.rxCap, sizeof(float));
  st.rate = outRate;
  // Generate calibrated burst: 150ms silence + probe tone + 150ms silence.
  size_t lead = (size_t)(0.15 * outRate);
  size_t tail = (size_t)(0.15 * outRate);
  double txPeak = 0.0;
  for (size_t i = lead; i + tail < totalFrames; i++) {
    double t = (double)(i - lead) / outRate;
    double env = 1.0;
    if (i - lead < 480)
      env = (double)(i - lead) / 480.0;
    else if (totalFrames - tail - i < 480)
      env = (double)(totalFrames - tail - i) / 480.0;
    float s = (float)(env * 0.25 *
                      (0.7 * sin(2.0 * M_PI * freq * t) +
                       0.3 * sin(2.0 * M_PI * (freq * 2.0) * t)));
    st.txBuf[i] = s;
    if (fabs(s) > txPeak)
      txPeak = fabs(s);
  }
  AudioDeviceIOProcID pOut = NULL, pIn = NULL, pXt = NULL;
  OSStatus err = 0;
  if ((err = AudioDeviceCreateIOProcID(inDev, loopInProc, &st, &pIn)) ||
      (err = AudioDeviceCreateIOProcID(outDev, loopOutProc, &st, &pOut)) ||
      (xtalkDev &&
       (err = AudioDeviceCreateIOProcID(xtalkDev, xtalkInProc, &st, &pXt)))) {
    goto cleanup;
  }
  if ((err = AudioDeviceStart(inDev, pIn))) goto cleanup;
  if (pXt && (err = AudioDeviceStart(xtalkDev, pXt))) goto cleanup;
  if ((err = AudioDeviceStart(outDev, pOut))) goto cleanup;
  usleep((useconds_t)((seconds + 0.25) * 1e6));
cleanup:
  if (pOut) { AudioDeviceStop(outDev, pOut); AudioDeviceDestroyIOProcID(outDev, pOut); }
  if (pIn) { AudioDeviceStop(inDev, pIn); AudioDeviceDestroyIOProcID(inDev, pIn); }
  if (pXt) { AudioDeviceStop(xtalkDev, pXt); AudioDeviceDestroyIOProcID(xtalkDev, pXt); }

  size_t rxN = atomic_load(&st.rxPos);
  double rxPeak = 0.0, rxSq = 0.0;
  for (size_t i = 0; i < rxN; i++) {
    double v = st.rxBuf[i];
    if (fabs(v) > rxPeak)
      rxPeak = fabs(v);
    rxSq += v * v;
  }
  double rxRms = rxN ? sqrt(rxSq / (double)rxN) : 0.0;
  // Find best normalized correlation across lags up to 8192 samples.
  double bestCorr = 0.0;
  int bestLag = 0;
  size_t probeStart = lead + (size_t)(0.1 * outRate);
  size_t probeLen = (size_t)(0.3 * outRate);
  if (probeStart + probeLen < st.txLen && rxN > probeStart + probeLen) {
    double txEnergy = 0.0;
    for (size_t i = 0; i < probeLen; i++) {
      double x = st.txBuf[probeStart + i];
      txEnergy += x * x;
    }
    int maxLag = 8192;
    for (int lag = -2048; lag <= maxLag; lag += 4) {
      if ((long)probeStart + lag < 0 ||
          (size_t)((long)probeStart + lag) + probeLen >= rxN)
        continue;
      double dot = 0.0, rxE = 0.0;
      for (size_t i = 0; i < probeLen; i += 2) {
        double x = st.txBuf[probeStart + i];
        double y = st.rxBuf[(size_t)((long)probeStart + lag) + i];
        dot += x * y;
        rxE += y * y;
      }
      double c = (txEnergy > 0 && rxE > 0) ? dot / sqrt((txEnergy * 0.5) * rxE) : 0.0;
      if (c > bestCorr) {
        bestCorr = c;
        bestLag = lag;
      }
    }
    // Fine refine around bestLag
    int center = bestLag;
    for (int lag = center - 4; lag <= center + 4; lag++) {
      if ((long)probeStart + lag < 0 ||
          (size_t)((long)probeStart + lag) + probeLen >= rxN)
        continue;
      double dot = 0.0, rxE = 0.0;
      for (size_t i = 0; i < probeLen; i++) {
        double x = st.txBuf[probeStart + i];
        double y = st.rxBuf[(size_t)((long)probeStart + lag) + i];
        dot += x * y;
        rxE += y * y;
      }
      double c = (txEnergy > 0 && rxE > 0) ? dot / sqrt(txEnergy * rxE) : 0.0;
      if (c > bestCorr) {
        bestCorr = c;
        bestLag = lag;
      }
    }
  }
  double xtalkPeak = (double)atomic_load(&st.xtalkPeakMicro) / 1000000.0;
  BOOL signalOk = (err == 0) && rxPeak > 0.05 && bestCorr > 0.90;
  BOOL xtalkOk = !xtalkDev || xtalkPeak < 1e-5;
  NSMutableDictionary *res = [@{
    @"ok" : @(signalOk && xtalkOk),
    @"coreAudioStatus" : @((int)err),
    @"sampleRate" : @((unsigned)outRate),
    @"injectedPeakDb" : @(round(toDb(txPeak) * 10.0) / 10.0),
    @"capturedPeakDb" : @(round(toDb(rxPeak) * 10.0) / 10.0),
    @"capturedRmsDb" : @(round(toDb(rxRms) * 10.0) / 10.0),
    @"correlation" : @(round(bestCorr * 10000.0) / 10000.0),
    @"lagSamples" : @(bestLag),
    @"latencyMs" : @(round((double)bestLag * 10000.0 / outRate) / 10.0),
    @"inCallbacks" : @((unsigned long long)atomic_load(&st.inCallbacks)),
    @"outCallbacks" : @((unsigned long long)atomic_load(&st.outCallbacks))
  } mutableCopy];
  if (xtalkDev) {
    res[@"crosstalkPeakDb"] = @(round(toDb(xtalkPeak) * 10.0) / 10.0);
    res[@"crosstalkZero"] = @(xtalkOk);
    res[@"crosstalkCallbacks"] =
        @((unsigned long long)atomic_load(&st.xtalkCallbacks));
  }
  printJson(res);
  free(st.txBuf);
  free(st.rxBuf);
  return (signalOk && xtalkOk) ? 0 : 1;
}

static BOOL writeWav16(const char *path, const float *samples, size_t count,
                       unsigned sampleRate) {
  FILE *f = fopen(path, "wb");
  if (!f)
    return NO;
  uint32_t dataBytes = (uint32_t)(count * 2);
  uint32_t riffSize = 36 + dataBytes;
  uint16_t audioFmt = 1, numCh = 1, blockAlign = 2, bitsPerSample = 16;
  uint32_t fmtSize = 16, byteRate = sampleRate * 2;
  fwrite("RIFF", 1, 4, f);
  fwrite(&riffSize, 4, 1, f);
  fwrite("WAVEfmt ", 1, 8, f);
  fwrite(&fmtSize, 4, 1, f);
  fwrite(&audioFmt, 2, 1, f);
  fwrite(&numCh, 2, 1, f);
  fwrite(&sampleRate, 4, 1, f);
  fwrite(&byteRate, 4, 1, f);
  fwrite(&blockAlign, 2, 1, f);
  fwrite(&bitsPerSample, 2, 1, f);
  fwrite("data", 1, 4, f);
  fwrite(&dataBytes, 4, 1, f);
  for (size_t i = 0; i < count; i++) {
    float v = fmaxf(-1.0f, fminf(1.0f, samples[i]));
    int16_t s = (int16_t)lrintf(v * 32767.0f);
    fwrite(&s, 2, 1, f);
  }
  fclose(f);
  return YES;
}

static int cmpDouble(const void *a, const void *b) {
  double da = *(const double *)a, db = *(const double *)b;
  return (da > db) - (da < db);
}

static int cmdLiveCapture(NSString *inUid, double seconds, NSString *wavPath) {
  AudioDeviceID inDev = findDevice(inUid);
  if (!inDev) {
    printJson(@{@"ok" : @NO, @"error" : @"Input device UID not found"});
    return 1;
  }
  double inRate = 0;
  streamInfo(inDev, YES, NULL, &inRate);
  if (inRate < 8000) {
    printJson(@{@"ok" : @NO, @"error" : @"No active input stream on device"});
    return 1;
  }
  LoopState st = {0};
  st.rxCap = (size_t)(inRate * (seconds + 0.5));
  st.rxBuf = calloc(st.rxCap, sizeof(float));
  st.rate = inRate;
  AudioDeviceIOProcID pIn = NULL;
  OSStatus err = AudioDeviceCreateIOProcID(inDev, loopInProc, &st, &pIn);
  if (!err)
    err = AudioDeviceStart(inDev, pIn);
  if (!err)
    usleep((useconds_t)(seconds * 1e6));
  if (pIn) {
    AudioDeviceStop(inDev, pIn);
    AudioDeviceDestroyIOProcID(inDev, pIn);
  }
  size_t n = atomic_load(&st.rxPos);
  double peak = 0.0, sq = 0.0;
  for (size_t i = 0; i < n; i++) {
    double v = st.rxBuf[i];
    if (fabs(v) > peak)
      peak = fabs(v);
    sq += v * v;
  }
  double rms = n ? sqrt(sq / (double)n) : 0.0;
  size_t winLen = (size_t)(0.1 * inRate);
  size_t numWins = winLen ? n / winLen : 0;
  double *winDb = calloc(numWins ? numWins : 1, sizeof(double));
  unsigned activeWins = 0, zeroWins = 0;
  for (size_t w = 0; w < numWins; w++) {
    double wsq = 0.0, wpk = 0.0;
    for (size_t j = 0; j < winLen; j++) {
      double v = st.rxBuf[w * winLen + j];
      wsq += v * v;
      if (fabs(v) > wpk)
        wpk = fabs(v);
    }
    double db = toDb(sqrt(wsq / (double)winLen));
    winDb[w] = db;
    if (db > -45.0)
      activeWins++;
    if (wpk == 0.0)
      zeroWins++;
  }
  double p10 = -120.0, p90 = -120.0;
  if (numWins > 0) {
    qsort(winDb, numWins, sizeof(double), cmpDouble);
    p10 = winDb[numWins / 10];
    p90 = winDb[(numWins * 9) / 10];
  }
  BOOL saved = NO;
  if (wavPath && n > 0)
    saved = writeWav16(wavPath.UTF8String, st.rxBuf, n, (unsigned)inRate);
  printJson(@{
    @"ok" : @(err == 0 && n > 0),
    @"coreAudioStatus" : @((int)err),
    @"sampleRate" : @((unsigned)inRate),
    @"framesCaptured" : @((unsigned long long)n),
    @"inCallbacks" : @((unsigned long long)atomic_load(&st.inCallbacks)),
    @"peakDb" : @(round(toDb(peak) * 10.0) / 10.0),
    @"rmsDb" : @(round(toDb(rms) * 10.0) / 10.0),
    @"noiseFloorP10Db" : @(round(p10 * 10.0) / 10.0),
    @"activeSpeechP90Db" : @(round(p90 * 10.0) / 10.0),
    @"activeWindows" : @(activeWins),
    @"totalWindows" : @((unsigned long long)numWins),
    @"digitalZeroWindows" : @(zeroWins),
    @"wavSaved" : @(saved)
  });
  free(winDb);
  free(st.rxBuf);
  return (err == 0 && n > 0) ? 0 : 1;
}

static int cmdPlayWav(NSString *outUid, NSString *wavPath) {
  AudioDeviceID outDev = findDevice(outUid);
  if (!outDev) {
    fprintf(stderr, "Output device UID not found: %s\n", outUid.UTF8String);
    return 1;
  }
  double outRate = 0;
  streamInfo(outDev, NO, NULL, &outRate);
  if (outRate < 8000) {
    fprintf(stderr, "No active output stream on %s\n", outUid.UTF8String);
    return 1;
  }
  NSData *raw = [NSData dataWithContentsOfFile:wavPath];
  if (raw.length < 44 || memcmp(raw.bytes, "RIFF", 4) != 0) {
    fprintf(stderr, "Invalid WAV file: %s\n", wavPath.UTF8String);
    return 1;
  }
  const uint8_t *b = raw.bytes;
  uint16_t numCh = 1, bits = 16;
  uint32_t wavRate = 48000;
  const uint8_t *dataPtr = NULL;
  uint32_t dataLen = 0;
  size_t off = 12;
  while (off + 8 <= raw.length) {
    uint32_t sz = 0;
    memcpy(&sz, b + off + 4, 4);
    if (off + 8 + sz > raw.length)
      break;
    if (!memcmp(b + off, "fmt ", 4) && sz >= 16) {
      memcpy(&numCh, b + off + 10, 2);
      memcpy(&wavRate, b + off + 12, 4);
      memcpy(&bits, b + off + 22, 2);
    } else if (!memcmp(b + off, "data", 4)) {
      dataPtr = b + off + 8;
      dataLen = sz;
    }
    off += 8 + sz + (sz & 1);
  }
  if (!dataPtr || bits != 16 || numCh < 1 || wavRate < 8000) {
    fprintf(stderr, "Unsupported WAV format (need 16-bit PCM)\n");
    return 1;
  }
  size_t inFrames = dataLen / (numCh * 2);
  const int16_t *pcm = (const int16_t *)dataPtr;
  double ratio = (double)wavRate / outRate;
  size_t outFrames = (size_t)((double)inFrames / ratio) + 1;
  LoopState st = {0};
  st.txLen = outFrames;
  st.txBuf = calloc(outFrames, sizeof(float));
  for (size_t i = 0; i < outFrames; i++) {
    double srcPos = (double)i * ratio;
    size_t idx = (size_t)srcPos;
    double frac = srcPos - (double)idx;
    if (idx + 1 < inFrames) {
      float s0 = (float)pcm[idx * numCh] / 32768.0f;
      float s1 = (float)pcm[(idx + 1) * numCh] / 32768.0f;
      st.txBuf[i] = (float)(s0 + (s1 - s0) * frac);
    } else if (idx < inFrames) {
      st.txBuf[i] = (float)pcm[idx * numCh] / 32768.0f;
    }
  }
  AudioDeviceIOProcID pOut = NULL;
  OSStatus err = AudioDeviceCreateIOProcID(outDev, loopOutProc, &st, &pOut);
  if (!err)
    err = AudioDeviceStart(outDev, pOut);
  if (!err) {
    while (atomic_load(&st.txPos) < st.txLen + (size_t)(0.15 * outRate))
      usleep(25000);
  }
  if (pOut) {
    AudioDeviceStop(outDev, pOut);
    AudioDeviceDestroyIOProcID(outDev, pOut);
  }
  free(st.txBuf);
  return err == 0 ? 0 : 1;
}

int main(int argc, const char **argv) {
  @autoreleasepool {
    if (argc < 2) {
      fputs("Usage: audio-probe inventory | bus-loopback --out-uid UID --in-uid UID [--crosstalk-uid UID] [--seconds S] [--freq HZ] | live-capture --in-uid UID [--seconds S] [--wav PATH] | play-wav --out-uid UID --wav PATH\n", stderr);
      return 64;
    }
    NSString *cmd = @(argv[1]);
    if ([cmd isEqual:@"inventory"])
      return cmdInventory();
    NSString *outUid = nil, *inUid = nil, *xtalkUid = nil, *wavPath = nil;
    double seconds = 1.2, freq = 440.0;
    for (int i = 2; i + 1 < argc; i += 2) {
      NSString *k = @(argv[i]), *v = @(argv[i + 1]);
      if ([k isEqual:@"--out-uid"]) outUid = v;
      else if ([k isEqual:@"--in-uid"]) inUid = v;
      else if ([k isEqual:@"--crosstalk-uid"]) xtalkUid = v;
      else if ([k isEqual:@"--wav"]) wavPath = v;
      else if ([k isEqual:@"--seconds"]) seconds = fmax(0.3, fmin(30.0, v.doubleValue));
      else if ([k isEqual:@"--freq"]) freq = fmax(80.0, fmin(4000.0, v.doubleValue));
    }
    if ([cmd isEqual:@"bus-loopback"])
      return cmdBusLoopback(outUid, inUid, xtalkUid, seconds, freq);
    if ([cmd isEqual:@"live-capture"])
      return cmdLiveCapture(inUid, seconds, wavPath);
    if ([cmd isEqual:@"play-wav"])
      return cmdPlayWav(outUid, wavPath);
    fputs("Unknown command\n", stderr);
    return 64;
  }
}
