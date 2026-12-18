// keywatch: a listen-only global key watcher for clawdcursor realtime's push-to-talk hotkey (macOS).
//
// Prints one line per key event on stdout, flushed:
//   ready        the tap is live (printed once)
//   d <code>     key down      (<code> is the macOS virtual key code, kVK_*)
//   u <code>     key up
//   d * / u *    some other key went down / up: no code, so what is typed cannot be read back from the output
// Only what the hotkey needs carries a code: the modifiers (they reveal no text), Escape, and the keys the parent names on
// stdin with `watch <code>,<code>,...` (sent at start and after a rebind; none until then). `capture on` reports EVERY key
// by code, for the "Change hotkey" capture, until `capture off`.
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
let escapeCode: Int64 = 53

// Set by the parent's stdin commands. They are applied on the main queue, the thread the tap callback runs on, so no lock is needed.
var watched = Set<Int64>()
var captureAll = false

func emit(_ kind: String, _ code: Int64) {
    fputs("\(kind) \(code)\n", stdout)
    fflush(stdout)
}

// A key event of the keyDown / keyUp kind: its code only when the hotkey (or a capture) needs it.
func report(_ kind: String, _ code: Int64) {
    if captureAll || code == escapeCode || modifierMasks[code] != nil || watched.contains(code) {
        emit(kind, code)
    } else {
        fputs("\(kind) *\n", stdout)
        fflush(stdout)
    }
}

// One command line from the parent: `watch 49,53` or `capture on` / `capture off`.
func applyCommand(_ line: String) {
    let parts = line.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: " ", omittingEmptySubsequences: true)
    guard let command = parts.first else { return }
    if command == "watch" {
        var codes = Set<Int64>()
        if parts.count > 1 {
            for piece in parts[1].split(separator: ",") {
                if let code = Int64(piece) { codes.insert(code) }
            }
        }
        watched = codes
    } else if command == "capture" {
        captureAll = parts.count > 1 && parts[1] == "on"
    }
}

let tapCallback: CGEventTapCallBack = { _, type, event, _ in
    switch type {
    case .tapDisabledByTimeout, .tapDisabledByUserInput:
        if let port = tapPort { CGEvent.tapEnable(tap: port, enable: true) }
    case .keyDown:
        if event.getIntegerValueField(.keyboardEventAutorepeat) == 0 {
            report("d", event.getIntegerValueField(.keyboardEventKeycode))
        }
    case .keyUp:
        report("u", event.getIntegerValueField(.keyboardEventKeycode))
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

// Without Input Monitoring tapCreate may hand back a tap that never sees a key, so the pre-check (macOS 10.15+; it does not
// prompt) is asked too. It only warns: it may say no where the tap still works, and a working hotkey must not be switched off.
let listenAllowed = CGPreflightListenEventAccess()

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
if !listenAllowed {
    fputs("keywatch: warn: if the hotkey does nothing, allow Input Monitoring for your terminal in System Settings > Privacy & Security, then restart it\n", stderr)
}

// The parent's commands, one per line, read on a background thread and applied on the main queue. Parent gone (stdin closed):
// exit, from this thread so the run loop below never has to notice.
Thread.detachNewThread {
    let capacity = 256
    var buffer = [UInt8](repeating: 0, count: capacity)
    var pending = [UInt8]()
    while true {
        let n = read(0, &buffer, capacity)
        if n == 0 { break }
        if n < 0 {
            if errno == EINTR { continue }
            break
        }
        pending.append(contentsOf: buffer[0..<n])
        while let newline = pending.firstIndex(of: 10) {
            let line = String(decoding: pending[0..<newline], as: UTF8.self)
            pending.removeSubrange(0...newline)
            DispatchQueue.main.async { applyCommand(line) }
        }
        if pending.count > 4096 { pending.removeAll() }
    }
    exit(0)
}

let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, port, 0)
CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
CGEvent.tapEnable(tap: port, enable: true)
fputs("ready\n", stdout)
fflush(stdout)
CFRunLoopRun()
