"""Ends a live engine whose device went away or whose parent app died; Crisp.app restarts it."""
import ctypes
import os
import struct
import threading
import time

_core_audio = None


def device_alive(device: int) -> bool:
    """True while the CoreAudio device still exists (kAudioDevicePropertyDeviceIsAlive)."""
    global _core_audio
    if _core_audio is None:
        _core_audio = ctypes.CDLL("/System/Library/Frameworks/CoreAudio.framework/CoreAudio")
    address = (ctypes.c_uint32 * 3)(*struct.unpack(">2I", b"livnglob"), 0)
    value, size = ctypes.c_uint32(0), ctypes.c_uint32(4)
    error = _core_audio.AudioObjectGetPropertyData(
        ctypes.c_uint32(device), ctypes.byref(address), ctypes.c_uint32(0), None, ctypes.byref(size), ctypes.byref(value)
    )
    return error == 0 and value.value != 0


def stream_devices(in_stream, out_stream) -> list:
    """CoreAudio ids of the devices that PortAudio opened for these streams."""
    import sounddevice as sd

    lib = ctypes.CDLL(sd._libname)
    ids = []
    for stream, call in ((in_stream, lib.PaMacCore_GetStreamInputDevice), (out_stream, lib.PaMacCore_GetStreamOutputDevice)):
        call.argtypes, call.restype = [ctypes.c_void_p], ctypes.c_uint32
        ids.append(call(int(sd._ffi.cast("uintptr_t", stream._ptr))))
    return ids


class RouteGuard:
    """macOS moves a stream to the default device when its own device is unplugged. The call would
    then hear another microphone, so a background thread watches the devices themselves."""

    def __init__(self, limit: float = 3.0, clock=time.monotonic, ppid=os.getppid, devices=(), alive=device_alive, poll: float = 0.1) -> None:
        self._limit, self._clock, self._ppid = limit, clock, ppid
        self._parent = ppid()
        self._last_audio = clock()
        self._devices, self._alive, self._poll = list(devices), alive, poll
        self._lost, self._stop = threading.Event(), threading.Event()

    def __enter__(self):
        if self._devices:
            threading.Thread(target=self._watch, daemon=True).start()
        return self

    def __exit__(self, *_exc) -> None:
        self._stop.set()

    def _watch(self) -> None:
        misses = 0
        while not self._stop.wait(self._poll if misses == 0 else self._poll / 5):
            misses = 0 if all(self._alive(d) for d in self._devices) else misses + 1
            if misses == 2:  # one failed read is not proof
                self._lost.set()
                return

    def check(self, got_audio: bool):
        """Return the reason to stop, or None while the route is healthy."""
        now = self._clock()
        if self._ppid() != self._parent:
            return "Parent process ended"
        if self._lost.is_set():
            return "Audio device disconnected"
        if got_audio:
            self._last_audio = now
        elif now - self._last_audio > self._limit:
            return "Input device stopped delivering audio"
        return None
