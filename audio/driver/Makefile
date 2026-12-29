CC := xcrun clang
ARCHS ?= arm64 x86_64
FLAGS := -std=c11 -O2 -Wall -Wextra -Werror -mmacosx-version-min=12.0
FRAMEWORKS := -framework CoreAudio -framework CoreFoundation
BUNDLE := .build/CrispVirtualAudio.driver
BIN := $(BUNDLE)/Contents/MacOS/CrispVirtualAudio

.PHONY: all test
all:
	plutil -lint Info.plist
	mkdir -p $(dir $(BIN)) .build/tmp
	cp Info.plist $(BUNDLE)/Contents/
	TMPDIR="$(CURDIR)/.build/tmp" $(CC) $(FLAGS) $(addprefix -arch ,$(ARCHS)) -bundle -fvisibility=hidden CrispVirtualAudio.c $(FRAMEWORKS) -o $(BIN)
	@rmdir .build/tmp/* 2>/dev/null || true  # clang leaves an empty folder per build for two architectures
	codesign --force --deep --sign - $(BUNDLE)
	codesign --verify --strict --deep $(BUNDLE)

.build/test_driver: test_driver.c Makefile
	mkdir -p .build
	$(CC) $(FLAGS) test_driver.c $(FRAMEWORKS) -o $@

test: all .build/test_driver
	.build/test_driver "$(BIN)" "$(CURDIR)/$(BUNDLE)"
