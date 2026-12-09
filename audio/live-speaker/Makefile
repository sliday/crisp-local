MIC := ../live-mic
RN := $(MIC)/vendor/rnnoise
RNSRC := $(addprefix $(RN)/src/,denoise.c rnn.c rnn_data.c rnn_reader.c pitch.c kiss_fft.c celt_lpc.c)
CC := xcrun clang
FLAGS := -O2 -std=gnu11 -I$(MIC)/src -I$(RN)/include -I$(RN)/src -Isrc
WARN := -Wall -Wextra -Werror
.PHONY: all test clean
all: .build/live-speaker
.build/dsp.a: $(RNSRC) $(wildcard $(RN)/src/*.h) $(wildcard $(RN)/include/*.h) $(MIC)/src/bridge.c $(MIC)/src/bridge.h
	@mkdir -p .build/obj
	@set -e; for src in $(RNSRC) $(MIC)/src/bridge.c; do $(CC) $(FLAGS) -c "$$src" -o ".build/obj/$$(basename "$$src" .c).o"; done
	@ar -rcs $@ .build/obj/*.o
.build/live-speaker: src/main.m src/route.m src/route.h src/process.c src/process.h Info.plist .build/dsp.a
	$(CC) $(FLAGS) $(WARN) -fobjc-arc src/main.m src/route.m src/process.c .build/dsp.a -framework Foundation -framework CoreAudio -framework AudioToolbox -framework AVFoundation -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker Info.plist -o $@
.build/test-process: tests/process.c src/process.c src/process.h .build/dsp.a
	$(CC) $(FLAGS) $(WARN) tests/process.c src/process.c .build/dsp.a -o $@
.build/test-dsp: $(MIC)/tests/dsp.c .build/dsp.a
	$(CC) $(FLAGS) $(WARN) $< .build/dsp.a -o $@
.build/test-metadata: tests/metadata.m src/route.m src/route.h src/process.h src/process.c .build/dsp.a
	$(CC) $(FLAGS) $(WARN) -fobjc-arc -DAudioObjectGetPropertyData=FakeGet -DAudioObjectGetPropertyDataSize=FakeSize tests/metadata.m src/route.m src/process.c .build/dsp.a -framework Foundation -framework CoreAudio -o $@
.build/test-callbacks: tests/callbacks.m src/main.m src/route.m src/route.h src/process.h src/process.c .build/dsp.a
	$(CC) $(FLAGS) $(WARN) -fobjc-arc tests/callbacks.m src/route.m src/process.c .build/dsp.a -framework Foundation -framework CoreAudio -framework AudioToolbox -framework AVFoundation -o $@
test: all .build/test-process .build/test-dsp .build/test-metadata .build/test-callbacks
	.build/test-callbacks
	.build/test-metadata
	.build/test-dsp
	.build/test-process
	/bin/sh tests/cli.sh
clean:
	rm -rf .build/obj .build/dsp.a .build/live-speaker .build/test-process .build/test-dsp .build/test-metadata .build/test-callbacks
