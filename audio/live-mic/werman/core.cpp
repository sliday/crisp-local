// SPDX-License-Identifier: GPL-3.0-only
// Adapter for the unmodified upstream Werman common core, not a second filter.
#include "core.h"
#include "common/RnNoiseCommonPlugin.h"
#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <memory>
namespace {
constexpr unsigned retro = 0;  // no additional lookahead; 30 ms core latency
constexpr size_t n = RnNoiseCommonPlugin::k_denoiseBlockSize;

struct WermanState {
  std::unique_ptr<RnNoiseCommonPlugin> plugin;
  bool roomFocus = false;
  float voiceRef = 0.06f;   // adaptive near-field primary speech RMS (-24 dBFS)
  float gain = 1.0f;        // smoothed frame gain
  unsigned holdFrames = 0;  // 280 ms hang time to preserve word endings
};

bool isRoomFocusEnv() {
  const char *mode = std::getenv("CRISP_MIC_MODE");
  return mode && std::strcmp(mode, "room-focus") == 0;
}
}
void *werman_create() {
  try {
    auto s = std::make_unique<WermanState>();
    s->plugin = std::make_unique<RnNoiseCommonPlugin>(1);
    s->plugin->init();
    s->roomFocus = isRoomFocusEnv();
    return s.release();
  } catch (...) { return nullptr; }
}
void werman_destroy(void *p) { delete static_cast<WermanState *>(p); }
unsigned werman_latency() { return RnNoiseCommonPlugin::getLatencySamples(retro); }
int werman_frame(void *p, const float *src, float *dst) {
  auto *s = static_cast<WermanState *>(p);
  float bounded[n];
  for (size_t i = 0; i < n; ++i)
    bounded[i] = std::isfinite(src[i]) ? std::max(-1.f, std::min(src[i], 1.f)) : 0.f;
  const float *in = bounded;
  try {
    // Run Werman's v1.22 RNNoise neural network continuously (0.0f hard gate) so
    // conversational speech on laptop or Bluetooth mics is never hard-muted to silence.
    s->plugin->process(&in, &dst, n, 0.f, 20, retro, 0.f);
  } catch (...) { return 0; }
  for (size_t i = 0; i < n; ++i) {
    if (!std::isfinite(dst[i])) return 0;
    dst[i] = std::max(-1.f, std::min(dst[i], 1.f));
  }
  if (s->roomFocus) {
    // Smooth near-field voice expander: keeps primary close-mic voice at 0 dB
    // while gently attenuating quieter distant voices across the room by up to 22 dB.
    double sq = 0.0;
    for (size_t i = 0; i < n; ++i) sq += static_cast<double>(dst[i]) * dst[i];
    const float rms = static_cast<float>(std::sqrt(sq / static_cast<double>(n)));
    if (rms > s->voiceRef) {
      s->voiceRef = std::min(0.30f, s->voiceRef + 0.08f * (rms - s->voiceRef));
    } else {
      s->voiceRef = std::max(0.045f, s->voiceRef * 0.9992f);
    }
    const float thresh = s->voiceRef * 0.28f;
    float target = 1.0f;
    if (rms >= thresh) {
      s->holdFrames = 28;  // 280 ms hang
      target = 1.0f;
    } else if (s->holdFrames > 0) {
      s->holdFrames--;
      target = 1.0f;
    } else {
      const float ratio = rms / std::max(thresh, 1e-5f);
      target = std::max(0.08f, ratio * ratio);
    }
    const float prev = s->gain;
    const float coeff = target > prev ? 0.55f : 0.14f;  // fast attack, smooth release
    const float next = prev + coeff * (target - prev);
    const float step = (next - prev) / static_cast<float>(n);
    for (size_t i = 0; i < n; ++i) {
      dst[i] *= (prev + step * static_cast<float>(i));
    }
    s->gain = next;
  }
  return 1;
}
