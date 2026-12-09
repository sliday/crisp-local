.PHONY: all test clean
all: .build/crisp-audio
.build/crisp-audio: src/Capture.swift src/Devices.swift src/main.swift Info.plist
	@mkdir -p .build
	xcrun swiftc -swift-version 5 -O -framework AVFoundation -framework AudioToolbox -framework CoreAudio -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker Info.plist $(filter %.swift,$^) -o $@
test: all
	/bin/sh tests/smoke.sh
clean:
	rm -rf .build
.PHONY: test-import
test-import:
	/bin/sh tests/import.sh
