#pragma once
#include "bridge.h"
int worker_start(Bridge *b);
void worker_stop(Bridge *b);
void worker_submit(Bridge *b, const float *in);
