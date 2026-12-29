RN := vendor/rnnoise
RNSRC := $(addprefix $(RN)/src/,denoise.c rnn.c rnn_data.c rnn_reader.c pitch.c kiss_fft.c celt_lpc.c)
RNHDR := $(wildcard $(RN)/src/*.h) $(wildcard $(RN)/include/*.h)
CC := xcrun clang
CFLAGS := -O2 -std=gnu11 -I$(RN)/include -I$(RN)/src -Isrc
.PHONY: all test clean
all: .build/live-mic
.build/dsp.a: $(RNSRC) $(RNHDR) src/bridge.c src/bridge.h
	@mkdir -p .build/obj
	@set -e; for src in $(RNSRC) src/bridge.c; do $(CC) $(CFLAGS) -c "$$src" -o ".build/obj/$$(basename "$$src" .c).o"; done
	@ar -rcs $@ .build/obj/*.o
.build/live-mic: .build/dsp.a src/main.m Info.plist
	$(CC) $(CFLAGS) -fobjc-arc -Wall -Wextra -Werror src/main.m .build/dsp.a -framework Foundation -framework CoreAudio -framework AVFoundation -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker Info.plist -o $@
.build/test: tests/dsp.c .build/dsp.a
	$(CC) $(CFLAGS) -Wall -Wextra -Werror tests/dsp.c .build/dsp.a -o $@
test: all .build/test
	.build/test
	/bin/sh tests/route.sh
clean:
	rm -rf .build

# Explicit opt-in; regular builds never unpack or link Werman.
.PHONY: werman test-werman
werman:
	/bin/sh werman/build
test-werman: werman
	test "$$(./live-mic --backend werman backend)" = Werman
	test "$$(./live-mic --backend rnnoise backend)" = RNNoise
	! ./live-mic --backend typo backend
	node tests/werman-bench.mjs
	$(CC) -O2 -std=gnu11 -Wall -Wextra -Werror -DCRISP_WERMAN -Isrc -Iwerman tests/worker.c werman/worker.c src/bridge.c -o .build/worker-test
	.build/worker-test
	B=.build/werman/live-mic /bin/sh tests/route.sh

.build/crisp-mic-alias: src/alias.m
	@mkdir -p .build
	$(CC) -O2 -fobjc-arc -Wall -Wextra -Werror $< -framework CoreAudio -framework Foundation -o $@
