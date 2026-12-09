CC := xcrun clang
.PHONY: all clean
all: .build/audio-probe
.build/audio-probe: audio-probe.m
	@mkdir -p .build
	$(CC) -O2 -fobjc-arc -Wall -Wextra -Werror $< -framework CoreAudio -framework Foundation -o $@
clean:
	rm -rf .build
