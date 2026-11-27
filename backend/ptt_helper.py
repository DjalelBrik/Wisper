import ctypes
import ctypes.wintypes as wintypes
import json
import sys
import threading

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

WH_KEYBOARD_LL = 13
WM_KEYDOWN = 0x0100
WM_KEYUP = 0x0101
WM_SYSKEYDOWN = 0x0104
WM_SYSKEYUP = 0x0105
VK_CAPITAL = 0x14
VK_CONTROL = 0x11
VK_V = 0x56
LLKHF_INJECTED = 0x00000010

INPUT_KEYBOARD = 1
KEYEVENTF_KEYUP = 0x0002
HOLD_THRESHOLD_SEC = 0.22

LRESULT = ctypes.c_ssize_t
ULONG_PTR = ctypes.c_size_t


class KBDLLHOOKSTRUCT(ctypes.Structure):
    _fields_ = [
        ("vkCode", wintypes.DWORD),
        ("scanCode", wintypes.DWORD),
        ("flags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ULONG_PTR),
    ]


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wintypes.LONG),
        ("dy", wintypes.LONG),
        ("mouseData", wintypes.DWORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ULONG_PTR),
    ]


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wintypes.WORD),
        ("wScan", wintypes.WORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ULONG_PTR),
    ]


class HARDWAREINPUT(ctypes.Structure):
    _fields_ = [
        ("uMsg", wintypes.DWORD),
        ("wParamL", wintypes.WORD),
        ("wParamH", wintypes.WORD),
    ]


class _INPUT_UNION(ctypes.Union):
    _fields_ = [
        ("mi", MOUSEINPUT),
        ("ki", KEYBDINPUT),
        ("hi", HARDWAREINPUT),
    ]


class INPUT(ctypes.Structure):
    _fields_ = [
        ("type", wintypes.DWORD),
        ("union", _INPUT_UNION),
    ]


HOOKPROC = ctypes.WINFUNCTYPE(LRESULT, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM)

user32.SetWindowsHookExW.argtypes = [ctypes.c_int, HOOKPROC, wintypes.HINSTANCE, wintypes.DWORD]
user32.SetWindowsHookExW.restype = wintypes.HHOOK

user32.CallNextHookEx.argtypes = [wintypes.HHOOK, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM]
user32.CallNextHookEx.restype = LRESULT

user32.UnhookWindowsHookEx.argtypes = [wintypes.HHOOK]
user32.UnhookWindowsHookEx.restype = wintypes.BOOL

user32.GetMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT]
user32.GetMessageW.restype = wintypes.BOOL

user32.TranslateMessage.argtypes = [ctypes.POINTER(wintypes.MSG)]
user32.TranslateMessage.restype = wintypes.BOOL

user32.DispatchMessageW.argtypes = [ctypes.POINTER(wintypes.MSG)]
user32.DispatchMessageW.restype = LRESULT

user32.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int]
user32.SendInput.restype = wintypes.UINT

kernel32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
kernel32.GetModuleHandleW.restype = wintypes.HMODULE


def emit(payload: dict) -> None:
    print(json.dumps(payload), flush=True)


def send_keys(events: list[tuple[int, int]]) -> None:
    """Simulate a sequence of keyboard events via Win32 SendInput."""
    arr = (INPUT * len(events))()
    for idx, (vk, flags) in enumerate(events):
        arr[idx].type = INPUT_KEYBOARD
        arr[idx].union.ki = KEYBDINPUT(wVk=vk, wScan=0, dwFlags=flags, time=0, dwExtraInfo=0)
    user32.SendInput(len(events), arr, ctypes.sizeof(INPUT))


def send_ctrl_v() -> None:
    send_keys([
        (VK_CONTROL, 0),
        (VK_V, 0),
        (VK_V, KEYEVENTF_KEYUP),
        (VK_CONTROL, KEYEVENTF_KEYUP),
    ])


def send_capslock_tap() -> None:
    """Replay a normal CapsLock press+release when user did a short click."""
    send_keys([
        (VK_CAPITAL, 0),
        (VK_CAPITAL, KEYEVENTF_KEYUP),
    ])


def stdin_listener() -> None:
    """Listen for commands from Electron on stdin."""
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except Exception:
            continue
        if msg.get("action") == "paste":
            send_ctrl_v()


def main() -> None:
    lock = threading.Lock()
    is_capslock_down = False
    hold_triggered = False
    press_id = 0
    hold_timer: threading.Timer | None = None

    def on_hold_threshold(expected_id: int) -> None:
        nonlocal hold_triggered
        with lock:
            if is_capslock_down and press_id == expected_id and not hold_triggered:
                hold_triggered = True
                emit({"event": "down"})

    @HOOKPROC
    def keyboard_proc(n_code: int, w_param: int, l_param: int) -> int:
        nonlocal is_capslock_down, hold_triggered, press_id, hold_timer
        if n_code >= 0:
            kb = ctypes.cast(l_param, ctypes.POINTER(KBDLLHOOKSTRUCT)).contents
            is_injected = bool(kb.flags & LLKHF_INJECTED)
            if kb.vkCode == VK_CAPITAL and not is_injected:
                if w_param in (WM_KEYDOWN, WM_SYSKEYDOWN):
                    with lock:
                        if not is_capslock_down:
                            is_capslock_down = True
                            hold_triggered = False
                            press_id += 1
                            current_id = press_id
                            if hold_timer is not None:
                                hold_timer.cancel()
                            hold_timer = threading.Timer(HOLD_THRESHOLD_SEC, on_hold_threshold, args=(current_id,))
                            hold_timer.daemon = True
                            hold_timer.start()
                    return 1
                if w_param in (WM_KEYUP, WM_SYSKEYUP):
                    should_emit_up = False
                    should_tap_capslock = False
                    with lock:
                        if hold_timer is not None:
                            hold_timer.cancel()
                            hold_timer = None
                        if is_capslock_down:
                            was_hold = hold_triggered
                            is_capslock_down = False
                            hold_triggered = False
                            if was_hold:
                                should_emit_up = True
                            else:
                                should_tap_capslock = True
                    if should_emit_up:
                        emit({"event": "up"})
                    elif should_tap_capslock:
                        threading.Thread(target=send_capslock_tap, daemon=True).start()
                    return 1
        return user32.CallNextHookEx(hook_id, n_code, w_param, l_param)

    hook_id = user32.SetWindowsHookExW(
        WH_KEYBOARD_LL,
        keyboard_proc,
        kernel32.GetModuleHandleW(None),
        0,
    )
    if not hook_id:
        err = ctypes.get_last_error()
        emit({"ready": False, "error": f"SetWindowsHookExW failed with error {err}"})
        sys.exit(1)

    threading.Thread(target=stdin_listener, daemon=True).start()
    emit({"ready": True})

    msg = wintypes.MSG()
    try:
        while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            user32.TranslateMessage(ctypes.byref(msg))
            user32.DispatchMessageW(ctypes.byref(msg))
    finally:
        user32.UnhookWindowsHookEx(hook_id)


if __name__ == "__main__":
    main()
