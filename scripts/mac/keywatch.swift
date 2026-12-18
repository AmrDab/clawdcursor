// keywatch: a listen-only global key watcher for clawdcursor realtime's push-to-talk hotkey (macOS).
//
// Prints one line per key event on stdout, flushed:
//   ready        the tap is live (printed once)
//   d <code>     key down      (<code> is the macOS virtual key code, kVK_*)
//   u <code>     key up
// Key CODES only, never characters: it sees every keystroke system-wide and reports no text.
// Modifiers come from flagsChanged, told apart left/right by the device-dependent flag bits.
//
// Listen-only: it never blocks or alters input and does no Unicode lookup (libuiohook's per-key TIS lookup on the
// main dispatch queue is what deadlocked realtime). Exits when stdin reaches EOF (the parent died), so it is never orphaned.
// Without Input Monitoring permission the tap cannot be created: it says so on stderr and exits 1.
import Foundation
import CoreGraphics

// Device-dependent modifier bits (IOKit NX_DEVICE*KEYMASK) per modifier key code.
let modifierMasks: [Int64: UInt64] = [
    59: 0x1,       // left control
    62: 0x2000,    // right control
    56: 0x2,       // left shift
    60: 0x4,       // right shift
    55: 0x8,       // left command
    54: 0x10,      // right command
    58: 0x20,      // left option
    61: 0x40,      // right option
    57: 0x10000,   // caps lock (CGEventFlags.maskAlphaShift): down while it is on
    63: 0x800000,  // fn (CGEventFlags.maskSecondaryFn)
]

var modifierDown: [Int64: Bool] = [:]
var tapPort: CFMachPort? = nil

func emit(_ kind: String, _ code: Int64) {
    fputs("\(kind) \(code)\n", stdout)
    fflush(stdout)
}

let tapCallback: CGEventTapCallBack = { _, type, event, _ in
    switch type {
    case .tapDisabledByTimeout, .tapDisabledByUserInput:
        if let port = tapPort { CGEvent.tapEnable(tap: port, enable: true) }
    case .keyDown:
        if event.getIntegerValueField(.keyboardEventAutorepeat) == 0 {
            emit("d", event.getIntegerValueField(.keyboardEventKeycode))
        }
    case .keyUp:
        emit("u", event.getIntegerValueField(.keyboardEventKeycode))
    case .flagsChanged:
        let code = event.getIntegerValueField(.keyboardEventKeycode)
        if let mask = modifierMasks[code] {
            let isDown = (event.flags.rawValue & mask) != 0
            if modifierDown[code] != isDown {
                modifierDown[code] = isDown
                emit(isDown ? "d" : "u", code)
            }
        }
    default:
        break
    }
    return Unmanaged.passUnretained(event)
}

let wanted: CGEventMask = (CGEventMask(1) << CGEventMask(CGEventType.keyDown.rawValue))
    | (CGEventMask(1) << CGEventMask(CGEventType.keyUp.rawValue))
    | (CGEventMask(1) << CGEventMask(CGEventType.flagsChanged.rawValue))

guard let port = CGEvent.tapCreate(
    tap: .cgSessionEventTap,
    place: .headInsertEventTap,
    options: .listenOnly,
    eventsOfInterest: wanted,
    callback: tapCallback,
    userInfo: nil
) else {
    fputs("keywatch: cannot watch the keyboard: allow Input Monitoring for your terminal in System Settings > Privacy & Security, then restart it\n", stderr)
    exit(1)
}
tapPort = port

// Parent gone (stdin closed): exit, from a background thread so the run loop below never has to notice.
Thread.detachNewThread {
    let capacity = 256
    var buffer = [UInt8](repeating: 0, count: capacity)
    while true {
        let n = read(0, &buffer, capacity)
        if n == 0 { break }
        if n < 0 && errno != EINTR { break }
    }
    exit(0)
}

let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, port, 0)
CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
CGEvent.tapEnable(tap: port, enable: true)
fputs("ready\n", stdout)
fflush(stdout)
CFRunLoopRun()
