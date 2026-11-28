"""3D mice (a SpaceMouse and the like: GitHub issue 24), read from Windows' own HID driver for the desktop app.

The app's window can't ask for a HID device itself (its browser has no device chooser), so the desktop side finds a
3Dconnexion multi-axis controller, reads its reports in a thread of its own and keeps the latest: the page asks for it
(spacemouse_state) while the view is moved by it (app/js/spacemouse.js). Nothing beyond ctypes and Windows' own
hid.dll and setupapi.dll.

Reports, as the devices send them: id 1, the three translations (16-bit, little-endian; the six axes together on
some devices); id 2, the three rotations; id 3, the buttons (a bit each).
"""
import ctypes
import os
import threading
import time

VENDORS = {0x256F, 0x046D}  # 3Dconnexion; Logitech made the older ones
LOGITECH_PIDS = {0xC603, 0xC605, 0xC606, 0xC621, 0xC623, 0xC625, 0xC626, 0xC627, 0xC628, 0xC629, 0xC62B}


def parse_report(data, state):
    """One input report (its id first) into state: { t: [x, y, z], r: [x, y, z], buttons }. True when it was one."""
    if not data:
        return False
    rid, body = data[0], bytes(data[1:])

    def i16(k):
        return int.from_bytes(body[2 * k:2 * k + 2], 'little', signed=True) if len(body) >= 2 * k + 2 else 0
    if rid == 1:
        state['t'] = [i16(0), i16(1), i16(2)]
        if len(body) >= 12:
            state['r'] = [i16(3), i16(4), i16(5)]
    elif rid == 2:
        state['r'] = [i16(0), i16(1), i16(2)]
    elif rid == 3:
        state['buttons'] = int.from_bytes(body[:4].ljust(4, b'\0'), 'little')
    else:
        return False
    state['seq'] += 1
    state['at'] = time.time()
    return True


class SpaceMouse:
    """The first 3D mouse found, read in a thread: state() is its latest axes and buttons."""

    def __init__(self):
        self._state = {'t': [0, 0, 0], 'r': [0, 0, 0], 'buttons': 0, 'seq': 0, 'at': 0, 'name': None}
        self._thread = None
        self._handle = None
        self._lock = threading.Lock()

    def state(self):
        with self._lock:
            return dict(self._state)

    def start(self):
        """Found and read (once): its name, or None when there is none (or not on Windows)."""
        if self._thread and self._thread.is_alive():
            return self._state['name']
        if os.name != 'nt':
            return None
        try:
            found = find_device()
        except Exception:
            found = None
        if not found:
            return None
        handle, name, length = found
        self._handle = handle
        with self._lock:
            self._state['name'] = name
        self._thread = threading.Thread(target=self._read, args=(handle, length), daemon=True)
        self._thread.start()
        return name

    def _read(self, handle, length):
        k32 = ctypes.windll.kernel32
        buf = ctypes.create_string_buffer(max(length, 64))
        got = ctypes.c_ulong(0)
        while True:
            if not k32.ReadFile(handle, buf, length or 64, ctypes.byref(got), None):
                break  # (unplugged)
            with self._lock:
                parse_report(buf.raw[:got.value], self._state)
        with self._lock:
            self._state['name'] = None
        k32.CloseHandle(handle)


# ---- Windows' HID devices (setupapi, hid.dll)
class _GUID(ctypes.Structure):
    _fields_ = [('Data1', ctypes.c_ulong), ('Data2', ctypes.c_ushort), ('Data3', ctypes.c_ushort), ('Data4', ctypes.c_ubyte * 8)]


class _IFACE(ctypes.Structure):
    _fields_ = [('cbSize', ctypes.c_ulong), ('InterfaceClassGuid', _GUID), ('Flags', ctypes.c_ulong), ('Reserved', ctypes.c_void_p)]


class _ATTRS(ctypes.Structure):
    _fields_ = [('Size', ctypes.c_ulong), ('VendorID', ctypes.c_ushort), ('ProductID', ctypes.c_ushort), ('VersionNumber', ctypes.c_ushort)]


class _CAPS(ctypes.Structure):
    _fields_ = [('Usage', ctypes.c_ushort), ('UsagePage', ctypes.c_ushort), ('InputReportByteLength', ctypes.c_ushort),
                ('OutputReportByteLength', ctypes.c_ushort), ('FeatureReportByteLength', ctypes.c_ushort), ('Reserved', ctypes.c_ushort * 17),
                ('rest', ctypes.c_ushort * 10)]


def find_device():
    """(handle open for reading, its name, its input report length) of the first multi-axis controller of 3Dconnexion's
    (usage page 1, usage 8), or None."""
    from ctypes import wintypes as wt
    hid, setup, k32 = ctypes.windll.hid, ctypes.windll.setupapi, ctypes.windll.kernel32
    setup.SetupDiGetClassDevsW.restype = ctypes.c_void_p
    setup.SetupDiEnumDeviceInterfaces.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(_GUID), wt.DWORD, ctypes.POINTER(_IFACE)]
    setup.SetupDiGetDeviceInterfaceDetailW.argtypes = [ctypes.c_void_p, ctypes.POINTER(_IFACE), ctypes.c_void_p, wt.DWORD, ctypes.POINTER(wt.DWORD), ctypes.c_void_p]
    setup.SetupDiDestroyDeviceInfoList.argtypes = [ctypes.c_void_p]
    k32.CreateFileW.restype = ctypes.c_void_p
    k32.CreateFileW.argtypes = [wt.LPCWSTR, wt.DWORD, wt.DWORD, ctypes.c_void_p, wt.DWORD, wt.DWORD, ctypes.c_void_p]
    k32.ReadFile.argtypes = [ctypes.c_void_p, ctypes.c_void_p, wt.DWORD, ctypes.POINTER(ctypes.c_ulong), ctypes.c_void_p]
    k32.CloseHandle.argtypes = [ctypes.c_void_p]
    hid.HidD_GetAttributes.argtypes = [ctypes.c_void_p, ctypes.POINTER(_ATTRS)]
    hid.HidD_GetPreparsedData.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
    hid.HidD_FreePreparsedData.argtypes = [ctypes.c_void_p]
    hid.HidP_GetCaps.argtypes = [ctypes.c_void_p, ctypes.POINTER(_CAPS)]
    hid.HidD_GetProductString.argtypes = [ctypes.c_void_p, ctypes.c_void_p, wt.ULONG]
    guid = _GUID()
    hid.HidD_GetHidGuid(ctypes.byref(guid))
    devs = setup.SetupDiGetClassDevsW(ctypes.byref(guid), None, None, 0x12)  # DIGCF_PRESENT | DIGCF_DEVICEINTERFACE
    if not devs or devs == ctypes.c_void_p(-1).value:
        return None
    INVALID = ctypes.c_void_p(-1).value
    try:
        i = 0
        while True:
            iface = _IFACE()
            iface.cbSize = ctypes.sizeof(_IFACE)
            if not setup.SetupDiEnumDeviceInterfaces(devs, None, ctypes.byref(guid), i, ctypes.byref(iface)):
                return None
            i += 1
            need = wt.DWORD(0)
            setup.SetupDiGetDeviceInterfaceDetailW(devs, ctypes.byref(iface), None, 0, ctypes.byref(need), None)
            detail = ctypes.create_string_buffer(need.value)
            ctypes.c_ulong.from_buffer(detail).value = 8 if ctypes.sizeof(ctypes.c_void_p) == 8 else 6  # (cbSize)
            if not setup.SetupDiGetDeviceInterfaceDetailW(devs, ctypes.byref(iface), detail, need, None, None):
                continue
            path = ctypes.wstring_at(ctypes.addressof(detail) + 4)
            # (opened without access to look at it: Windows keeps its own keyboards and mice from being opened to read)
            h = k32.CreateFileW(path, 0, 0x3, None, 3, 0, None)  # no access, share read/write, OPEN_EXISTING
            if not h or h == INVALID:
                continue
            try:
                attrs = _ATTRS()
                attrs.Size = ctypes.sizeof(_ATTRS)
                if not hid.HidD_GetAttributes(h, ctypes.byref(attrs)) or attrs.VendorID not in VENDORS:
                    continue
                if attrs.VendorID == 0x046D and attrs.ProductID not in LOGITECH_PIDS:
                    continue
                pre = ctypes.c_void_p()
                caps = _CAPS()
                if hid.HidD_GetPreparsedData(h, ctypes.byref(pre)):
                    try:
                        hid.HidP_GetCaps(pre, ctypes.byref(caps))
                    finally:
                        hid.HidD_FreePreparsedData(pre)
                if (caps.UsagePage, caps.Usage) != (1, 8):
                    continue
                name = ctypes.create_unicode_buffer(128)
                hid.HidD_GetProductString(h, name, ctypes.sizeof(name))
                rd = k32.CreateFileW(path, 0x80000000, 0x3, None, 3, 0, None)  # GENERIC_READ
                if not rd or rd == INVALID:
                    continue
                return rd, name.value or '3D mouse', caps.InputReportByteLength
            finally:
                k32.CloseHandle(h)
    finally:
        setup.SetupDiDestroyDeviceInfoList(devs)
