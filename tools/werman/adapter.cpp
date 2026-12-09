// SPDX-License-Identifier: GPL-3.0-only
// Minimal browser ABI for RnNoiseCommonPlugin; one instance lives wholly in one audio render thread.
#include "common/RnNoiseCommonPlugin.h"
#include <new>
struct Filter { RnNoiseCommonPlugin plugin{1}; float in[1024]{},out[1024]{}; Filter(){plugin.init();} };
extern "C" {
Filter* crisp_new(){return new Filter();}
float* crisp_in(Filter *f){return f->in;}
float* crisp_out(Filter *f){return f->out;}
void crisp_render(Filter*f,int n,float vad,int hold,int look){if(n<1||n>1024||vad<0||vad>1||hold<0||hold>100||look<0||look>10)__builtin_trap();const float* in[]={f->in};float*out[]={f->out};f->plugin.process(in,out,n,vad,hold,look,0.f);}
int crisp_latency(int look){return RnNoiseCommonPlugin::getLatencySamples(look);}
void crisp_delete(Filter*f){delete f;}
}
