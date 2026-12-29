// ClawdCursor on-screen overlay for macOS (AppKit).
//
// Same contract as scripts/banner.ps1 + scripts/window-outline.ps1 on Windows and
// scripts/linux/overlay.py, driven by src/core/banner.ts. Compiled once with
// `swiftc -O` into ~/.clawdcursor/bin (like the OCR helper).
//
//   overlay pill   the top-center pill. Running: a small dotted orb, "ClawdCursor" (env CLAWD_BANNER_BRAND, when set),
//                  what the agent is doing (env CLAWD_BANNER_ACTIVITY, then
//                  "ACTIVITY <text>" lines on stdin), the time since it appeared
//                  and a Stop button; Stop or a double-click prints BANNER_STOP.
//                  Pause prints BANNER_PAUSE (the parent holds the agent); "HELD ON" on
//                  stdin turns it into Resume (BANNER_RESUME), "HELD OFF" back. The pill
//                  stays up for both. stdin also takes "HIDE <ms>". Paused (env CLAWD_BANNER_MODE=paused):
//                  a card with a blue outline, "waiting for you" (+ the app from
//                  CLAWD_BANNER_APP), the instruction from CLAWD_BANNER_MESSAGE, and
//                  Resume / Something else / End task -> prints BANNER_RESUME /
//                  BANNER_END; "Something else" opens a text field (the panel
//                  takes the keyboard only then) and Enter / Send prints
//                  BANNER_REPLY <base64 of the UTF-8 text>. Plays the
//                  "Glass" system sound when it appears (CLAWD_PAUSE_SOUND=0: off).
//                  The card: CLAWD_BANNER_CHOICES (JSON array of strings) adds a
//                  button per option, printing BANNER_CHOICE <index>;
//                  CLAWD_BANNER_INPUT (JSON {placeholder, multiline}) puts the
//                  text field on the card from the start (a click into it takes
//                  the keyboard; Esc gives it back), replacing "Something else".
//                  In a multiline field Return adds a line, Cmd+Return sends.
//                  clawdcursor realtime (the same protocol as scripts/banner.ps1, whose header is the reference): stdin
//                  "MIC idle|listening|transcribing|working|dormant" (the first one starts realtime mode) sets the orb and the
//                  text, "LEVEL <0..1>" the listening glow, "LINES <json [{t,d}]>" the thread under a hairline,
//                  "MENU <json>" the right-click menu (a native NSMenu); stdout "CHOOSE <id>" for a menu item and "LISTEN"
//                  for the play button (shown while the mic is dormant or idle, in Pause's slot). In realtime Stop prints
//                  BANNER_STOP and the pill stays up, and a double-click never stops: on a thread line or the activity
//                  text it copies that text. Test-only stdin, honoured when the process has CLAWD_BANNER_TEST=1:
//                  "MENUOPEN", "MENUPICK <id>", "TESTLISTEN", "TESTPROBE".
//   overlay outline [--color #RRGGBB]
//                  a thin border around each window the agent works in (background
//                  mode), and nothing else: no fill, nothing on the rest of the screen;
//                  clicks pass straight through it. stdin: "TARGET <handle> <pid>
//                  [<handle> <pid> ...]" names the windows (handle: a window number, or
//                  0 for the process's frontmost window; a bare "TARGET": none). Each
//                  border follows its window and sits just above it in the stacking
//                  order, so a window in front of the agent's still covers it. Also
//                  "GHOST <x> <y>": the agent's cursor (a retro pixel arrow, never the
//                  user's) drawn as a ghost cursor at that screen
//                  point (top-left origin, tip at the point) for 1.5 s; a bare "GHOST"
//                  hides it. Never moves the real cursor.
//   overlay glow   the foreground-mode indicator: a click-through amber glow along
//                  every screen's edges, pulsing. Starts hidden; stdin: "ON" / "OFF" /
//                  "HIDE <ms>". Never takes focus and is never part of a capture.
//                  Adapted from the glow proven live in PR #448.
//
// The pill's orb is a port of Thinking Orbs by Jakub Antalik (libraries.dev, github.com/Jakubantalik/Libraries.dev,
// packages/thinking-orbs), MIT License,
// Copyright (c) 2026 Jakub Antalik. The licence notice in full is at the top of scripts/banner.ps1, the Windows pill.
//
// When stdin closes (the parent is gone) the process exits.
//
// The parent kills the process to hide it. The app is an accessory (no Dock
// icon) and the pill is a non-activating panel, so neither may take focus from
// the app being driven or the field the user types in. macOS can still make a
// freshly launched process the active app (measured on macOS 26: the pill
// launch did), so whenever this app finds itself active it hands activation
// straight back to the app that was frontmost when it started.

import AppKit

func emit(_ line: String) {
    FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
}

func hexColor(_ hex: String, alpha: CGFloat = 1) -> NSColor {
    var h = hex
    if h.hasPrefix("#") { h.removeFirst() }
    let v = UInt32(h, radix: 16) ?? 0xF59E0B
    return NSColor(srgbRed: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255,
                   blue: CGFloat(v & 0xFF) / 255, alpha: alpha)
}

func option(_ name: String, _ fallback: String) -> String {
    let args = CommandLine.arguments
    if let i = args.firstIndex(of: name), i + 1 < args.count { return args[i + 1] }
    return fallback
}

/// A repeating timer that keeps firing while a menu (or any tracking loop) is open: the default run-loop mode pauses then,
/// which froze the pill's orb, roll and marquee for as long as its menu was up.
func commonTimer(_ interval: TimeInterval, _ block: @escaping (Timer) -> Void) -> Timer {
    let t = Timer(timeInterval: interval, repeats: true, block: block)
    RunLoop.main.add(t, forMode: .common)
    return t
}

func rgb(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat) -> NSColor {
    return NSColor(srgbRed: r / 255, green: g / 255, blue: b / 255, alpha: 1)
}

let blue = rgb(59, 130, 246)
let background = rgb(22, 24, 29)
let outline = rgb(58, 62, 72)
let muted = rgb(140, 146, 158)
let headerBlue = rgb(147, 180, 245)
let rowBg = rgb(34, 38, 46)
let footerBg = rgb(44, 48, 57)
let endRed = rgb(248, 113, 113)

/// "MENUOPEN", "MENUPICK", "TESTLISTEN" and "TESTPROBE" exist for the pill's own tests only: honoured when the process has
/// CLAWD_BANNER_TEST=1 (read once, here), ignored otherwise.
let testCommands = ProcessInfo.processInfo.environment["CLAWD_BANNER_TEST"] == "1"

/// A panel that never becomes key or main: clicking it leaves focus where it was. The exceptions are a press on the
/// card's text box and a click on "Something else" (takeKeyboard): then it may become key (a non-activating panel takes
/// keystrokes without activating the app).
final class PillPanel: NSPanel {
    var allowKey = false
    override var canBecomeKey: Bool { allowKey }
    override var canBecomeMain: Bool { false }

    /// The text box under a press at `point` (window coordinates), also when the press is on the field editor inside
    /// it. Nil for any other press: a button must not take the keyboard on a press it may not complete.
    func keyboardTarget(at point: NSPoint) -> NSView? {
        guard let content = contentView else { return nil }
        let local = content.superview?.convert(point, from: nil) ?? point
        var view = content.hitTest(local)
        while let v = view {
            if v is ClickToTypeField { return v }
            view = v.superview
        }
        return nil
    }

    /// AppKit makes a clicked window key here, before the view's mouseDown, and drops that if canBecomeKey is false at
    /// that moment (Mac run 2026-11-16: no focus ring, clicks ignored with the Claude app in front).
    override func sendEvent(_ event: NSEvent) {
        guard event.type == .leftMouseDown, !isKeyWindow,
              let target = keyboardTarget(at: event.locationInWindow) else {
            super.sendEvent(event)
            return
        }
        typingReply = true
        allowKey = true
        super.sendEvent(event)   // for a text field this runs the mouse tracking until mouse-up
        if !isKeyWindow { takeKeyboard(self, target) }
    }
}

/// Set while the user types an answer: focus is not handed back then.
var typingReply = false

/// Buttons in a non-key panel must act on the first click.
final class FirstClickButton: NSButton {
    var line = ""
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    /// A right-click is the pill's menu, never a press of Pause or Stop: it goes up to the pill.
    override func rightMouseDown(with event: NSEvent) { nextResponder?.rightMouseDown(with: event) }
}

/// The text box that is on the card from the start (pause_for_user's `input`): a press into it (or into its field
/// editor) makes the panel key in PillPanel.sendEvent, so the user can type; nothing else ever gives the panel the keyboard.
final class ClickToTypeField: NSTextField {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

/// Give the card the keyboard for the user's answer ("Something else", and the fallback when a press on the box did not
/// make the panel key). A non-activating panel normally becomes key without activating this app; when the app in
/// front keeps the keyboard anyway (the Claude desktop app in front, Mac run 2026-11-15: no focus ring, keys went
/// nowhere), this app is activated for the answer. Focus goes back on Send (sendReply -> giveFocusBack), Esc
/// (releaseKeyboard) or a choice.
func takeKeyboard(_ panel: PillPanel, _ field: NSView) {
    typingReply = true
    panel.allowKey = true
    panel.makeKeyAndOrderFront(nil)
    if !panel.isKeyWindow {
        // The app in front kept the keyboard: ask for activation, inside the user's click (on macOS 14+ a request the
        // system may refuse). activate() is only in the macOS 14 SDK (Swift 5.9 / Xcode 15); an older toolchain
        // (macOS 12) must still build.
        #if compiler(>=5.9)
        if #available(macOS 14.0, *) { NSApp.activate() } else { NSApp.activate(ignoringOtherApps: true) }
        #else
        NSApp.activate(ignoringOtherApps: true)
        #endif
        panel.makeKeyAndOrderFront(nil)
    }
    // A box already being edited keeps its field editor: making the box first responder again would select all of the
    // answer typed so far, and the next key would replace it.
    if (field as? NSControl)?.currentEditor() == nil { panel.makeFirstResponder(field) }
}

final class PillView: NSView {
    /// A double-click, with the view under it (nil outside every subview): what it does depends on where it landed.
    var onDoubleClick: ((NSView?) -> Void)?
    var onRightClick: ((NSEvent) -> Void)?
    var onDragged: (() -> Void)?
    var grab = NSPoint.zero   // where in the window the press landed
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        if event.clickCount == 2 {
            let local = superview?.convert(event.locationInWindow, from: nil) ?? event.locationInWindow
            onDoubleClick?(hitTest(local))
        }
        grab = event.locationInWindow
    }
    override func rightMouseDown(with event: NSEvent) { onRightClick?(event) }
    /// Dragging the body moves the pill (the Stop button is a control: it takes its own clicks and never drags).
    override func mouseDragged(with event: NSEvent) {
        guard let w = window else { return }
        let m = NSEvent.mouseLocation
        w.setFrameOrigin(NSPoint(x: m.x - grab.x, y: m.y - grab.y))
        onDragged?()
    }
}

/// The text rules of a thread line, with no view and no font: how a line too long for its slot is broken into rows, and how
/// its roll is timed. The same rules as src/core/pill-text.ts and banner.ps1's class PillText; the tests run these functions
/// against them (pill-text.system.test.ts, through the `wraptest` mode at the end of this file). `measure` gives the width of a text.
///
/// Greedy word wrap into rows that fit `width`. Row 1 leaves room for the "You:" label (labelW) and keeps the space after it.
/// A word wider than a row is broken inside, never dropped and never clipped; a word that fits a row but not beside the label
/// goes whole on row 2.
func wrapRows(_ source: String, width: CGFloat, labelW: CGFloat, measure: (String) -> CGFloat) -> [String] {
    var out: [String] = []
    let lead = source.hasPrefix(" ") ? " " : ""
    let t = String(source.drop(while: { $0 == " " }))
    let full = max(1, width)
    let first = max(1, width - labelW - (lead.isEmpty ? 0 : measure(lead)))
    var line = ""
    for word in t.split(separator: " ", omittingEmptySubsequences: false).map({ String($0) }) {
        var avail = out.isEmpty ? first : full
        let cand = line.isEmpty ? word : line + " " + word
        if measure(cand) <= avail { line = cand; continue }
        if !line.isEmpty {
            out.append(line)
            line = ""
            avail = full
        } else if out.isEmpty && labelW > 0 && measure(word) <= full {
            out.append("")   // the label alone on row 1
            avail = full
        }
        var rest = word
        while measure(rest) > avail && rest.count > 1 {
            var n = 1
            while n < rest.count - 1 && measure(String(rest.prefix(n + 1))) <= avail { n += 1 }
            out.append(String(rest.prefix(n)))
            rest = String(rest.dropFirst(n))
            avail = full
        }
        line = rest
    }
    out.append(line)
    if !out[0].isEmpty { out[0] = lead + out[0] }
    return out
}

/// Where the roll is `ms` after it began, in rows from the top: row i is held for max(1.2 s, 60 ms a character), then slides
/// up over 250 ms. It rests on the last row.
func rollPosition(_ rows: [String], ms: Double) -> CGFloat {
    var t = ms
    for i in 0..<max(0, rows.count - 1) {
        let hold = max(1200.0, 60.0 * Double(rows[i].count))
        if t < hold { return CGFloat(i) }
        t -= hold
        if t < 250 {
            let u = t / 250
            return CGFloat(Double(i) + u * u * (3 - 2 * u))
        }
        t -= 250
    }
    return CGFloat(max(0, rows.count - 1))
}

/// The fixed measure of the tests (pill-text.ts testMeasure): narrow letters 4, wide ones 10, the rest 7, each character once.
func testMeasure(_ s: String) -> CGFloat {
    var w: CGFloat = 0
    for ch in s { w += "il .,".contains(ch) ? 4 : ("WMmw".contains(ch) ? 10 : 7) }
    return w
}

/// A line of the thread under the pill's bar (realtime): 11.5 pt text in a one-line slot, as banner.ps1's ThreadLine. A line that
/// fits is drawn as is; a line that does not fit is wrapped into rows (wrapRows) and rolls up through the slot like a
/// teleprompter (each row held for its reading time, then slid up), resting on the last row. An older line is dimmed, and its
/// roll goes on to the end: no line is cut to "...", so every word is shown. A "You:" prefix is drawn in blue and rolls up
/// with the first row.
final class ThreadLineView: NSView {
    var text = "" { didSet { if text != oldValue { reset() } } }
    var dim = false { didSet { if dim != oldValue { needsDisplay = true } } }   // only the colour: the rows and the roll go on
    let font = NSFont.systemFont(ofSize: 11.5, weight: .semibold)
    var shown: [String]?   // nil until measured; one entry = the line fits, no roll
    var labelW: CGFloat = 0
    var rollStart = Date()
    var timer: Timer?
    override var isFlipped: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    deinit { timer?.invalidate() }

    /// Forget the wrapped rows and the roll: the next draw wraps again and starts from row 1.
    func reset() {
        timer?.invalidate()
        timer = nil
        shown = nil
        needsDisplay = true
    }

    override func setFrameSize(_ newSize: NSSize) {
        let changed = newSize.width != frame.width
        super.setFrameSize(newSize)
        if changed { reset() }
    }

    func width(of s: String) -> CGFloat { (s as NSString).size(withAttributes: [.font: font]).width }

    func rollPos(_ rows: [String]) -> CGFloat { rollPosition(rows, ms: Date().timeIntervalSince(rollStart) * 1000) }

    func startRoll() {
        rollStart = Date()
        timer?.invalidate()
        timer = commonTimer(1.0 / 30) { [weak self] _ in
            guard let self = self, let rows = self.shown else { self?.timer?.invalidate(); return }
            self.needsDisplay = true
            if self.rollPos(rows) >= CGFloat(rows.count - 1) { self.timer?.invalidate(); self.timer = nil }
        }
    }

    func drawText(_ s: String, in r: NSRect, color: NSColor, ellipsis: Bool) {
        let ps = NSMutableParagraphStyle()
        ps.lineBreakMode = ellipsis ? .byTruncatingTail : .byClipping
        let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color, .paragraphStyle: ps]
        let th = ceil((s as NSString).size(withAttributes: attrs).height)
        (s as NSString).draw(in: NSRect(x: r.minX, y: r.minY + (r.height - th) / 2, width: r.width, height: th), withAttributes: attrs)
    }

    override func draw(_ dirtyRect: NSRect) {
        NSBezierPath(rect: bounds).addClip()
        let main = dim ? rgb(124, 135, 155) : rgb(241, 245, 255)
        var t = text
        let hasLabel = t.hasPrefix("You:")
        if hasLabel { t = String(t.dropFirst(4)) }
        if shown == nil {
            labelW = hasLabel ? ceil(width(of: "You:")) : 0
            if bounds.width <= 0 || width(of: t) + labelW <= bounds.width {
                shown = [t]
            } else {
                shown = wrapRows(t, width: bounds.width, labelW: labelW, measure: { self.width(of: $0) })
                startRoll()
            }
        }
        guard let rows = shown else { return }
        let one = rows.count == 1
        let pos = one ? 0 : rollPos(rows)
        let h = bounds.height
        for (i, row) in rows.enumerated() {
            let y = ((CGFloat(i) - pos) * h).rounded()
            if y <= -h || y >= h { continue }
            // The blue label belongs to row 1 and rolls up with it.
            if i == 0 && hasLabel {
                drawText("You:", in: NSRect(x: 0, y: y, width: min(labelW, bounds.width), height: h), color: rgb(137, 182, 255), ellipsis: true)
            }
            let x = i == 0 ? labelW : 0
            if x < bounds.width { drawText(row, in: NSRect(x: x, y: y, width: bounds.width - x, height: h), color: main, ellipsis: one) }
        }
    }
}

/// The right-click menu's header, as banner.ps1's: the mark, the title, and the state with a dot (green ok, amber warn, blue busy).
/// Colours follow the menu's appearance (light or dark), because the rows under it are the system's.
final class MenuHeaderView: NSView {
    let title: String
    let state: String
    let kind: String
    override var isFlipped: Bool { true }

    init(title: String, state: String, kind: String) {
        self.title = title
        self.state = state
        self.kind = kind
        super.init(frame: NSRect(x: 0, y: 0, width: 260, height: 50))
    }
    required init?(coder: NSCoder) { fatalError("not used") }

    override func draw(_ dirtyRect: NSRect) {
        let mx: CGFloat = 14, my: CGFloat = 11, ms: CGFloat = 28
        NSColor(srgbRed: 137 / 255, green: 182 / 255, blue: 255 / 255, alpha: 40 / 255).setFill()
        NSBezierPath(roundedRect: NSRect(x: mx, y: my, width: ms, height: ms), xRadius: 8, yRadius: 8).fill()
        let u = ms / 28
        let arrow = NSBezierPath()
        let pts: [(CGFloat, CGFloat)] = [(9, 6), (9, 21), (13.5, 17), (17, 24), (20, 22.5), (16.5, 16), (22, 15.5)]
        for (i, p) in pts.enumerated() {
            let pt = NSPoint(x: mx + p.0 * u, y: my + p.1 * u)
            if i == 0 { arrow.move(to: pt) } else { arrow.line(to: pt) }
        }
        arrow.close()
        blue.setFill()
        arrow.fill()
        let tx = mx + ms + 10
        let titleAttrs: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 13, weight: .bold), .foregroundColor: NSColor.labelColor]
        (title as NSString).draw(in: NSRect(x: tx, y: 9, width: bounds.width - tx - 12, height: 18), withAttributes: titleAttrs)
        let dot: NSColor = kind == "ok" ? rgb(22, 183, 125) : kind == "warn" ? rgb(245, 158, 11) : rgb(48, 140, 255)
        dot.setFill()
        NSBezierPath(ovalIn: NSRect(x: tx, y: 31.5, width: 7, height: 7)).fill()
        let stateAttrs: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 11.5), .foregroundColor: NSColor.secondaryLabelColor]
        (state as NSString).draw(in: NSRect(x: tx + 13, y: 28, width: bounds.width - tx - 25, height: 16), withAttributes: stateAttrs)
    }
}

/// A menu or pill text from the session: line breaks become spaces, and it is cut to `max` characters.
func limitText(_ s: String, _ max: Int) -> String {
    let t = s.replacingOccurrences(of: "[\r\n]+", with: " ", options: .regularExpression)
    return t.count > max ? String(t.prefix(max)) : t
}

func label(_ text: String, size: CGFloat, color: NSColor, bold: Bool = false, semibold: Bool = false) -> NSTextField {
    let l = NSTextField(labelWithString: text)
    if bold {
        l.font = NSFont.boldSystemFont(ofSize: size)
    } else if semibold {
        l.font = NSFont.systemFont(ofSize: size, weight: .semibold)
    } else {
        l.font = NSFont.systemFont(ofSize: size)
    }
    l.textColor = color
    l.backgroundColor = .clear
    l.isBezeled = false
    l.isEditable = false
    l.isSelectable = false
    return l
}

/// The app the user was last in (frontmost at start, then kept current as they
/// switch apps while the overlay is up): focus goes back there.
var previousApp: NSRunningApplication? = NSWorkspace.shared.frontmostApplication.flatMap { isOverlay($0) ? nil : $0 }

/// This process, or the other overlay process (the pill and the outline are this same binary, run twice). The other one
/// is never the user's app: activating it leaves no window that can take keys.
func isOverlay(_ app: NSRunningApplication) -> Bool {
    if app.processIdentifier == ProcessInfo.processInfo.processIdentifier { return true }
    guard let mine = Bundle.main.executableURL, let theirs = app.executableURL else { return false }
    return mine.resolvingSymlinksInPath() == theirs.resolvingSymlinksInPath()
}

/// Cooperative activation (macOS 14): yield, then activate, which is honoured while this app is active; deactivating
/// first gave that up. Refused anyway: this app still steps down, so it is never left active with nothing to type in.
/// yieldActivation(to:) is macOS 14 SDK, so it stays inside the compiler check (app.activate() is activate(options:)
/// with its default, in every SDK).
func handBack(to app: NSRunningApplication) {
    #if compiler(>=5.9)
    if #available(macOS 14.0, *) {
        NSApp.yieldActivation(to: app)
        if !app.activate() { NSApp.deactivate() }
        return
    }
    #endif
    NSApp.deactivate()
    app.activate(options: [])
}

func giveFocusBack() {
    guard !typingReply, NSApp.isActive else { return }
    guard let prev = previousApp, !prev.isTerminated, !isOverlay(prev) else { NSApp.deactivate(); return }
    handBack(to: prev)
}

/// Thinking Orbs' default state, "working", at its 20 pt size: particles running on tilted orbits around a slowly
/// turning dotted sphere, in amber ink (the library's tint) on the dark pill. The numbers are the library's (spec/orbs-spec.json,
/// src/engine/orbits.ts and core.ts); the Windows pill (scripts/banner.ps1, class Orb) lists them.
final class OrbView: NSView {
    let started = Date()
    var redraw: Timer?
    override var isFlipped: Bool { true }   // y grows downward, as on the canvas the numbers are for

    /// The library's state, as on Windows (banner.ps1 class Orb): "working" (the orbits, amber), "paused" (the library's
    /// `paused`: the frame stops where it was, in the pill's grey), "listening" (mode wave, lattice.ts frameWave, in the
    /// pause's blue: the agent waits for the user). "ORB <state>" on the pill's stdin sets it.
    /// clawdcursor realtime adds two more of the library's states, as on Windows (banner.ps1 OrbEngine): "searching" (the globe:
    /// transcribing) and "breathing" (the ring: idle and dormant). Listening there is the wave with a soft blue glow behind it
    /// that follows the microphone's level (`glow`, `level`), and every realtime state but working is drawn in light grey ink
    /// (`realtime`) so it reads on the glow; `strength` dims it (dormant).
    var state = "working" {
        didSet {
            if state == oldValue { return }
            if state == "paused" { frozen = clock(oldValue) }
            if redraw != nil { schedule() }
            needsDisplay = true
        }
    }
    var frozen = 0.6
    var realtime = false
    var strength = 1.0 { didSet { needsDisplay = true } }
    var glow = false
    var level = 0.0 { didSet { level = min(1, max(0, level)) } }
    var glowNow = 0.0
    func clock(_ s: String) -> Double {
        let speed = s == "listening" ? 3.998 : s == "searching" ? 2.665 : s == "breathing" ? 3.78 : 3.9   // the library's per-state speeds
        return redraw == nil ? 0.6 : Date().timeIntervalSince(started) * speed
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        redraw?.invalidate()
        redraw = nil
        // With Reduce Motion on: the one still frame (t = .6).
        if window == nil || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion { return }
        schedule()
    }

    /// About 10 frames a second, as on Windows (#414: 30 cost 3.7% of a core); a particle moves two or three points a frame.
    /// The breathing ring (idle and dormant, most of a realtime session) needs only about 4.
    func schedule() {
        redraw?.invalidate()
        redraw = commonTimer(state == "breathing" ? 0.25 : 0.1) { [weak self] _ in
            guard let self = self else { return }
            // The glow eases toward 0.15 + 0.45 x level while the mic listens, and back to nothing.
            let target = self.glow ? 0.15 + 0.45 * self.level : 0
            self.glowNow += (target - self.glowNow) * 0.4
            self.needsDisplay = true
        }
    }

    /// Deterministic hash in [0, 1) (core.ts hashD).
    func hash(_ a: Double, _ b: Double) -> Double {
        let h = sin(a * 12.9898 + b * 78.233) * 43758.5453
        return h - floor(h)
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        let box = 20.0, sized = 2.4
        let t = state == "paused" ? frozen : clock(state)
        let centre = box / 2, radius = centre * 0.82, scale = pow(box / 300, 0.6)
        // The running pill's orb view is larger than its 20 pt orb (the glow needs room): the orb sits in the middle.
        let pad = (min(bounds.width, bounds.height) - CGFloat(box)) / 2
        // Behind the orb, while the mic listens: a soft blue radial glow, 0.15 + 0.45 x level, fading linearly to the edge.
        let target = glow ? 0.15 + 0.45 * level : 0
        let gl = redraw == nil ? target : glowNow
        if gl > 0.01 {
            let mid = CGPoint(x: bounds.midX, y: bounds.midY)
            let glowColor = NSColor(srgbRed: 48 / 255, green: 140 / 255, blue: 255 / 255, alpha: CGFloat(min(1, gl)))
            let colors = [glowColor.cgColor, glowColor.withAlphaComponent(0).cgColor] as CFArray
            if let g = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 1]) {
                ctx.drawRadialGradient(g, startCenter: mid, startRadius: 0, endCenter: mid,
                                       endRadius: min(bounds.width, bounds.height) / 2, options: [])
            }
        }
        ctx.translateBy(x: pad, y: pad)
        var dots: [(x: Double, y: Double, z: Double, r: Double, ink: Double, alpha: Double)] = []
        // The shared spin + tilt + orthographic projection (core.ts makeProj), for the two realtime states below.
        func project(_ yaw: Double, _ tilt: Double, _ sc: Double, _ x: Double, _ y: Double, _ z: Double) -> (x: Double, y: Double, z: Double) {
            let st = sin(tilt), ct = cos(tilt), sy = sin(yaw), cy = cos(yaw)
            let x1 = x * cy + z * sy, z1 = -x * sy + z * cy, y1 = y * ct - z1 * st, z2 = y * st + z1 * ct
            return (centre + x1 * sc, centre - y1 * sc, z2)
        }
        if state == "searching" {
            // globe (lattice.ts): latRings 6, lonDensity 14, rBase 1.05, rDepth 2.975, rBoost 1, ink .62 - .54 depth, scanMul 4.335, dimBase .45
            let spin = 0.5, tilt = 0.4 + 0.06 * sin(t * 0.35)
            let scan = t * (spin + (1.7 - spin) * 4.335)
            for li in 0...6 {
                let lat = -Double.pi / 2 + Double(li) / 6 * Double.pi, cl = cos(lat), sl = sin(lat)
                let lons = max(1, Int((abs(cl) * 14).rounded()))
                for lj in 0..<lons {
                    let lon = Double(lj) / Double(lons) * 2 * Double.pi
                    let p = project(t * spin, tilt, radius, cl * cos(lon), sl, cl * sin(lon))
                    let depth = (p.z + 1) / 2, a = lon + t * spin - scan
                    let d = atan2(sin(a), cos(a))
                    let boost = exp(-(d * d) / 0.18) * max(0, p.z)
                    dots.append((x: p.x, y: p.y, z: p.z, r: max(0.3, (1.05 + 2.975 * depth + boost) * scale),
                                 ink: 0.62 - 0.54 * depth, alpha: 0.45 + 0.55 * min(1, boost)))
                }
            }
        }
        if state == "breathing" {
            // ring (ribbon.ts faceOn): 8 lanes (2 x bandMul 3.968), 15 segments, rBase 1.7842, rDepth 2.7574, wobMul .565, no spin
            let ring = centre * 0.78, camTilt = 0.3, wobMul = 0.565
            let ta = -camTilt
            let vy = cos(ta), vz = sin(ta)   // the ring's plane: u = (1, 0, 0), v = (0, vy, vz), normal = u x v
            let ny = -vz, nz = vy
            let baseR = ring / (1 + 0.85 * (0.23 * wobMul))
            let lanes = 8, segs = 15
            for w in 0..<lanes {
                let half = Double(lanes - 1) / 2
                let laneOff = (Double(w) - half) * 0.075, edge = abs(Double(w) - half) / max(1, half)
                for k in 0..<segs {
                    let a = Double(k) / Double(segs) * 2 * Double.pi
                    let wob = (0.16 * sin(a * 3 - t * 1.7 + Double(w) * 0.22) + 0.07 * sin(a * 5 + t * 1.1)) * wobMul
                    let x = cos(a), y = vy * sin(a) + ny * laneOff, z = vz * sin(a) + nz * laneOff
                    let l = (x * x + y * y + z * z).squareRoot(), rr = baseR * (1 + wob)
                    let p = project(0, camTilt, 1, x / l * rr, y / l * rr, z / l * rr)
                    let depth = (p.z / ring + 1) / 2
                    dots.append((x: p.x, y: p.y, z: p.z, r: max(0.3, (1.7842 + 2.7574 * depth) * (1 - 0.25 * edge) * scale),
                                 ink: 0.52 - 0.44 * depth + 0.18 * edge, alpha: 0.4 + 0.6 * depth))
                }
            }
        }
        if state == "listening" {
            // At 20 px: rings 15 and lonDensity 40 x sqrt(.105) = 5 and 13, radii x 1.6; turning .18 t, tilted .38.
            let r0 = centre * 0.874
            let yaw = t * 0.18, st = sin(0.38), ct = cos(0.38), sy = sin(yaw), cy = cos(yaw)
            for ri in 0...5 {
                let lat = -Double.pi / 2 + Double(ri) / 5 * Double.pi, cl = cos(lat), sl = sin(lat)
                let w = 0.62 * sin(t * 2.1 - Double(ri) * 0.52) + 0.38 * sin(t * 1.27 + Double(ri) * 0.83)   // two tempi
                let rr = r0 * (0.88 + 0.105 * w), crest = max(0, w)
                let lons = max(1, Int((abs(cl) * 13).rounded()))
                for lj in 0..<lons {
                    let lon = Double(lj) / Double(lons) * 2 * Double.pi
                    let x = cl * cos(lon) * rr, y = sl * rr, z = cl * sin(lon) * rr
                    let x1 = x * cy + z * sy, z1 = -x * sy + z * cy, y1 = y * ct - z1 * st, z2 = y * st + z1 * ct
                    let depth = (z2 / r0 + 1) / 2
                    dots.append((x: centre + x1, y: centre - y1, z: z2,
                                 r: max(0.3, (0.6 + 1.7 * depth) * 1.6 * (1 + 0.4 * crest) * scale),
                                 ink: 0.66 - 0.56 * depth - 0.1 * crest, alpha: 1))
                }
            }
        }
        // The shared spin and tilt (core.ts makeProj).
        let yaw = t * 0.12, st = sin(0.3), ct = cos(0.3), sy = sin(yaw), cy = cos(yaw)
        for orbit in 0..<((state == "working" || state == "paused") ? 3 : 0) {
            let h1 = hash(Double(orbit), 1.7), h2 = hash(Double(orbit), 5.2), h3 = hash(Double(orbit), 8.9)
            let ro = radius * (0.45 + 0.52 * h1), th = h1 * 2 * Double.pi, phi = acos(2 * h2 - 1)
            // The orbit's plane: u and v at right angles to its normal.
            let nx = sin(phi) * cos(th), ny = cos(phi), nz = sin(phi) * sin(th)
            var ux = -ny, uy = nx
            let ul = max(1e-6, (ux * ux + uy * uy).squareRoot())
            ux /= ul
            uy /= ul
            let vx = -nz * uy, vy = nz * ux, vz = nx * uy - ny * ux
            let turn = (0.25 + 0.55 * h3) * (h3 > 0.5 ? 1 : -1)
            for k in 0..<13 {
                let ghost = k < 10   // ten dots along the path, then three particles
                let a = ghost ? Double(k) * 2 * Double.pi / 10 : t * turn + Double(k - 10) * 2 * Double.pi / 3 + h2 * 6
                let x = (ux * cos(a) + vx * sin(a)) * ro, y = (uy * cos(a) + vy * sin(a)) * ro, z = vz * sin(a) * ro
                let x1 = x * cy + z * sy, z1 = -x * sy + z * cy, y1 = y * ct - z1 * st, z2 = y * st + z1 * ct
                let depth = (z2 / ro + 1) / 2
                dots.append((x: centre + x1, y: centre - y1, z: z2,
                             r: max(0.3, (ghost ? 0.9 * sized : (1.2 + 1.6 * depth) * sized) * scale),
                             ink: ghost ? 0.72 : 0.3 - 0.22 * depth,
                             alpha: ghost ? 0.5 * (0.4 + 0.6 * depth) : 1))
            }
        }
        // Far to near; on a dark ground the tint fades toward black with the ink (core.ts inkColor). The state's tint:
        // amber at work, the pill's grey when paused, the pause's blue when it waits for the user; in realtime every other state is light grey.
        let tint: (r: CGFloat, g: CGFloat, b: CGFloat) = state == "paused" ? (140, 146, 158) : state == "working" ? (245, 158, 11)
            : state == "listening" && !realtime ? (59, 130, 246) : (232, 236, 245)
        for d in dots.sorted(by: { $0.z < $1.z }) {
            let ink = CGFloat(1 - min(1, max(0, d.ink)))
            ctx.setFillColor(red: tint.r / 255 * ink, green: tint.g / 255 * ink, blue: tint.b / 255 * ink, alpha: CGFloat(d.alpha * strength))
            ctx.fillEllipse(in: CGRect(x: d.x - d.r, y: d.y - d.r, width: 2 * d.r, height: 2 * d.r))
        }
    }
}

// The agent's ghost cursor: a retro pixel arrow, so it never looks like the user's cursor. One grid shared with the
// Windows drawer (scripts/agent-cursor.json: K rim, B body; the tip is the hotspot, 0,0).
// AGENT-CURSOR-BEGIN
let agentCursor: [String] = [
    "K..........",
    "KK.........",
    "KBK........",
    "KBBK.......",
    "KBBBK......",
    "KBBBBK.....",
    "KBBBBBK....",
    "KBBBBBBK...",
    "KBBBBBBBK..",
    "KBBBBBBBBK.",
    "KBBBBBKKKKK",
    "KBBKBBK....",
    "KBK.KBBK...",
    "KK..KBBK...",
    "K....KBBK..",
    ".....KBBK..",
    "......KK...",
]
// AGENT-CURSOR-END

/// The agent cursor as crisp filled squares (no interpolation). `cell` is points per grid square.
final class CursorView: NSView {
    let cell: CGFloat
    override var isFlipped: Bool { true }   // row 0 is the top, the tip (0,0) the top-left corner

    init(cell: CGFloat) {
        self.cell = cell
        super.init(frame: NSRect(x: 0, y: 0, width: CGFloat(agentCursor[0].count) * cell, height: CGFloat(agentCursor.count) * cell))
    }
    required init?(coder: NSCoder) { fatalError("not used") }

    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        ctx.setShouldAntialias(false)   // squares on the pixel grid, no soft edges
        for (r, row) in agentCursor.enumerated() {
            for (c, ch) in row.enumerated() where ch != "." {
                ctx.setFillColor((ch == "K" ? hexColor("#C9DDF2") : hexColor("#1B2232")).cgColor)
                ctx.fill(CGRect(x: CGFloat(c) * cell, y: CGFloat(r) * cell, width: cell, height: cell))
            }
        }
    }
}

final class Overlay: NSObject, NSApplicationDelegate, NSTextFieldDelegate, NSMenuDelegate {
    let mode: String
    init(mode: String) { self.mode = mode }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if mode == "pill" { pill() } else if mode == "glow" { glow() } else { windowOutline() }
        giveFocusBack()
        // Activation can also land a moment after launch.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { giveFocusBack() }
        NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification,
                                               object: nil, queue: .main) { _ in giveFocusBack() }
        // Follow the user: if they switch apps while the pill is up (to sign in,
        // say), that app — not the launch-time one — is where focus goes back.
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification,
                                                          object: nil, queue: .main) { note in
            if let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
               !isOverlay(app) {
                previousApp = app
            }
        }
    }

    var windows: [NSWindow] = []
    var timer: Timer?
    var chime: NSSound?   // held so the sound isn't released mid-play

    @objc func answer(_ sender: FirstClickButton) {
        // Text in the card's box goes with Resume or a choice, not into the bin: Resume -> the text, a choice -> "<choice>: <text>".
        let typed = (replyField?.stringValue ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !typed.isEmpty && (sender.line == "BANNER_RESUME" || sender.line.hasPrefix("BANNER_CHOICE ")) {
            let text = sender.line == "BANNER_RESUME" ? typed : sender.title + ": " + typed
            emit("BANNER_REPLY " + Data(text.utf8).base64EncodedString())
        } else {
            emit(sender.line)
        }
        NSApp.terminate(nil)
    }

    /// The running pill's Pause / Resume: one line on stdout, and the pill stays (the parent answers HELD ON / HELD OFF).
    @objc func holdClicked(_ sender: FirstClickButton) {
        emit(sender.line)
    }

    /// Stop. Realtime (after the first MIC line): the work stops and the pill stays, because it is realtime's interface.
    /// Otherwise Stop closes the pill: the kill switch.
    @objc func stopClicked(_ sender: FirstClickButton) {
        emit("BANNER_STOP")
        if mic == nil { NSApp.terminate(nil) }
    }

    /// The play button: asks the session to listen now, the same as saying the wake word. It prints LISTEN and nothing else.
    @objc func listenClicked(_ sender: Any?) {
        emit("LISTEN")
    }

    /// A flat rounded button; a click prints `line` (see answer) unless the caller changes the action.
    func makeButton(_ text: String, _ line: String, frame: NSRect, color: NSColor, textColor: NSColor = .white,
                    fontSize: CGFloat = 13, semibold: Bool = true, radius: CGFloat = 8, left: Bool = false) -> FirstClickButton {
        let b = FirstClickButton(frame: frame)
        b.title = text
        b.line = line
        b.isBordered = false
        b.wantsLayer = true
        b.layer?.backgroundColor = color.cgColor
        b.layer?.cornerRadius = radius
        let weight: NSFont.Weight = semibold ? .semibold : .regular
        var attrs: [NSAttributedString.Key: Any] = [
            .foregroundColor: textColor,
            .font: NSFont.systemFont(ofSize: fontSize, weight: weight)]
        if left {
            let ps = NSMutableParagraphStyle()
            ps.alignment = .left
            ps.firstLineHeadIndent = 10
            ps.lineBreakMode = .byTruncatingTail
            attrs[.paragraphStyle] = ps
            b.alignment = .left
        }
        b.attributedTitle = NSAttributedString(string: text, attributes: attrs)
        b.target = self
        b.action = #selector(answer(_:))
        return b
    }

    /// The running pill's orb (#392), in place of the blinking dot: Thinking Orbs' "working" state (OrbView). Its view is 34 pt
    /// square, the 20 pt orb in the middle: realtime's listening glow needs the room (layoutRunning lays the row out as if it were 20).
    func makeOrb() -> NSView {
        return OrbView(frame: NSRect(x: 0, y: 0, width: 34, height: 34))
    }

    // The running pill: [orb] ClawdCursor  <activity>  m:ss  [Pause] [Stop]
    var runDot: NSView?
    var userMoved = false   // the user dragged the pill: layoutRunning keeps it where it was dropped
    var runActivity: NSTextField?
    var runTrack: NSView?               // the activity's window: as wide as "running in background", the text runs through it
    var marqueeWidth: CGFloat = 0
    var marqueeLoop: CGFloat = 0        // points from one copy of the text to the next; 0: it fits and stands still
    var marqueeStill = Date()           // a new text stands still a moment before it runs
    var marqueeTimer: Timer?
    var runClock: NSTextField?
    var runBrand: NSTextField?
    var runStop: NSButton?
    var runHold: FirstClickButton?
    var runStart = Date()

    // clawdcursor realtime (MIC / LEVEL / LINES / MENU on stdin). Until the first MIC line (`mic` is nil) the pill is the plain
    // running one: the orb at work, the clock, Pause and Stop.
    var mic: String?
    var workText = ""                    // what the agent is doing, shown while the mic state is "working"
    var actText = ""                     // what the activity label shows now (the double-click copies it)
    var runListen: FirstClickButton?     // the play button: in Pause's slot while the mic is dormant or idle
    var runBar: NSView?                  // the row (orb ... Stop), kept at the top of the pill when the thread makes it taller
    var runHair: NSView?                 // the 1 px line between the row and the thread
    var threadRows: [ThreadLineView] = []
    var marqueeDefault: CGFloat = 0      // the window as wide as "running in background"...
    var marqueeDormant: CGFloat = 0      // ...and as wide as the dormant text
    let dormantText = "Dormant \u{00B7} say 'hey realtime'"
    var menuData: (title: String, state: String, kind: String, items: [[String: Any]])?
    var pillMenu: NSMenu?
    var menuOpen = false

    /// Lays the row out left to right, sizes the pill to it and puts it back at the top centre.
    func layoutRunning() {
        guard let panel = pillPanel, let dot = runDot, let brand = runBrand, let act = runActivity, let track = runTrack,
              let clock = runClock, let hold = runHold, let stop = runStop, let listen = runListen, let bar = runBar,
              let hair = runHair else { return }
        let rowH: CGFloat = 38
        // `fixed`: always that width (owner, 2026-11-19: the pill must not grow and shrink as its text changes).
        func place(_ l: NSTextField, _ x: CGFloat, _ maxWidth: CGFloat, fixed: Bool = false) -> CGFloat {
            l.sizeToFit()
            let w = fixed ? maxWidth : min(ceil(l.frame.width), maxWidth)
            let h = ceil(l.frame.height)
            l.frame = NSRect(x: x, y: floor((rowH - h) / 2), width: w, height: h)
            return w
        }
        // The clock and Pause belong to work in progress; the play button takes Pause's slot while the mic is dormant or idle;
        // an idle pill's text is blank: the brand line stands alone.
        let busy = mic == nil || mic == "working"
        let canListen = mic == "dormant" || mic == "idle"
        let blank = actText.isEmpty
        clock.isHidden = !busy
        hold.isHidden = !busy
        listen.isHidden = !canListen
        track.isHidden = blank
        var x: CGFloat = 14
        // The orb's view is larger than its 20 pt orb (room for the glow); the row is laid out as if it were 20.
        let orbPad = (dot.frame.width - 20) / 2
        dot.frame = NSRect(x: x - 2 - orbPad, y: (rowH - dot.frame.height) / 2, width: dot.frame.width, height: dot.frame.height)
        x += 20 + 2
        x += place(brand, x, 200) + 6
        let actH = ceil(act.frame.height)
        track.frame = NSRect(x: x, y: floor((rowH - actH) / 2), width: marqueeWidth, height: actH)
        if !blank { x += marqueeWidth + 8 }
        if busy { x += place(clock, x, 40, fixed: true) + 12 }
        var holdX = x
        if busy || canListen { x += 60 + 6 }
        var stopX = x
        x += 52 + 7
        // The thread needs room: the pill is then as wide as 340 pt, with Pause and Stop at its right edge.
        let rows = threadRows.count
        if rows > 0 && x < 340 {
            let shift = 340 - x
            holdX += shift
            stopX += shift
            x = 340
        }
        hold.frame = NSRect(x: holdX, y: 7, width: 60, height: 24)
        listen.frame = hold.frame
        stop.frame = NSRect(x: stopX, y: 7, width: 52, height: 24)
        let width = ceil(x)
        // Under the row: a hairline, then up to three lines of the thread (the pill grows downward from its top edge).
        let rowStep: CGFloat = 20
        let height: CGFloat = rows > 0 ? rowH + 1 + 8 + CGFloat(rows) * rowStep + 10 : rowH
        bar.frame = NSRect(x: 0, y: height - rowH, width: width, height: rowH)
        hair.isHidden = rows == 0
        hair.frame = NSRect(x: 14, y: height - rowH - 1, width: max(0, width - 28), height: 1)
        for (i, r) in threadRows.enumerated() {
            let frame = NSRect(x: 18, y: height - rowH - 1 - 8 - CGFloat(i + 1) * rowStep, width: max(0, width - 36), height: rowStep)
            if r.frame != frame { r.frame = frame }
        }
        let screen = NSScreen.screens.first ?? NSScreen.main!
        let area = screen.visibleFrame
        if userMoved {   // grow and shrink from the top-left corner it was dropped at
            let old = panel.frame
            panel.setFrame(NSRect(x: old.minX, y: old.maxY - height, width: width, height: height), display: true)
        } else {
            let y = ProcessInfo.processInfo.environment["CLAWD_BANNER_POS"] == "bottom" ? area.minY + 8 : area.maxY - height - 8
            panel.setFrame(NSRect(x: area.midX - width / 2, y: y, width: width, height: height), display: true)
        }
    }

    /// The pill keeps one small size (owner, 2026-11-19: never growing with its text, and "small like it was before"):
    /// text that does not fit runs through the activity's window like an LED marquee sign, round and round.
    func setActivity(_ text: String) {
        guard let act = runActivity else { return }
        actText = text
        act.stringValue = text
        act.sizeToFit()
        let one = act.frame.width
        if one <= marqueeWidth {
            marqueeLoop = 0
        } else {
            act.stringValue = text + "      " + text
            act.sizeToFit()
            marqueeLoop = act.frame.width - one
        }
        act.setFrameOrigin(NSPoint(x: 0, y: 0))
        marqueeStill = Date()
        layoutRunning()
    }

    func stepMarquee() {
        guard marqueeLoop > 0, let act = runActivity, Date().timeIntervalSince(marqueeStill) >= 1.2 else { return }
        var x = act.frame.origin.x - 1
        if x <= -marqueeLoop { x += marqueeLoop }
        act.setFrameOrigin(NSPoint(x: x, y: act.frame.origin.y))
    }

    /// "HELD ON": the user holds the agent, so the button offers Resume (blue); "HELD OFF": Pause again.
    func setHeld(_ on: Bool) {
        guard let hold = runHold else { return }
        let text = on ? "Resume" : "Pause"
        hold.line = on ? "BANNER_RESUME" : "BANNER_PAUSE"
        hold.layer?.backgroundColor = (on ? rgb(37, 99, 235) : rgb(58, 62, 72)).cgColor
        hold.attributedTitle = NSAttributedString(string: text, attributes: [
            .foregroundColor: NSColor.white, .font: NSFont.systemFont(ofSize: 11, weight: .semibold)])
    }

    func updateClock() {
        guard let clock = runClock else { return }
        let s = Int(Date().timeIntervalSince(runStart))
        let t = String(format: "%d:%02d", s / 60, s % 60)
        if clock.stringValue != t {
            clock.stringValue = t
            layoutRunning()
        }
    }

    // ── clawdcursor realtime: the same pill as banner.ps1's, MIC / LEVEL / LINES / MENU in, CHOOSE / LISTEN out ──

    /// "ACTIVITY <text>": realtime shows the agent's activity only while it works; in the other states the pill says what it
    /// is doing itself.
    func activityLine(_ text: String) {
        workText = text
        if mic == nil || mic == "working" { setActivity(text) }
    }

    /// What the pill says in each state (the activity text is blank when idle), and what its orb shows. The first MIC line
    /// starts realtime mode: Stop no longer closes the pill, a double-click no longer stops.
    func setMic(_ state: String) {
        guard ["idle", "listening", "transcribing", "working", "dormant"].contains(state), let orb = runDot as? OrbView else { return }
        mic = state
        marqueeWidth = state == "dormant" ? marqueeDormant : marqueeDefault
        orb.realtime = true
        orb.strength = 1
        orb.glow = state == "listening"
        switch state {
        case "idle":
            orb.state = "breathing"
            setActivity("")
        case "listening":
            orb.state = "listening"
            setActivity("Listening")
        case "transcribing":
            orb.state = "searching"
            setActivity("Transcribing\u{2026}")
        case "dormant":
            orb.state = "breathing"
            orb.strength = 0.45
            setActivity(dormantText)
        default:
            orb.state = "working"
            setActivity(workText)
            runStart = Date()
        }
        layoutRunning()
    }

    /// "LINES <json [{t,d}]>": the thread, the last three lines, under a hairline. A line whose text is unchanged keeps its
    /// row, so a resend does not restart a roll in progress. Bad JSON clears the thread.
    func setThread(_ json: String) {
        guard runBar != nil, let content = pillPanel?.contentView else { return }
        var items: [[String: Any]] = []
        if let data = json.data(using: .utf8), let obj = try? JSONSerialization.jsonObject(with: data, options: []) {
            if let list = obj as? [[String: Any]] { items = list } else if let one = obj as? [String: Any] { items = [one] }
        }
        var old = threadRows
        var rows: [ThreadLineView] = []
        for it in items.suffix(3) {
            guard let txt = it["t"] as? String, !txt.isEmpty else { continue }
            let isDim = (it["d"] as? Bool) ?? false
            if let i = old.firstIndex(where: { $0.text == txt }) {
                let kept = old.remove(at: i)
                kept.dim = isDim
                rows.append(kept)
            } else {
                let l = ThreadLineView(frame: NSRect(x: 0, y: 0, width: 100, height: 20))
                l.text = txt
                l.dim = isDim
                content.addSubview(l)
                rows.append(l)
            }
        }
        for gone in old { gone.removeFromSuperview() }
        threadRows = rows
        layoutRunning()
    }

    /// Copy on double-click: `text` goes to the clipboard and the line it came from (a thread row, or the activity text when
    /// `row` is nil) says "Copied" for 1.2 s, then its own text again. The restore checks the row is still on the pill (the
    /// thread is rebuilt on a LINES with other text) and still says it.
    func copyText(_ text: String, row: ThreadLineView?) {
        let cur = row?.text ?? actText
        if text.isEmpty || cur == "Copied" || cur == "Couldn't copy" { return }
        let board = NSPasteboard.general
        board.clearContents()
        let msg = board.setString(text, forType: .string) ? "Copied" : "Couldn't copy"
        let forRow = row != nil
        if let row = row { row.text = msg } else { setActivity(msg) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self, weak row] in
            if forRow {
                if let r = row, r.superview != nil, r.text == msg { r.text = cur }
            } else if let s = self, s.actText == msg {
                s.setActivity(cur)
            }
        }
    }

    /// A double-click on the running pill. Not realtime: the kill switch (BANNER_STOP, and the pill closes). Realtime: never a
    /// stop; on a thread line or on the activity text it copies that text, anywhere else it does nothing.
    func doubleClicked(_ hit: NSView?) {
        if mic == nil {
            emit("BANNER_STOP")
            NSApp.terminate(nil)
            return
        }
        var v = hit
        while let cur = v {
            if let row = cur as? ThreadLineView {
                var t = row.text   // the blue "You:" label is drawn, not part of the line
                if t.hasPrefix("You:") { t = String(String(t.dropFirst(4)).drop(while: { $0 == " " })) }
                copyText(t, row: row)
                return
            }
            if cur === runActivity || cur === runTrack {
                copyText(actText, row: nil)
                return
            }
            v = cur.superview
        }
    }

    // The right-click menu: the session sends what it says ("MENU <json>": title, state, kind ok|busy|warn, items), the pill
    // shows it as a native NSMenu and answers a choice with "CHOOSE <id>" on stdout. Until a MENU line arrives it shows only
    // its header ("Starting..."). Like Windows it is for realtime: an ordinary pill has no menu. A MENU line that arrives while
    // the menu is open is shown the next time (a native menu cannot be redrawn while it is tracked).
    var menuStale = false

    struct MenuRow {
        var id = "", label = "", hint = ""
        var checked = false, disabled = false, fix = false, line = false, child = false, kids = false
    }

    func menuRow(_ it: [String: Any], child: Bool) -> MenuRow? {
        var r = MenuRow()
        if (it["line"] as? Bool) == true {
            if child { return nil }
            r.line = true
            return r
        }
        guard let id = it["id"] as? String, id.range(of: "^[a-z0-9:._-]{1,80}\\z", options: .regularExpression) != nil,
              let label = it["label"] as? String, !label.isEmpty else { return nil }
        r.id = id
        r.label = limitText(label, 60)
        r.hint = limitText((it["hint"] as? String) ?? "", 30)
        r.checked = (it["checked"] as? Bool) == true
        r.disabled = (it["disabled"] as? Bool) == true
        r.fix = (it["fix"] as? Bool) == true
        r.child = child
        return r
    }

    /// The rows, flat: a parent is followed by its children (one level); trouble with its fix (fix: true) comes first.
    func menuRows(_ items: [[String: Any]]) -> [MenuRow] {
        var fixed: [MenuRow] = [], rest: [MenuRow] = []
        for it in items {
            guard var r = menuRow(it, child: false) else { continue }
            var group = [r]
            if !r.line, let kids = it["children"] as? [[String: Any]] {
                for c in kids { if let cr = menuRow(c, child: true) { group.append(cr) } }
                if group.count > 1 { r.kids = true; group[0] = r }
            }
            if r.fix { fixed += group } else { rest += group }
        }
        return fixed + rest
    }

    func setMenu(_ json: String) {
        guard let data = json.data(using: .utf8), let m = (try? JSONSerialization.jsonObject(with: data, options: [])) as? [String: Any] else { return }
        let asked = (m["kind"] as? String) ?? ""
        let kind = ["ok", "busy", "warn"].contains(asked) ? asked : "busy"
        let named = (m["title"] as? String) ?? ""
        menuData = (title: limitText(named.isEmpty ? "clawdcursor realtime" : named, 40), state: limitText((m["state"] as? String) ?? "", 80),
                    kind: kind, items: (m["items"] as? [[String: Any]]) ?? [])
        if menuOpen { menuStale = true } else { rebuildMenu() }
    }

    func menuItem(_ r: MenuRow) -> NSMenuItem {
        let action: Selector? = r.kids ? nil : #selector(menuPicked(_:))
        let item = NSMenuItem(title: r.label, action: action, keyEquivalent: "")
        item.target = self
        item.representedObject = r.id
        item.state = r.checked ? .on : .off
        item.isEnabled = !r.disabled
        // The hint sits at the right edge, in the secondary colour; trouble with its fix is amber. Other text keeps the system's
        // own colour, so the highlight and the dimmed disabled row look as in any menu.
        let ps = NSMutableParagraphStyle()
        ps.tabStops = [NSTextTab(textAlignment: .right, location: 236, options: [:])]
        var attrs: [NSAttributedString.Key: Any] = [.font: NSFont.menuFont(ofSize: 0), .paragraphStyle: ps]
        if r.disabled { attrs[.foregroundColor] = NSColor.disabledControlTextColor } else if r.fix { attrs[.foregroundColor] = rgb(217, 119, 6) }
        let s = NSMutableAttributedString(string: r.label, attributes: attrs)
        if !r.hint.isEmpty {
            s.append(NSAttributedString(string: "\t" + r.hint, attributes: [
                .font: NSFont.menuFont(ofSize: 11), .foregroundColor: NSColor.secondaryLabelColor, .paragraphStyle: ps]))
        }
        item.attributedTitle = s
        return item
    }

    func rebuildMenu() {
        menuStale = false
        let d = menuData ?? (title: "clawdcursor realtime", state: "Starting\u{2026}", kind: "busy", items: [])
        let menu = NSMenu(title: "")
        menu.autoenablesItems = false
        menu.delegate = self
        let header = NSMenuItem()
        header.view = MenuHeaderView(title: d.title, state: d.state, kind: d.kind)
        menu.addItem(header)
        let rows = menuRows(d.items)
        if !rows.isEmpty { menu.addItem(NSMenuItem.separator()) }
        var parent: NSMenuItem?
        for r in rows {
            if r.line {
                menu.addItem(NSMenuItem.separator())
                parent = nil
                continue
            }
            let item = menuItem(r)
            if r.child, let p = parent {
                if p.submenu == nil {
                    let sub = NSMenu(title: "")
                    sub.autoenablesItems = false
                    p.submenu = sub
                }
                p.submenu?.addItem(item)
            } else {
                menu.addItem(item)
                parent = r.kids ? item : nil
            }
        }
        pillMenu = menu
    }

    /// Right-click on the pill (the running one, in realtime) opens the menu where it was clicked. `event` nil: below the pill.
    func showMenu(_ event: NSEvent?) {
        guard mic != nil || menuData != nil, let content = pillPanel?.contentView else { return }
        if pillMenu == nil { rebuildMenu() }
        guard let menu = pillMenu else { return }
        if let event = event {
            NSMenu.popUpContextMenu(menu, with: event, for: content)
        } else {
            menu.popUp(positioning: nil, at: NSPoint(x: 0, y: -6), in: content)
        }
    }

    @objc func menuPicked(_ sender: NSMenuItem) {
        if let id = sender.representedObject as? String { emit("CHOOSE " + id) }
    }

    func menuWillOpen(_ menu: NSMenu) { if menu === pillMenu { menuOpen = true } }

    func menuDidClose(_ menu: NSMenu) {
        guard menu === pillMenu else { return }
        menuOpen = false
        // Not inside the close: the chosen item's action may still be on its way.
        DispatchQueue.main.async { [weak self] in
            if let s = self, s.menuStale, !s.menuOpen { s.rebuildMenu() }
        }
    }

    /// A choice made without the mouse (the pill's own tests): prints CHOOSE when the id is an enabled choice, and closes an
    /// open menu.
    func pickMenu(_ id: String) {
        guard let d = menuData else { return }
        for r in menuRows(d.items) where r.id == id && !r.line && !r.disabled && !r.kids {
            if menuOpen { pillMenu?.cancelTracking() }
            emit("CHOOSE " + id)
            return
        }
    }

    /// The test-only commands (stdin reads them only under CLAWD_BANNER_TEST=1).
    func testCommand(_ cmd: String) {
        if cmd == "MENUOPEN" {
            // Opened from a run-loop timer, not from inside this main-queue block: a menu runs its loop where it is opened, and
            // macOS runs no other main-queue block until a menu opened inside one closes, so a MENUPICK sent meanwhile would never arrive.
            if !menuOpen { Timer.scheduledTimer(withTimeInterval: 0, repeats: false) { [weak self] _ in self?.showMenu(nil) } }
        } else if cmd == "TESTLISTEN" {
            listenClicked(nil)
        } else if cmd == "TESTPROBE" {
            emit("PROBE listen=" + (runListen?.isHidden == false ? "True" : "False") + " hold=" + (runHold?.isHidden == false ? "True" : "False") + " brand=" + (runBrand?.stringValue ?? ""))
        } else if cmd.hasPrefix("MENUPICK ") {
            pickMenu(String(cmd.dropFirst(9)).trimmingCharacters(in: .whitespaces))
        }
    }

    // "Something else": the user types an answer for the agent instead of doing the step.
    var pillPanel: PillPanel?
    var choiceButtons: [NSView] = []
    var replyField: NSTextField?
    var sendButton: NSButton?

    func showReply(_ on: Bool) {
        choiceButtons.forEach { $0.isHidden = on }
        replyField?.isHidden = !on
        sendButton?.isHidden = !on
        typingReply = on
        if on, let panel = pillPanel, let field = replyField {
            takeKeyboard(panel, field)
        } else {
            releaseKeyboard()   // the panel may be key while this app is not active: giveFocusBack() alone did nothing
        }
    }

    @objc func somethingElse(_ sender: Any?) { showReply(true) }

    /// "DRAFT <base64 of the UTF-8 text>" (clawdcursor realtime): what the person has said so far in answer, shown in the
    /// card's own text box, where they can read it, change it or send it. Never over what they typed themselves, and the
    /// box does not take the keyboard for it.
    var draftShown = ""
    func setDraft(_ text: String) {
        guard inlineInput, let field = replyField else { return }
        if !field.stringValue.isEmpty && field.stringValue != draftShown { return }
        draftShown = text
        field.stringValue = text
    }

    /// "NOTE <base64 of the UTF-8 text>" (clawdcursor realtime): its question about what it heard ("Was that a yes?"), in
    /// place of the card's title; empty puts the title back.
    var cardTitle: NSTextField?
    var cardTitleText = ""
    func setNote(_ text: String) { cardTitle?.stringValue = text.isEmpty ? cardTitleText : text }

    /// stdin carries "HIDE <ms>" from the parent just before an agent's click: the pill steps aside so the click reaches
    /// the app under it (it sits where browsers keep their tab strip and address bar), then comes back on its own.
    var hideToken = 0
    func listenForCommands() {
        // A blocking read on its own thread (as keywatch does): a readabilityHandler missed the EOF in a Mac run and the pill
        // outlived its stdin; a read() that returns 0 cannot miss it. Lines are cut on bytes, so a character split between two
        // reads stays whole.
        Thread.detachNewThread { [weak self] in
            var pending = [UInt8]()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while true {
                let n = read(0, &buffer, buffer.count)
                if n == 0 { break }
                if n < 0 {
                    if errno == EINTR { continue }
                    break
                }
                pending.append(contentsOf: buffer[0..<n])
                while let nl = pending.firstIndex(of: 10) {
                    let line = String(decoding: pending[0..<nl], as: UTF8.self).trimmingCharacters(in: .whitespaces)
                    pending.removeSubrange(0...nl)
                    if line.hasPrefix("HIDE "), let ms = Int(line.dropFirst(5)) {
                        DispatchQueue.main.async { self?.hide(for: ms) }
                    } else if line.hasPrefix("ACTIVITY ") {
                        let text = String(line.dropFirst(9))
                        DispatchQueue.main.async { self?.activityLine(text) }
                    } else if line == "HELD ON" || line == "HELD OFF" {
                        let on = line == "HELD ON"
                        DispatchQueue.main.async { self?.setHeld(on) }
                    } else if line.hasPrefix("ORB ") {
                        let asked = String(line.dropFirst(4)).trimmingCharacters(in: .whitespaces)
                        // Anything the orb does not know is the orbits, as on Windows.
                        let state = ["working", "paused", "listening", "searching", "breathing"].contains(asked) ? asked : "working"
                        DispatchQueue.main.async { (self?.runDot as? OrbView)?.state = state }
                    } else if line.hasPrefix("MIC ") {
                        let state = String(line.dropFirst(4)).trimmingCharacters(in: .whitespaces)
                        DispatchQueue.main.async { self?.setMic(state) }
                    } else if line.hasPrefix("LEVEL ") {
                        if let v = Double(line.dropFirst(6).trimmingCharacters(in: .whitespaces)) {
                            DispatchQueue.main.async { (self?.runDot as? OrbView)?.level = v }
                        }
                    } else if line.hasPrefix("LINES ") {
                        let json = String(line.dropFirst(6))
                        DispatchQueue.main.async { self?.setThread(json) }
                    } else if line.hasPrefix("MENU ") {
                        let json = String(line.dropFirst(5))
                        DispatchQueue.main.async { self?.setMenu(json) }
                    } else if line.hasPrefix("DRAFT ") {
                        if let data = Data(base64Encoded: String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)) {
                            let draft = String(decoding: data, as: UTF8.self)
                            DispatchQueue.main.async { self?.setDraft(draft) }
                        }
                    } else if line == "NOTE" || line.hasPrefix("NOTE ") {
                        if let data = Data(base64Encoded: String(line.dropFirst(4)).trimmingCharacters(in: .whitespaces)) {
                            let note = String(decoding: data, as: UTF8.self)
                            DispatchQueue.main.async { self?.setNote(note) }
                        }
                    } else if testCommands && (line == "MENUOPEN" || line == "TESTLISTEN" || line == "TESTPROBE" || line.hasPrefix("MENUPICK ")) {
                        let cmd = line
                        DispatchQueue.main.async { self?.testCommand(cmd) }
                    } else if line == "TARGET" || line.hasPrefix("TARGET ") {
                        // Pairs after the word: <window number or 0> <pid>.
                        let parts = line.split(separator: " ")
                        var found: [(num: Int, pid: Int)] = []
                        var i = 1
                        while i + 1 < parts.count {
                            if let pid = Int(parts[i + 1]), pid != 0 { found.append((num: Int(parts[i]) ?? 0, pid: pid)) }
                            i += 2
                        }
                        DispatchQueue.main.async { self?.targets = found }
                    } else if line == "ON" || line == "OFF" {
                        DispatchQueue.main.async { self?.glowOn = line == "ON" }
                    } else if line == "GHOST" || line.hasPrefix("GHOST ") {
                        let parts = line.split(separator: " ")
                        let point = parts.count > 2 ? Double(parts[1]).flatMap { x in Double(parts[2]).map { y in CGPoint(x: x, y: y) } } : nil
                        DispatchQueue.main.async { self?.showGhost(point) }
                    }
                }
            }
            // EOF: the parent is gone, and neither the pill nor the outline may outlive it.
            DispatchQueue.main.async { NSApp.terminate(nil) }
            sleep(3)
            exit(0)   // terminate was held up: leave anyway
        }
        // The parent died while something else still holds the pipe: reparented to launchd, so leave too.
        let orphaned = Timer(timeInterval: 2, repeats: true) { _ in if getppid() == 1 { NSApp.terminate(nil) } }
        RunLoop.main.add(orphaned, forMode: .common)
    }

    func hide(for ms: Int) {
        if mode == "glow" { glowHideUntil = Date().addingTimeInterval(Double(max(50, min(ms, 10_000))) / 1000); return }
        guard let panel = pillPanel else { return }
        hideToken += 1
        let token = hideToken
        panel.orderOut(nil)
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(max(50, min(ms, 10_000)))) { [weak self] in
            guard let self = self, self.hideToken == token else { return }   // a later HIDE extends the hiding
            panel.orderFrontRegardless()
        }
    }

    /// Enter in the field or the Send button. One line on stdout: BANNER_REPLY <base64 of the UTF-8 text>.
    @objc func sendReply(_ sender: Any?) {
        let text = (replyField?.stringValue ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        emit("BANNER_REPLY " + Data(text.utf8).base64EncodedString())
        typingReply = false
        giveFocusBack()
        NSApp.terminate(nil)
    }

    /// The card's own text box (`input`) rather than "Something else"; a longer answer takes Enter for a new line.
    var inlineInput = false
    var multilineInput = false

    /// Esc in the card's own box (what was typed stays), or in "Something else" (back to the buttons): the panel stops
    /// being key and the user's app gets the keyboard back. A key non-activating panel never made this app active, so giveFocusBack() (guarded by NSApp.isActive)
    /// would do nothing here: the panel has to leave the screen to resign key, then come back, and the app is activated
    /// directly. Deferred a turn so it does not run inside the field editor's own command handling.
    func releaseKeyboard() {
        typingReply = false
        pillPanel?.makeFirstResponder(nil)
        pillPanel?.allowKey = false
        DispatchQueue.main.async { [weak self] in
            if let panel = self?.pillPanel {
                panel.orderOut(nil)
                panel.orderFrontRegardless()
            }
            if let prev = previousApp, !prev.isTerminated, !isOverlay(prev) { handBack(to: prev) } else { NSApp.deactivate() }
        }
    }

    /// Esc in the field: back to the buttons ("Something else"), or the keyboard back to the user's app (the card's own
    /// box). Return in a multiline box adds a line; Cmd+Return sends.
    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        if selector == #selector(NSResponder.cancelOperation(_:)) {
            if inlineInput {
                releaseKeyboard()
            } else {
                replyField?.stringValue = ""
                showReply(false)
            }
            return true
        }
        if multilineInput && selector == #selector(NSResponder.insertNewline(_:)) {
            if NSApp.currentEvent?.modifierFlags.contains(.command) == true {
                sendReply(nil)
            } else {
                textView.insertNewlineIgnoringFieldEditor(nil)
            }
            return true
        }
        return false
    }

    func pill() {
        let paused = ProcessInfo.processInfo.environment["CLAWD_BANNER_MODE"] == "paused"
        // The name on the pill and the card: "Realtime" in a clawdcursor realtime run (CLAWD_BANNER_BRAND, banner.ts pillBrand).
        let named = ProcessInfo.processInfo.environment["CLAWD_BANNER_BRAND"] ?? ""
        let brandText = named.isEmpty ? "ClawdCursor" : named
        // The running pill sizes itself to its row (layoutRunning); 300 is only the starting width.
        let width: CGFloat = paused ? 460 : 300
        let content = PillView(frame: .zero)
        content.wantsLayer = true
        content.layer?.backgroundColor = background.cgColor
        // Rounded without clipping (everything on it sits inside the corners): a rounded clip renders the pill off screen
        // again on each frame of the orb (#414).
        content.layer?.cornerRadius = paused ? 14 : 19
        content.layer?.borderWidth = 1
        content.layer?.borderColor = (paused ? blue : outline).cgColor

        // The paused card's orb: the library's "listening" state, in the pause's blue (the running pill's is makeOrb()).
        let dot = OrbView(frame: NSRect(x: 0, y: 0, width: 20, height: 20))
        dot.state = "listening"
        var height: CGFloat = 38

        if paused {
            let pad: CGFloat = 18
            let inner = width - 2 * pad
            let env = ProcessInfo.processInfo.environment
            let message = env["CLAWD_BANNER_MESSAGE"] ?? ""
            let app = env["CLAWD_BANNER_APP"] ?? ""
            var titleText = brandText + " \u{00B7} waiting for you"
            if !app.isEmpty { titleText += " \u{00B7} " + app }
            let title = label(titleText, size: 11, color: headerBlue, semibold: true)
            title.lineBreakMode = .byTruncatingTail
            cardTitle = title
            cardTitleText = titleText
            let msg = NSTextField(wrappingLabelWithString: message)
            msg.font = NSFont.systemFont(ofSize: 13)
            msg.textColor = NSColor(srgbRed: 232 / 255, green: 234 / 255, blue: 237 / 255, alpha: 1)
            msg.preferredMaxLayoutWidth = inner
            let msgH = ceil(msg.cell!.cellSize(forBounds: NSRect(x: 0, y: 0, width: inner, height: 10_000)).height)
            let msgTop: CGFloat = 40
            let afterMsg: CGFloat = msgTop + msgH + 14

            // The card (set by pause_for_user): CLAWD_BANNER_CHOICES = JSON array of strings -> one button each, printing
            // BANNER_CHOICE <index>; CLAWD_BANNER_INPUT = JSON {placeholder, multiline} -> a text box (BANNER_REPLY).
            // Neither set = the plain prompt. They sit above the usual Resume / End task row.
            func envJSON(_ name: String) -> Any? {
                guard let s = ProcessInfo.processInfo.environment[name], !s.isEmpty, let d = s.data(using: .utf8) else { return nil }
                return try? JSONSerialization.jsonObject(with: d, options: [.fragmentsAllowed])
            }
            let choices: [String] = Array(((envJSON("CLAWD_BANNER_CHOICES") as? [Any]) ?? [])
                .compactMap { $0 as? String }.filter { !$0.isEmpty }.prefix(6))
            let inputCfg = envJSON("CLAWD_BANNER_INPUT") as? [String: Any]
            let hasInput = inputCfg != nil
            let multiline = (inputCfg?["multiline"] as? Bool) == true
            let placeholder = (inputCfg?["placeholder"] as? String) ?? ""
            inlineInput = hasInput
            multilineInput = multiline
            let boxH: CGFloat = multiline ? 66 : 26
            let choicesH: CGFloat = choices.isEmpty ? 0 : CGFloat(choices.count) * 40 + 6
            let hintH: CGFloat = placeholder.isEmpty ? 0 : 20
            let boxRowH: CGFloat = max(boxH, 30) + 2
            let inputH: CGFloat = hasInput ? hintH + boxRowH + 26 : 0
            // Offsets below are from the top of the card; the footer row (Something else / End task / Resume) starts at `rowTop`.
            let rowTop: CGFloat = afterMsg + choicesH + inputH
            height = rowTop + 30 + 16

            dot.frame = NSRect(x: pad - 4, y: height - 16 - 18, width: 20, height: 20)
            title.frame = NSRect(x: pad + 20, y: height - 16 - 16, width: inner - 20, height: 16)
            msg.frame = NSRect(x: pad, y: height - msgTop - msgH, width: inner, height: msgH)

            let gray = footerBg
            let dim = muted
            var cardViews: [NSView] = []

            // One full-width row per option, top to bottom.
            var cy = afterMsg
            for (i, text) in choices.enumerated() {
                let row = makeButton(text, "BANNER_CHOICE \(i)",
                                     frame: NSRect(x: pad, y: height - cy - 34, width: inner, height: 34),
                                     color: rowBg, semibold: false, left: true)
                cardViews.append(row)
                cy += 40
            }

            // The text box: on the card from the start with `input` (a click into it takes the keyboard); otherwise
            // it is "Something else" and stays hidden until that button is clicked.
            var boxTop = rowTop + 2   // "Something else": over the Resume row
            if hasInput {
                var iy = afterMsg + choicesH
                if !placeholder.isEmpty {
                    let hint = label(placeholder, size: 12, color: dim)
                    hint.lineBreakMode = .byTruncatingTail
                    hint.frame = NSRect(x: pad, y: height - iy - 16, width: inner, height: 16)
                    cardViews.append(hint)
                    iy += 20
                }
                boxTop = iy
                iy += boxRowH
                let warn = label("Don't type passwords here", size: 12, color: dim)
                warn.frame = NSRect(x: pad, y: height - iy - 16, width: inner, height: 16)
                cardViews.append(warn)
            }

            // Footer: "Something else..." on the left (not with `input`); End task then Resume on the right.
            let footerY: CGFloat = 16
            let resume = makeButton("Resume", "BANNER_RESUME",
                                    frame: NSRect(x: width - pad - 96, y: footerY, width: 96, height: 30),
                                    color: choices.isEmpty ? blue : gray)
            let end = makeButton("End task", "BANNER_END",
                                 frame: NSRect(x: width - pad - 96 - 8 - 96, y: footerY, width: 96, height: 30),
                                 color: gray, textColor: endRed)
            var other: FirstClickButton? = nil
            if !hasInput {
                let o = makeButton("Something else\u{2026}", "",
                                   frame: NSRect(x: pad, y: footerY, width: 132, height: 30),
                                   color: gray, textColor: headerBlue)
                o.action = #selector(somethingElse(_:))
                other = o
            }
            if let other = other { choiceButtons = [resume, other, end] } else { choiceButtons = [resume, end] }

            let boxHeight: CGFloat = hasInput ? boxH : 26
            let field = ClickToTypeField(frame: NSRect(x: pad, y: height - boxTop - boxHeight, width: inner - 84, height: boxHeight))
            field.font = NSFont.systemFont(ofSize: 13)
            field.textColor = .white
            field.backgroundColor = rowBg
            field.isBezeled = true
            field.bezelStyle = .squareBezel
            if multiline {
                field.cell?.usesSingleLineMode = false
                field.cell?.wraps = true
                field.cell?.isScrollable = false
                field.lineBreakMode = .byWordWrapping
            }
            if !hasInput { field.placeholderString = "Tell the agent what to do instead" }
            field.target = self
            field.action = #selector(sendReply(_:))
            field.delegate = self
            field.isHidden = !hasInput
            replyField = field
            let send = makeButton("Send", "",
                                  frame: NSRect(x: width - pad - 76, y: hasInput ? height - boxTop - 30 : footerY, width: 76, height: 30),
                                  color: blue)
            send.action = #selector(sendReply(_:))
            send.isHidden = !hasInput
            sendButton = send

            var views: [NSView] = [dot, title, msg]
            views.append(contentsOf: cardViews)
            let bottom: [NSView] = [resume, end, field, send]
            views.append(contentsOf: bottom)
            if let other = other { views.append(other) }
            views.forEach { content.addSubview($0) }
        } else {
            // The pill's text is one weight heavier than it was (owner, 2026-12-17: the lighter weight read too thin on the dark panel).
            let brand = label(brandText, size: 11, color: muted, bold: true)
            let initial = ProcessInfo.processInfo.environment["CLAWD_BANNER_ACTIVITY"] ?? ""
            workText = initial.isEmpty ? "Working" : initial
            let activity = label(workText, size: 12, color: .white, bold: true)
            activity.lineBreakMode = .byClipping
            let probe = label("running in background", size: 12, color: .white, bold: true)
            probe.sizeToFit()
            marqueeDefault = ceil(probe.frame.width)
            marqueeWidth = marqueeDefault
            let dormantProbe = label(dormantText, size: 12, color: .white, bold: true)
            dormantProbe.sizeToFit()
            marqueeDormant = ceil(dormantProbe.frame.width)
            let track = NSView()
            track.wantsLayer = true
            track.layer?.masksToBounds = true
            track.addSubview(activity)
            let clock = label("0:00", size: 11, color: muted)
            clock.font = NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .semibold)
            let stop = makeButton("Stop", "BANNER_STOP", frame: NSRect(x: 0, y: 7, width: 52, height: 24),
                                  color: rgb(64, 30, 33), textColor: rgb(252, 165, 165), fontSize: 11, radius: 6)
            stop.action = #selector(stopClicked(_:))
            // Pause: the agent waits, background work included, until Resume here (owner, 2026-11-18).
            let hold = makeButton("Pause", "BANNER_PAUSE", frame: NSRect(x: 0, y: 7, width: 60, height: 24),
                                  color: rgb(58, 62, 72), fontSize: 11, radius: 6)
            hold.action = #selector(holdClicked(_:))
            runHold = hold
            // Play: shown only while the mic is dormant or idle (realtime), in the slot Pause uses; it prints LISTEN.
            let listen = makeButton("\u{25B6}\u{FE0E} Listen", "LISTEN", frame: NSRect(x: 0, y: 7, width: 60, height: 24),
                                    color: rgb(37, 99, 235), fontSize: 11, radius: 6)
            listen.action = #selector(listenClicked(_:))
            listen.isHidden = true
            runListen = listen
            let orb = makeOrb()
            // The row sits in its own view, kept at the top of the pill when the thread makes it taller.
            let bar = NSView(frame: NSRect(x: 0, y: 0, width: width, height: 38))
            let rowViews: [NSView] = [orb, brand, track, clock, hold, listen, stop]
            rowViews.forEach { bar.addSubview($0) }
            content.addSubview(bar)
            let hair = NSView()
            hair.wantsLayer = true
            hair.layer?.backgroundColor = rgb(41, 46, 57).cgColor   // the 1 px line between the row and the thread
            hair.isHidden = true
            content.addSubview(hair)
            runBar = bar
            runHair = hair
            runDot = orb
            runBrand = brand
            runActivity = activity
            runTrack = track
            setActivity(initial.isEmpty ? "Working" : initial)
            runClock = clock
            runStop = stop
            runStart = Date()
            content.onDoubleClick = { [weak self] hit in self?.doubleClicked(hit) }
            content.onRightClick = { [weak self] event in self?.showMenu(event) }
            content.onDragged = { [weak self] in self?.userMoved = true }
            // No amber ring when the pill appears (owner, 2026-11-19: an amber ring round the pill read as the agent
            // outlining it): the usual thin outline from the start.
            content.layer?.borderColor = rgb(58, 62, 72).cgColor
            content.layer?.borderWidth = 1
        }

        let screen = NSScreen.screens.first ?? NSScreen.main!
        let area = screen.visibleFrame
        // CLAWD_BANNER_POS=bottom: at the bottom of the screen (default: the top, which a notch can cover).
        let y = ProcessInfo.processInfo.environment["CLAWD_BANNER_POS"] == "bottom" ? area.minY + 8 : area.maxY - height - 8
        let frame = NSRect(x: area.midX - width / 2, y: y, width: width, height: height)
        let panel = PillPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel],
                              backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.level = .screenSaver
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        // For the person at the screen only: never part of a screenshot or OCR capture (it sat over apps' toolbars).
        panel.sharingType = .none
        panel.hidesOnDeactivate = false
        content.frame = NSRect(x: 0, y: 0, width: width, height: height)
        panel.contentView = content
        panel.orderFrontRegardless()
        windows.append(panel)
        pillPanel = panel
        if !paused { layoutRunning() }
        listenForCommands()

        // A short system sound when the prompt appears, so a user who isn't
        // looking hears it's their turn (#237). CLAWD_PAUSE_SOUND=0 turns it off.
        if paused && ProcessInfo.processInfo.environment["CLAWD_PAUSE_SOUND"] != "0" {
            if let sound = NSSound(named: "Glass") {
                chime = sound
                sound.play()
            } else {
                NSSound.beep()
            }
        }

        // The running pill's clock; the card's orb moves by itself.
        if !paused {
            timer = commonTimer(0.7) { [weak self] _ in self?.updateClock() }
            marqueeTimer = commonTimer(1.0 / 30) { [weak self] _ in self?.stepMarquee() }
        }
    }

    /// The windows that get an outline ("TARGET <handle> <pid> [...]" on stdin): a window number (0: the process's
    /// frontmost ordinary window) and its process. Empty: none.
    var targets: [(num: Int, pid: Int)] = []
    var outlineWindows: [NSWindow] = []
    var outlineColor = "#f59e0b"

    /// A window nobody sees is passed over: one that is see-through (alpha 0), or a sliver under 40 pt that an app keeps
    /// for itself. Returns its AppKit frame (Quartz measures down from the top of the primary display, AppKit up from its
    /// bottom) and its window number.
    func seenFrame(_ w: [String: Any]) -> (frame: NSRect, number: Int)? {
        guard (w[kCGWindowLayer as String] as? Int) == 0,
              ((w[kCGWindowAlpha as String] as? Double) ?? 1) > 0.01,
              let number = w[kCGWindowNumber as String] as? Int,
              let bounds = w[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary),
              rect.width >= 40, rect.height >= 40,
              let primary = NSScreen.screens.first else { return nil }
        return (NSRect(x: rect.minX, y: primary.frame.height - rect.maxY, width: rect.width, height: rect.height), number)
    }

    /// One (frame, window number) per target that is on screen now, in the same order as `targets`. The window list is
    /// front to back; with a window number the target is that window, with 0 the process's frontmost ordinary one.
    func targetFrames() -> [(frame: NSRect, number: Int)] {
        guard !targets.isEmpty,
              let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return [] }
        var found: [(frame: NSRect, number: Int)] = []
        for t in targets {
            for w in list where (w[kCGWindowOwnerPID as String] as? Int) == t.pid {
                if t.num != 0 && (w[kCGWindowNumber as String] as? Int) != t.num { continue }
                if let v = seenFrame(w) {
                    if !found.contains(where: { $0.number == v.number }) { found.append(v) }
                    break
                }
            }
        }
        return found
    }

    func makeOutlineWindow() -> NSWindow {
        let win = NSWindow(contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: false)
        win.isOpaque = false
        win.backgroundColor = .clear   // only the border is drawn: nothing over the window's content
        win.hasShadow = false
        win.ignoresMouseEvents = true
        // Ordinary level, ordered just above the agent's window (see windowOutline): a window in front of the agent's
        // covers the border, and the user's front window is never covered by it.
        win.level = .normal
        win.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        win.sharingType = .none  // the outline is not captured either
        let view = NSView()
        view.wantsLayer = true
        view.layer?.borderColor = hexColor(outlineColor).cgColor
        view.layer?.borderWidth = 3   // points: AppKit scales it for each display
        // Rounded like the window's own corners, or a wedge of what is behind shows at each one. The system does not
        // give a window's radius: about 16 pt for a standard window on macOS 26 (which reports itself as 16 to a
        // binary built with an older SDK), about 10 pt before.
        view.layer?.cornerRadius = ProcessInfo.processInfo.operatingSystemVersion.majorVersion >= 16 ? 16 : 10
        win.contentView = view
        return win
    }

    func windowOutline() {
        outlineColor = option("--color", "#f59e0b")
        listenForCommands()
        timer = commonTimer(0.1) { [weak self] _ in
            guard let self = self else { return }
            let frames = self.targetFrames()
            while self.outlineWindows.count < frames.count {
                let w = self.makeOutlineWindow()
                self.outlineWindows.append(w)
                self.windows.append(w)
            }
            for (i, win) in self.outlineWindows.enumerated() {
                guard i < frames.count else { win.orderOut(nil); continue }
                if win.frame != frames[i].frame { win.setFrame(frames[i].frame, display: true) }
                // Just above the agent's window, wherever it is in the stack.
                win.order(.above, relativeTo: frames[i].number)
            }
            self.updateGhost()
        }
    }

    // The ghost cursor: a retro pixel arrow where the agent's pointer would be, about 1.5 s after the last GHOST. Click-through,
    // never in a capture, and the real cursor is never moved.
    var ghostWindow: NSWindow?
    var ghostUntil = Date.distantPast

    /// `point`: screen coordinates, origin at the top-left of the primary display, the tip of the arrow at the point.
    func showGhost(_ point: CGPoint?) {
        guard let p = point, let primary = NSScreen.screens.first else { ghostUntil = .distantPast; updateGhost(); return }
        let m = ghostWindow?.contentView as? CursorView ?? CursorView(cell: 2)
        if ghostWindow == nil {
            let win = NSWindow(contentRect: m.frame, styleMask: .borderless, backing: .buffered, defer: false)
            win.isOpaque = false
            win.backgroundColor = .clear
            win.hasShadow = false
            win.ignoresMouseEvents = true
            win.level = .statusBar
            win.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            win.sharingType = .none
            win.contentView = m
            ghostWindow = win
            windows.append(win)
        }
        ghostWindow?.setFrameOrigin(NSPoint(x: p.x, y: primary.frame.height - p.y - m.frame.height))
        ghostUntil = Date().addingTimeInterval(1.5)
        updateGhost()
    }

    func updateGhost() {
        guard let win = ghostWindow else { return }
        if Date() < ghostUntil { if !win.isVisible { win.orderFrontRegardless() } } else if win.isVisible { win.orderOut(nil) }
    }

    // The full-screen edge glow (foreground mode): starts hidden; "ON" / "OFF" / "HIDE <ms>" on stdin show and hide it.
    // Adapted from the glow proven live in PR #448: one window per screen, four gradient bands, a pulsing opacity.
    var glowWindows: [NSWindow] = []
    var glowOn = false { didSet { updateGlow() } }
    var glowHideUntil = Date.distantPast { didSet { updateGlow() } }

    var glowShown = false

    // Fades: 0.25 s in, 0.6 s out. orderOut only once a fade-out has finished, and not if ON came back meanwhile. A HIDE
    // (a capture is about to be taken) goes at once.
    func updateGlow() {
        let held = Date() < glowHideUntil
        let want = glowOn && !held
        if held {
            glowShown = false
            for win in glowWindows where win.isVisible { win.alphaValue = 0; win.orderOut(nil) }
            return
        }
        if want == glowShown { return }
        glowShown = want
        for win in glowWindows {
            if want {
                if !win.isVisible { win.alphaValue = 0; win.orderFrontRegardless() }
                NSAnimationContext.runAnimationGroup({ ctx in
                    ctx.duration = 0.25
                    win.animator().alphaValue = 1
                })
            } else if win.isVisible {
                NSAnimationContext.runAnimationGroup({ ctx in
                    ctx.duration = 0.6
                    win.animator().alphaValue = 0
                }, completionHandler: { [weak self] in
                    if self?.glowShown == false { win.orderOut(nil) }
                })
            }
        }
    }

    func glow() {
        let color = option("--color", "#f59e0b")
        let thickness = CGFloat(Double(option("--thickness", "80")) ?? 80)
        let period = (Double(option("--period", "1600")) ?? 1600) / 1000
        let minAlpha = Float((Double(option("--min-alpha", "60")) ?? 60) / 255)
        let peak = CGFloat((Double(option("--peak-alpha", "200")) ?? 200) / 255)
        let edge = hexColor(color, alpha: peak).cgColor
        let clear = hexColor(color, alpha: 0).cgColor

        for screen in NSScreen.screens {
            let f = screen.frame
            let win = NSWindow(contentRect: f, styleMask: .borderless, backing: .buffered, defer: false)
            win.isOpaque = false
            win.backgroundColor = .clear
            win.hasShadow = false
            win.ignoresMouseEvents = true // click-through
            win.level = .statusBar // above apps and the menu bar, below the pill (.screenSaver)
            win.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            win.sharingType = .none // for the person at the screen only: not in a screenshot
            let view = NSView(frame: NSRect(origin: .zero, size: f.size))
            view.wantsLayer = true
            let root = CALayer()
            root.frame = view.bounds
            let t = min(thickness, f.width / 2, f.height / 2)
            let w = f.width, h = f.height
            // Layer unit coordinates on macOS: (0,0) is bottom-left.
            let bands: [(CGRect, CGPoint, CGPoint)] = [
                (CGRect(x: 0, y: h - t, width: w, height: t), CGPoint(x: 0.5, y: 1), CGPoint(x: 0.5, y: 0)), // top
                (CGRect(x: 0, y: 0, width: w, height: t), CGPoint(x: 0.5, y: 0), CGPoint(x: 0.5, y: 1)),     // bottom
                (CGRect(x: 0, y: 0, width: t, height: h), CGPoint(x: 0, y: 0.5), CGPoint(x: 1, y: 0.5)),     // left
                (CGRect(x: w - t, y: 0, width: t, height: h), CGPoint(x: 1, y: 0.5), CGPoint(x: 0, y: 0.5)), // right
            ]
            for (rect, start, end) in bands {
                let g = CAGradientLayer()
                g.frame = rect
                g.colors = [edge, clear]
                g.startPoint = start
                g.endPoint = end
                root.addSublayer(g)
            }
            let pulse = CABasicAnimation(keyPath: "opacity")
            pulse.fromValue = minAlpha
            pulse.toValue = Float(1)
            pulse.duration = period / 2
            pulse.autoreverses = true
            pulse.repeatCount = .infinity
            pulse.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            root.add(pulse, forKey: "pulse")
            view.layer?.addSublayer(root)
            win.contentView = view
            win.setFrame(f, display: false)
            glowWindows.append(win)   // starts hidden: ON shows it
            windows.append(win)
        }
        listenForCommands()   // stdin: ON / OFF / HIDE <ms>, and its EOF ends the glow
        // A HIDE runs out by itself: the glow comes back if it is still wanted.
        timer = commonTimer(0.1) { [weak self] _ in self?.updateGlow() }
    }
}

let mode = CommandLine.arguments.dropFirst().first ?? ""
if mode == "wraptest" {
    // Test only (pill-text.system.test.ts): the thread's line breaking with the fixed measure. Cases come in on stdin as JSON
    // [{t, w, l}], the rows of each go out as JSON. Nothing is drawn.
    var rowsOut: [[String]] = []
    let input = FileHandle.standardInput.readDataToEndOfFile()
    if let cases = (try? JSONSerialization.jsonObject(with: input, options: [])) as? [[String: Any]] {
        for c in cases {
            let text = (c["t"] as? String) ?? ""
            let w = CGFloat((c["w"] as? NSNumber)?.doubleValue ?? 0)
            let l = CGFloat((c["l"] as? NSNumber)?.doubleValue ?? 0)
            rowsOut.append(wrapRows(text, width: w, labelW: l, measure: testMeasure))
        }
    }
    if let data = try? JSONSerialization.data(withJSONObject: rowsOut, options: []) { FileHandle.standardOutput.write(data) }
    exit(0)
}
guard mode == "pill" || mode == "outline" || mode == "glow" else {
    FileHandle.standardError.write("usage: overlay pill | outline [--color #RRGGBB] | glow\n".data(using: .utf8)!)
    exit(2)
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let overlay = Overlay(mode: mode)
app.delegate = overlay
app.run()
