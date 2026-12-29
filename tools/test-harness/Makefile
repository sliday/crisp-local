CC := xcrun clang
.PHONY: all clean
all: .build/audio-probe .build/test-cable .build/call-bridge
.build/audio-probe: audio-probe.m
	@mkdir -p .build
	$(CC) -O2 -fobjc-arc -Wall -Wextra -Werror $< -framework CoreAudio -framework Foundation -o $@
.build/test-cable: test-cable.m
	@mkdir -p .build
	$(CC) -O2 -fobjc-arc -Wall -Wextra -Werror $< -framework CoreAudio -framework Foundation -o $@
APP := ../../apps/CrispMenuBar/Sources
BRIDGE := call-bridge.swift $(addprefix $(APP)/,Comfort.swift AudioMonitor.swift Telemetry.swift AudioSettings.swift AudioCapture.swift AudioBridge.swift)
.build/call-bridge: $(BRIDGE)
	@mkdir -p .build
	swiftc -Onone -warnings-as-errors -parse-as-library -module-cache-path .build/module-cache $(BRIDGE) -o $@
clean:
	rm -rf .build
