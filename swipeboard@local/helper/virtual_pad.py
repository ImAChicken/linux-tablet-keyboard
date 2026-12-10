"""A virtual Xbox 360 controller made with Linux uinput (no extra packages).

Needs write access to /dev/uinput — run setup-gamepad.sh once.
Games, SDL, Steam and Proton see it as a wired "Microsoft X-Box 360 pad".
"""

import fcntl
import os
import struct

# ioctl numbers from <linux/uinput.h>
UI_DEV_CREATE = 0x5501
UI_DEV_DESTROY = 0x5502
UI_SET_EVBIT = 0x40045564
UI_SET_KEYBIT = 0x40045565
UI_SET_ABSBIT = 0x40045567

EV_SYN, EV_KEY, EV_ABS = 0x00, 0x01, 0x03
SYN_REPORT = 0

# Buttons, as the kernel's xpad driver reports them
BTN = {
    "A": 0x130, "B": 0x131, "X": 0x133, "Y": 0x134,
    "LB": 0x136, "RB": 0x137, "BACK": 0x13A, "START": 0x13B,
    "GUIDE": 0x13C, "L3": 0x13D, "R3": 0x13E,
}
# Axes: code -> (min, max, fuzz, flat)
ABS = {
    0x00: (-32768, 32767, 16, 128),   # ABS_X   left stick
    0x01: (-32768, 32767, 16, 128),   # ABS_Y
    0x03: (-32768, 32767, 16, 128),   # ABS_RX  right stick
    0x04: (-32768, 32767, 16, 128),   # ABS_RY
    0x02: (0, 255, 0, 0),             # ABS_Z   left trigger
    0x05: (0, 255, 0, 0),             # ABS_RZ  right trigger
    0x10: (-1, 1, 0, 0),              # ABS_HAT0X  d-pad
    0x11: (-1, 1, 0, 0),              # ABS_HAT0Y
}

NAME = b"Microsoft X-Box 360 pad"
BUS_USB, VENDOR, PRODUCT, VERSION = 0x03, 0x045E, 0x028E, 0x0110
ABS_CNT = 64
EVENT = struct.Struct("llHHi")        # struct input_event on 64-bit Linux (24 bytes)


def user_dev_struct():
    """struct uinput_user_dev (legacy setup, works on every kernel)."""
    absmax = [0] * ABS_CNT
    absmin = [0] * ABS_CNT
    absfuzz = [0] * ABS_CNT
    absflat = [0] * ABS_CNT
    for code, (lo, hi, fuzz, flat) in ABS.items():
        absmin[code], absmax[code], absfuzz[code], absflat[code] = lo, hi, fuzz, flat
    return struct.pack(
        "80sHHHHI" + "i" * (ABS_CNT * 4),
        NAME, BUS_USB, VENDOR, PRODUCT, VERSION, 0,
        *absmax, *absmin, *absfuzz, *absflat,
    )


class VirtualPad:
    def __init__(self, path="/dev/uinput", _ioctl=fcntl.ioctl, _open=os.open, _write=os.write, _close=os.close):
        self.path = path
        self.fd = None
        self._ioctl, self._open, self._write, self._close = _ioctl, _open, _write, _close

    def open(self):
        if self.fd is not None:
            return
        fd = self._open(self.path, os.O_WRONLY | os.O_NONBLOCK)
        try:
            for ev in (EV_KEY, EV_ABS, EV_SYN):
                self._ioctl(fd, UI_SET_EVBIT, ev)
            for code in BTN.values():
                self._ioctl(fd, UI_SET_KEYBIT, code)
            for code in ABS:
                self._ioctl(fd, UI_SET_ABSBIT, code)
            self._write(fd, user_dev_struct())
            self._ioctl(fd, UI_DEV_CREATE)
        except Exception:
            self._close(fd)
            raise
        self.fd = fd

    def emit(self, events):
        """events: iterable of (type, code, value); followed by one SYN_REPORT."""
        if self.fd is None:
            return
        buf = b"".join(EVENT.pack(0, 0, t, c, v) for t, c, v in events)
        buf += EVENT.pack(0, 0, EV_SYN, SYN_REPORT, 0)
        self._write(self.fd, buf)

    def reset(self):
        """Centre sticks, release everything."""
        evs = [(EV_KEY, c, 0) for c in BTN.values()]
        evs += [(EV_ABS, c, 0) for c in ABS]
        self.emit(evs)

    def close(self):
        if self.fd is None:
            return
        try:
            self.reset()
            self._ioctl(self.fd, UI_DEV_DESTROY)
        finally:
            self._close(self.fd)
            self.fd = None


def open_error_reason(exc):
    if isinstance(exc, FileNotFoundError):
        return "missing"        # uinput module not loaded
    if isinstance(exc, PermissionError):
        return "permission"     # setup-gamepad.sh not run (or not logged in again)
    return str(exc)
