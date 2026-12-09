#pragma once
#ifdef __cplusplus
extern "C" {
#endif
void *werman_create(void);
void werman_destroy(void *instance);
int werman_frame(void *instance, const float *src, float *dst);
unsigned werman_latency(void);
#ifdef __cplusplus
}
#endif
