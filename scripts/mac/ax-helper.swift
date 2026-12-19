// ax-helper.swift — macOS accessibility straight from the AX C API.
//
// One short-lived process per question. It prints ONE JSON object and exits 0, even
// when the question could not be answered: {"ok":false,"kind":…,"error":…}. The
// protocol is documented in src/platform/mac-ax.ts, which also falls back to the old
// osascript/JXA scripts while this binary is not built (or when swiftc is missing).
//
// Why this exists: JXA/System Events pays one Apple Event per attribute, so a window
// list took 9–10 s, a Calculator tree 25 s — long enough to blow the 8 s / 12 s
// timeouts, whose errors were swallowed into "Windows (0)" and "empty a11y tree".
// The AX C API reads the same data in tens of milliseconds, and it also sees what
// System Events cannot:
//   · AXIdentifier   — SwiftUI controls (the macOS 26 Calculator) expose nothing else
//   · AXFocusedWindow / AXMainWindow — the window that really has the keyboard
//   · NSWorkspace    — the system dialog or lock screen that owns the keyboard while
//                      System Events still names the app behind it
//
// Usage:
//   ax-helper windows   [--timeout-ms N]
//   ax-helper active    [--timeout-ms N]
//   ax-helper frontmost [--timeout-ms N]
//   ax-helper apps      [--name S] [--timeout-ms N]
//   ax-helper focused   [--pid N] [--timeout-ms N]
//   ax-helper tree      [--pid N] [--max-depth N] [--max-nodes N] [--timeout-ms N]
//   ax-helper find      [--pid N] [--name S] [--role R] [--id S] [--max-results N] [--timeout-ms N]
//   ax-helper invoke    [--pid N] --action A [--name S] [--role R] [--id S] [--value V] [--timeout-ms N]
//   ax-helper type      --text S [--timeout-ms N]   (types into whatever has the keyboard; send --text via --args-stdin)
//   ax-helper key       --code N [--mods command,shift,option,control] [--phase tap|down|up] [--us-layout 1] [--timeout-ms N]
//   (every command also takes --ax-timeout-ms N: how long ONE call to ONE app may block, and
//    --args-stdin 1: read name / id / value / … as one JSON object of strings from stdin instead of argv — argv is
//    readable by every process on the Mac while this one runs)
//
// Secure text fields: their value is never read out of the process.
import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CoreGraphics
import Foundation

// MARK: - Output

func emit(_ object: [String: Any]) -> Never {
    let fallback = Data("{\"ok\":false,\"kind\":\"failed\",\"error\":\"could not encode the reply\"}".utf8)
    let data = (try? JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes])) ?? fallback
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
    exit(0)
}

func fail(_ kind: String, _ message: String) -> Never {
    emit(["ok": false, "kind": kind, "error": message])
}

// MARK: - Arguments and budgets

var argv = Array(CommandLine.arguments.dropFirst())
let command = argv.isEmpty ? "" : argv.removeFirst()
var opts: [String: String] = [:]
do {
    var i = 0
    while i < argv.count {
        let a = argv[i]
        if a.hasPrefix("--") {
            // Every option takes a value, and a value may itself start with "--" ("--- notes", "--force"): the next token is the value.
            let key = String(a.dropFirst(2))
            if i + 1 < argv.count { opts[key] = argv[i + 1]; i += 2 } else { opts[key] = ""; i += 1 }
        } else { i += 1 }
    }
}

// --args-stdin 1: what the caller typed or searches for (name, id, value) arrives as ONE JSON object on stdin. Anything that
// is not a string is ignored; unreadable input is a failed reply, never a guess.
if opts["args-stdin"] != nil {
    let data = FileHandle.standardInput.readDataToEndOfFile()
    guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
        fail("failed", "--args-stdin: stdin is not a JSON object")
    }
    for (key, value) in object { if let text = value as? String { opts[key] = text } }
}

let startedAt = Date()
let budgetMs = Int(opts["timeout-ms"] ?? "") ?? 8000
let deadline = startedAt.addingTimeInterval(Double(budgetMs) / 1000)
func timeUp() -> Bool { Date() >= deadline }
func elapsedMs() -> Int { Int(Date().timeIntervalSince(startedAt) * 1000) }
/// One call to one app may block this long (the AX default is 6 s — a single hung app would eat the whole budget).
let axTimeout: Float = Float(Double(opts["ax-timeout-ms"] ?? "") ?? 1500) / 1000
// AXUIElementSetMessagingTimeout on an app element covers THAT element only ("not … other accessibility objects"), so a
// limit set per app never reached its windows and descendants — they kept the OS default (1.5 s here, 6 s on older macOS).
// The system-wide element sets it for every call this process makes.
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), axTimeout)
let ownPid = getpid()
/// clawdcursor's own windows are never "the active window". The overlay is cached as clawd-overlay-<hash>.
func isOwnProcessName(_ name: String) -> Bool {
    name.hasPrefix("clawd-overlay") || name == "ClawdCursorHost" || name == "ClawdCursor"
}

// MARK: - Session

func screenLocked() -> Bool {
    guard let d = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
    return (d["CGSSessionScreenIsLocked"] as? NSNumber)?.boolValue ?? false
}

/// Behind the lock screen every app's AX tree is an empty shell — reading it would return garbage, not an error.
func requireUsableSession() {
    if screenLocked() { fail("locked", "the screen is locked (the lock screen, loginwindow, owns the display and keyboard)") }
    if !AXIsProcessTrusted() { fail("permission", "Accessibility permission is not granted to the app running clawdcursor") }
}

// MARK: - Reading attributes

func appElement(_ pid: pid_t) -> AXUIElement {
    let el = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(el, axTimeout)
    return el
}

func copyAttr(_ el: AXUIElement, _ name: String) -> (value: CFTypeRef?, error: AXError) {
    var v: CFTypeRef?
    let r = AXUIElementCopyAttributeValue(el, name as CFString, &v)
    return (r == .success ? v : nil, r)
}

/// Several attributes in ONE round trip. Missing attributes are simply absent; `error` says whether the whole read failed
/// (an element that answers nothing — hung, or gone — is not an element with no attributes).
func multiChecked(_ el: AXUIElement, _ names: [String]) -> (values: [String: CFTypeRef], error: AXError) {
    var out: CFArray?
    let err = AXUIElementCopyMultipleAttributeValues(el, names as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &out)
    guard err == .success, let arr = out as? [AnyObject] else { return ([:], err == .success ? .failure : err) }
    var d: [String: CFTypeRef] = [:]
    for (i, v) in arr.enumerated() where i < names.count {
        if CFGetTypeID(v) == AXValueGetTypeID(), AXValueGetType(v as! AXValue) == .axError { continue }
        d[names[i]] = v
    }
    return (d, .success)
}

func multi(_ el: AXUIElement, _ names: [String]) -> [String: CFTypeRef] { multiChecked(el, names).values }

func str(_ v: CFTypeRef?) -> String? {
    guard let v = v else { return nil }
    let id = CFGetTypeID(v)
    if id == CFStringGetTypeID() { return v as? String }
    if id == CFAttributedStringGetTypeID() { return (v as? NSAttributedString)?.string }
    if id == CFBooleanGetTypeID() { return CFBooleanGetValue((v as! CFBoolean)) ? "1" : "0" }
    if id == CFNumberGetTypeID() { return (v as? NSNumber)?.stringValue }
    if id == CFURLGetTypeID() { return (v as? URL)?.absoluteString }
    return nil
}

func bool(_ v: CFTypeRef?) -> Bool? {
    guard let v = v, CFGetTypeID(v) == CFBooleanGetTypeID() else { return nil }
    return CFBooleanGetValue((v as! CFBoolean))
}

func axPoint(_ v: CFTypeRef?) -> CGPoint? {
    guard let v = v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var out = CGPoint.zero
    return AXValueGetValue(v as! AXValue, .cgPoint, &out) ? out : nil
}

func axSize(_ v: CFTypeRef?) -> CGSize? {
    guard let v = v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var out = CGSize.zero
    return AXValueGetValue(v as! AXValue, .cgSize, &out) ? out : nil
}

/// Frames can be absurd (CGRectInfinite): Int(x.rounded()) would trap past Int.max, so clamp to what any screen could hold.
func finite(_ x: CGFloat) -> Int { x.isFinite ? Int(max(-1_000_000, min(1_000_000, x)).rounded()) : 0 }

func rect(_ p: CGPoint?, _ s: CGSize?) -> [String: Int] {
    ["x": finite(p?.x ?? 0), "y": finite(p?.y ?? 0), "width": finite(s?.width ?? 0), "height": finite(s?.height ?? 0)]
}

func isElement(_ v: CFTypeRef?) -> Bool { v != nil && CFGetTypeID(v!) == AXUIElementGetTypeID() }

func policyName(_ app: NSRunningApplication) -> String {
    switch app.activationPolicy {
    case .regular: return "regular"
    case .accessory: return "accessory"
    default: return "prohibited"
    }
}

// MARK: - Applications and windows

/// Real apps announce themselves ("finished launching") within moments. WebKit's Web Content / Networking
/// processes (XPC services) and Electron's renderer helpers never do, never answer accessibility queries, and
/// System Events never listed them — reading them only costs a full timeout each and adds "not responding" noise.
/// `allowLaunching` keeps an app that started in the last 30 s: the launch check wants to see that one coming up.
func isRealApp(_ app: NSRunningApplication, allowLaunching: Bool) -> Bool {
    if app.bundleURL?.pathExtension == "xpc" { return false }
    if app.isFinishedLaunching { return true }
    guard allowLaunching, let started = app.launchDate else { return false }
    return Date().timeIntervalSince(started) < 30
}

/// clawdcursor's own processes (the overlay, cached as clawd-overlay-<hash>, and the native host) are not apps to list or drive.
func candidateApps(allowLaunching: Bool = false) -> [NSRunningApplication] {
    NSWorkspace.shared.runningApplications.filter {
        !$0.isTerminated && $0.activationPolicy != .prohibited && $0.processIdentifier != ownPid
            && !isOwnProcessName($0.localizedName ?? "") && isRealApp($0, allowLaunching: allowLaunching)
    }
}

/// The topmost window of an ordinary app, front to back — the answer when our own overlay holds NSWorkspace's "frontmost".
func topmostRegularApp() -> NSRunningApplication? {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
    for w in list {
        guard (w[kCGWindowLayer as String] as? Int) == 0, let pid = w[kCGWindowOwnerPID as String] as? Int32, pid != ownPid,
              let app = NSRunningApplication(processIdentifier: pid), app.activationPolicy == .regular,
              !isOwnProcessName(app.localizedName ?? "") else { continue }
        return app
    }
    return nil
}

/// Windows of `apps` that sit on another Space (#278). The accessibility API only shows the windows of the Space on screen,
/// so they are missing from `windows`; CGWindowList still has them (off screen), and the WindowServer's private Spaces calls
/// say where they are. Looked up at run time: nil when this macOS does not have them — then nothing is claimed either way.
func windowsOnOtherSpaces(_ apps: [NSRunningApplication]) -> [[String: Any]]? {
    typealias MainConnection = @convention(c) () -> Int32
    typealias ActiveSpace = @convention(c) (Int32) -> UInt64
    typealias SpacesForWindows = @convention(c) (Int32, Int32, CFArray) -> Unmanaged<CFArray>?
    guard let handle = dlopen(nil, RTLD_NOW),
          let c = dlsym(handle, "CGSMainConnectionID"), let a = dlsym(handle, "CGSGetActiveSpace"),
          let s = dlsym(handle, "CGSCopySpacesForWindows"),
          let list = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
    else { return nil }
    let conn = unsafeBitCast(c, to: MainConnection.self)()
    let active = unsafeBitCast(a, to: ActiveSpace.self)(conn)
    let spacesOf = unsafeBitCast(s, to: SpacesForWindows.self)
    let byPid = Dictionary(apps.filter { $0.activationPolicy == .regular && !$0.isHidden }.map { ($0.processIdentifier, $0) },
                           uniquingKeysWith: { a, _ in a })
    var out: [[String: Any]] = []
    for w in list {
        guard (w[kCGWindowLayer as String] as? Int) == 0, (w[kCGWindowIsOnscreen as String] as? Bool) != true,
              ((w[kCGWindowAlpha as String] as? Double) ?? 1) > 0,
              let pid = w[kCGWindowOwnerPID as String] as? Int32, let app = byPid[pid],
              let id = w[kCGWindowNumber as String] as? Int,
              let b = w[kCGWindowBounds as String] as? [String: Double],
              (b["Width"] ?? 0) >= 80, (b["Height"] ?? 0) >= 80,
              let spaces = spacesOf(conn, 0x7, [id] as CFArray)?.takeRetainedValue() as? [NSNumber],
              !spaces.isEmpty, !spaces.contains(where: { $0.uint64Value == active })
        else { continue }
        var d: [String: Any] = ["processName": app.localizedName ?? "unknown", "processId": Int(pid)]
        if let t = w[kCGWindowName as String] as? String, !t.isEmpty { d["title"] = t }
        out.append(d)
    }
    return out
}

/// NSWorkspace's frontmost application (which, unlike System Events, includes system dialogs).
func activeApplication() -> NSRunningApplication? {
    guard let front = NSWorkspace.shared.frontmostApplication else { return nil }
    if isOwnProcessName(front.localizedName ?? "") { return topmostRegularApp() ?? front }
    return front
}

func targetApplication() -> NSRunningApplication {
    if let p = opts["pid"], !p.isEmpty {
        guard let pid = Int32(p), let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated else {
            fail("failed", "no such process: \(p)")
        }
        return app
    }
    guard let app = activeApplication() else { fail("failed", "there is no frontmost application") }
    return app
}

let windowAttrs = ["AXTitle", "AXPosition", "AXSize", "AXMinimized", "AXSubrole", "AXRole"]

func windowDict(_ w: AXUIElement, _ app: NSRunningApplication) -> [String: Any] {
    let a = multi(w, windowAttrs)
    return [
        "title": str(a["AXTitle"]) ?? "",
        "processName": app.localizedName ?? "unknown",
        "processId": Int(app.processIdentifier),
        "bounds": rect(axPoint(a["AXPosition"]), axSize(a["AXSize"])),
        "isMinimized": bool(a["AXMinimized"]) ?? false,
        "subrole": str(a["AXSubrole"]) ?? "",
    ]
}

/// Titled windows, plus untitled real windows (Calculator's has no title) — but not the
/// untitled helper panels menu-bar apps keep around. An accessory (menu-bar / system UI) app
/// only counts with a real window or a dialog: Notification Center keeps desktop widgets and a
/// full-screen overlay that are windows to the AX API but not something to drive.
func worthListing(_ w: [String: Any], _ app: NSRunningApplication) -> Bool {
    let sub = (w["subrole"] as? String) ?? ""
    let realWindow = ["AXStandardWindow", "AXDialog", "AXSystemDialog"].contains(sub)
    if app.activationPolicy != .regular && !realWindow { return false }
    if !((w["title"] as? String) ?? "").isEmpty { return true }
    let b = w["bounds"] as? [String: Int] ?? [:]
    return realWindow && (b["width"] ?? 0) >= 40 && (b["height"] ?? 0) >= 40
}

/// How one app read went. A call that waited out the whole messaging timeout means the app is hung (`unresponsive`). Running
/// out of the overall time budget is NOT that: it leaves an app unread (never reached) or `partial` (cut short) — a sign the
/// Mac was slow, not that anything is wrong with the app.
enum AppRead { case windows([[String: Any]]), partial([[String: Any]]), unresponsive }

func readWindows(of app: NSRunningApplication) -> AppRead {
    let el = appElement(app.processIdentifier)
    let t0 = Date()
    let (value, err) = copyAttr(el, "AXWindows")
    if err != .success {
        let waited = Date().timeIntervalSince(t0)
        // Quick refusals (app without accessibility support) are ordinary; only a full timeout is a hang.
        return waited >= Double(axTimeout) * 0.8 && err == .cannotComplete ? .unresponsive : .windows([])
    }
    var out: [[String: Any]] = []
    for w in (value as? [AXUIElement]) ?? [] {
        if timeUp() { return .partial(out) }
        let t1 = Date()
        let d = windowDict(w, app)
        // Answered the list, then took a whole messaging timeout on one window: it is stalling.
        if Date().timeIntervalSince(t1) >= Double(axTimeout) * 0.8 { return .unresponsive }
        out.append(d)
    }
    return .windows(out)
}

struct AppReads {
    /// Windows read, by pid.
    var windows: [Int: [[String: Any]]] = [:]
    /// Apps that waited out a whole messaging timeout: hung.
    var unresponsive: [[String: Any]] = []
    /// Apps the time budget never reached, or cut short. Nothing is wrong with them — the list is just incomplete.
    var skipped: [[String: Any]] = []
}

/// Fan out across apps: one hung app costs its own timeout, not everyone's.
func readAllApps(_ apps: [NSRunningApplication]) -> AppReads {
    let lock = NSLock()
    var reads = AppReads()
    DispatchQueue.concurrentPerform(iterations: apps.count) { i in
        let app = apps[i]
        let who: [String: Any] = ["processId": Int(app.processIdentifier), "processName": app.localizedName ?? "unknown"]
        if timeUp() {
            lock.lock(); reads.skipped.append(who); lock.unlock()
            return
        }
        let read = readWindows(of: app)
        lock.lock()
        switch read {
        case .windows(let ws): reads.windows[Int(app.processIdentifier)] = ws
        case .partial(let ws): reads.windows[Int(app.processIdentifier)] = ws; reads.skipped.append(who)
        case .unresponsive: reads.unresponsive.append(who)
        }
        lock.unlock()
    }
    return reads
}

/// The window that has the keyboard: the app's focused window, else its main window, else the first one.
func keyWindow(_ app: AXUIElement) -> (window: AXUIElement?, source: String, hung: Bool) {
    let t0 = Date()
    var sawCannotComplete = false
    for (attr, source) in [("AXFocusedWindow", "AXFocusedWindow"), ("AXMainWindow", "AXMainWindow")] {
        let (v, err) = copyAttr(app, attr)
        if let v = v, isElement(v) { return (v as! AXUIElement?, source, false) }
        if err == .cannotComplete { sawCannotComplete = true }
    }
    let (ws, err) = copyAttr(app, "AXWindows")
    if let first = (ws as? [AXUIElement])?.first { return (first, "AXWindows", false) }
    if err == .cannotComplete { sawCannotComplete = true }
    return (nil, "none", sawCannotComplete && Date().timeIntervalSince(t0) >= Double(axTimeout) * 0.8)
}

// MARK: - Roles

let leafRoles: Set<String> = [
    "AXButton", "AXStaticText", "AXTextField", "AXTextArea", "AXCheckBox", "AXRadioButton", "AXImage", "AXSlider",
    "AXValueIndicator", "AXIncrementor", "AXPopUpButton", "AXMenuButton", "AXScrollBar", "AXBusyIndicator",
    "AXProgressIndicator", "AXColorWell", "AXSplitter", "AXDisclosureTriangle", "AXSearchField", "AXComboBox",
]
/// Kept even without a name: you can act on them.
let alwaysKeepRoles: Set<String> = [
    "AXButton", "AXTextField", "AXTextArea", "AXComboBox", "AXCheckBox", "AXRadioButton", "AXLink", "AXMenuItem",
    "AXPopUpButton", "AXMenuButton", "AXSearchField", "AXSlider", "AXTab", "AXSwitch", "AXDisclosureTriangle",
    "AXColorWell", "AXIncrementor", "AXWebArea", "AXTable", "AXOutline", "AXList", "AXToolbar", "AXTabGroup",
    "AXRadioGroup", "AXSheet", "AXMenu", "AXSegmentedControl",
]
/// Controls whose label is often a child AXStaticText rather than their own title.
let labelPeekRoles: Set<String> = ["AXButton", "AXCheckBox", "AXRadioButton", "AXMenuItem", "AXTab", "AXLink", "AXPopUpButton"]

/// A leaf's children are decoration, except what it has put on screen: an open popover, or the list of an open pop-up button (an
/// AXMenu). AppKit hangs both under the control that presented them; a closed pop-up has no menu child, so nothing is added to a
/// tree until a list is really showing - and then its options (Alpha / Beta / Gamma) can be found and chosen.
/// Within the time budget: a leaf can have many children (a text area's runs), each a round-trip to a possibly hung app.
func presentedPopovers(_ kids: [AXUIElement]) -> [AXUIElement] { kids.filter { !timeUp() && ["AXPopover", "AXMenu"].contains(str(copyAttr($0, "AXRole").value) ?? "") } }

/// AppKit stamps generated ids ("_NS:833") on unlabeled elements; a node is not worth keeping just for one.
func isGeneratedIdentifier(_ id: String) -> Bool {
    id.hasPrefix("_NS:") && id.dropFirst(4).allSatisfy { $0.isNumber }
}

func normRole(_ r: String) -> String {
    var s = r.lowercased().replacingOccurrences(of: " ", with: "")
    if s.hasPrefix("ax") { s = String(s.dropFirst(2)) }
    return s
}

// MARK: - Tree

struct Walk {
    var nodes = 0
    let maxNodes: Int
    let maxDepth: Int
    var cut: String? = nil
    /// Elements that answered nothing (a hung subtree): the tree is real but incomplete.
    var unreadable = 0
    /// Set when the window itself could not be read — there is no tree to return.
    var rootError: AXError? = nil
    /// The walk root's area: an unnamed leaf covering a quarter of it is kept (a drawn surface, #356).
    var rootArea: CGFloat = 0
}

let nodeAttrs = [
    "AXRole", "AXSubrole", "AXTitle", "AXDescription", "AXIdentifier", "AXValue", "AXPosition", "AXSize",
    "AXEnabled", "AXFocused", "AXSelected", "AXExpanded", "AXChildren", "AXHelp",
]

func firstStaticTextValue(_ kids: [AXUIElement]) -> String {
    for k in kids.prefix(4) {
        let a = multi(k, ["AXRole", "AXValue", "AXTitle"])
        if str(a["AXRole"]) == "AXStaticText" {
            let t = str(a["AXValue"]) ?? str(a["AXTitle"]) ?? ""
            if !t.isEmpty { return t }
        }
    }
    return ""
}

func buildNode(_ el: AXUIElement, _ depth: Int, _ w: inout Walk) -> [String: Any]? {
    if timeUp() { if w.cut == nil { w.cut = "time" }; return nil }
    if w.nodes >= w.maxNodes { if w.cut == nil { w.cut = "nodes" }; return nil }
    w.nodes += 1

    let (a, readError) = multiChecked(el, nodeAttrs)
    if readError != .success {
        if depth == 0 { w.rootError = readError } else { w.unreadable += 1 }
        return nil
    }
    let role = str(a["AXRole"]) ?? ""
    let subrole = str(a["AXSubrole"]) ?? ""
    let secure = subrole == "AXSecureTextField"
    let title = str(a["AXTitle"]) ?? ""
    let desc = str(a["AXDescription"]) ?? ""
    let ident = str(a["AXIdentifier"]) ?? ""
    let kids = (a["AXChildren"] as? [AXUIElement]) ?? []
    let sz = axSize(a["AXSize"]) ?? .zero
    if depth == 0 { w.rootArea = sz.width * sz.height }
    var name = title.isEmpty ? desc : title
    // A secure field's value never leaves this process — it is not even kept.
    let value: String? = secure ? nil : str(a["AXValue"])

    var children: [[String: Any]] = []
    if depth < w.maxDepth {
        for k in leafRoles.contains(role) ? presentedPopovers(kids) : kids {
            if let c = buildNode(k, depth + 1, &w) { children.append(c) }
            if w.cut == "time" { break }
        }
    }
    // The text on the control beats its identifier as a name: that is what an agent matches against what it sees.
    if name.isEmpty && labelPeekRoles.contains(role) { name = firstStaticTextValue(kids) }
    // The tooltip is the last resort for a control: an icon-only button often has nothing else (not for decoration — web
    // pages map title="" on every div to AXHelp).
    if name.isEmpty && (alwaysKeepRoles.contains(role) || labelPeekRoles.contains(role)) { name = str(a["AXHelp"]) ?? "" }

    let hasValue = !(value ?? "").isEmpty
    // A large unnamed leaf is a drawn surface (a canvas, a board): kept as a role-only node, so read_tree can say so.
    let large = w.rootArea > 0 && sz.width * sz.height >= 0.25 * w.rootArea
    let keep = depth == 0 || !name.isEmpty || (!ident.isEmpty && !isGeneratedIdentifier(ident)) || hasValue
        || alwaysKeepRoles.contains(role) || !children.isEmpty || large
    if !keep { return nil }

    var node: [String: Any] = [
        "name": name,
        "automationId": ident,
        "controlType": role,
        "bounds": rect(axPoint(a["AXPosition"]), axSize(a["AXSize"])),
    ]
    if !subrole.isEmpty { node["subrole"] = subrole }
    if secure { node["secure"] = true } else if hasValue, let v = value { node["value"] = String(v.prefix(500)) }
    if !desc.isEmpty && desc != name { node["description"] = desc }
    // The tooltip, when it says more than the name (it may BE the name: see above).
    if let help = str(a["AXHelp"]), !help.isEmpty, help != name { node["help"] = help }
    if bool(a["AXEnabled"]) == false { node["enabled"] = false }
    if bool(a["AXFocused"]) == true { node["focused"] = true }
    if bool(a["AXSelected"]) == true { node["selected"] = true }
    if let ex = openState(role: role, expanded: a["AXExpanded"], value: a["AXValue"]) { node["expandable"] = true; node["expanded"] = ex }
    if !children.isEmpty { node["children"] = children }
    return node
}

// MARK: - Find / invoke

/// Does `s` start with `w` as a whole word? "Newsletter" only contains "New" (#386).
func wordPrefix(_ s: String, _ w: String) -> Bool {
    guard s.hasPrefix(w) else { return false }
    guard let next = s.dropFirst(w.count).first else { return true }
    return !next.isLetter && !next.isNumber
}

/// A name as it is compared for an exact match: without padding, a label's trailing colon or a trailing ellipsis
/// ("Save As:", "Save As…" and "Save As..." are "Save As").
func nameKey(_ s: String) -> String {
    var t = s.trimmingCharacters(in: .whitespacesAndNewlines)
    var cut = true
    while cut {
        cut = false
        for tail in [":", "\u{2026}", "..."] where t.hasSuffix(tail) && t.count > tail.count {
            t = String(t.dropLast(tail.count)).trimmingCharacters(in: .whitespacesAndNewlines)
            cut = true
        }
    }
    return t
}

struct Hit {
    let element: AXUIElement
    let name: String
    let title: String
    let desc: String
    let ident: String
    let role: String
    let subrole: String
    let depth: Int
    let exact: Bool
    /// One of its names starts with the one asked for ("New document" for "New"): it beats a name that only contains it.
    let prefix: Bool
}

struct Aim {
    let name: String?
    let role: String?
    let id: String?
    var isEmpty: Bool { name == nil && role == nil && id == nil }
}

func currentAim() -> Aim {
    // A name of only spaces is no name: it would substring-match the shallowest control whose label has a space in it.
    func nonEmpty(_ k: String) -> String? { if let v = opts[k], !v.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return v }; return nil }
    return Aim(name: nonEmpty("name"), role: nonEmpty("role"), id: nonEmpty("id"))
}

let searchAttrs = ["AXRole", "AXSubrole", "AXTitle", "AXDescription", "AXIdentifier", "AXChildren", "AXHelp"]

/// Identifiers are compared byte for byte. Swift's `==` calls canonically equivalent strings equal (NFC "é" and NFD "e" + U+0301),
/// while the caller's own `===` does not: such an id would be found here and dropped there.
func sameId(_ a: String, _ b: String) -> Bool { a.utf8.elementsEqual(b.utf8) }

/// What a search collected, and how much of the window it could not read.
struct SearchCtx {
    var hits: [Hit] = []
    /// Elements that answered nothing. A name that is absent from what WAS read may be hiding there.
    var unreadable = 0
}

/// Breadth-first search of one window: shallow matches first, one batched read per element.
func search(_ root: AXUIElement, _ aim: Aim, maxDepth: Int, limit: Int, stopAtExactId: Bool = false, until: Date? = nil, anyOfRoles: Set<String>? = nil, ctx: inout SearchCtx) {
    let wantName = aim.name?.lowercased()
    let wantRole = aim.role.map(normRole)
    var level: [AXUIElement] = [root]
    var depth = 0
    while !level.isEmpty && depth <= maxDepth && !timeUp() && ctx.hits.count < limit && (until == nil || Date() < until!) {
        var next: [AXUIElement] = []
        for el in level {
            if timeUp() || ctx.hits.count >= limit || (until != nil && Date() >= until!) { break }
            let (a, readError) = multiChecked(el, searchAttrs)
            if readError != .success { ctx.unreadable += 1; continue }
            let role = str(a["AXRole"]) ?? ""
            let title = str(a["AXTitle"]) ?? ""
            let desc = str(a["AXDescription"]) ?? ""
            let ident = str(a["AXIdentifier"]) ?? ""
            // A control the tree shows as Button "Save" (its text is a child) must be findable by that name too.
            var label = ""
            if wantName != nil && title.isEmpty && desc.isEmpty && labelPeekRoles.contains(role), let kids = a["AXChildren"] as? [AXUIElement] {
                label = firstStaticTextValue(kids)
            }
            // Same order as the tree: the tooltip names only a control that has no other name.
            let help = title.isEmpty && desc.isEmpty && label.isEmpty ? (str(a["AXHelp"]) ?? "") : ""
            var matches = !role.isEmpty
            var exact = false
            var prefix = false
            if let w = wantName {
                let tl = title.lowercased(), dl = desc.lowercased(), il = ident.lowercased(), ll = label.lowercased(), hl = help.lowercased()
                let wk = nameKey(w)
                exact = !wk.isEmpty && [tl, dl, il, ll, hl].contains { nameKey($0) == wk }
                // Exact also when only a trailing colon or ellipsis differs ("Save As" asked as "Save As..."): then neither holds the other.
                matches = matches && (exact || tl.contains(w) || dl.contains(w) || il.contains(w) || ll.contains(w) || hl.contains(w))
                prefix = [tl, dl, il, ll, hl].contains { wordPrefix($0, w) }
            }
            if let id = aim.id {
                // An identifier is exact, case included: find_element filters this reply with === afterwards, so a looser
                // match here would be found and then silently dropped ("savebutton" finding "SaveButton" and printing nothing).
                matches = matches && sameId(ident, id)
                exact = exact || sameId(ident, id)
            }
            if let r = wantRole { matches = matches && normRole(role).contains(r) }
            if let rs = anyOfRoles { matches = matches && rs.contains(role) }
            if matches {
                ctx.hits.append(Hit(element: el, name: [title, desc, label, help].first(where: { !$0.isEmpty }) ?? "", title: title, desc: desc, ident: ident, role: role,
                                    subrole: str(a["AXSubrole"]) ?? "", depth: depth, exact: exact, prefix: prefix))
                // An identifier names one element; walking the rest of a big window would only cost time.
                if stopAtExactId && exact && aim.name == nil && aim.role == nil { return }
            }
            if let kids = a["AXChildren"] as? [AXUIElement] { next.append(contentsOf: leafRoles.contains(role) ? presentedPopovers(kids) : kids) }
        }
        level = next
        depth += 1
    }
}

/// A window title as compared: format characters (zero-width space, joiners, BOM) removed, whitespace collapsed, lower case.
func titleKey(_ s: String) -> String {
    let kept = String(String.UnicodeScalarView(s.unicodeScalars.filter { $0.properties.generalCategory != .format }))
    return kept.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ").lowercased()
}

/// The windows a find / invoke searches: ONLY the key window when the app has one (the window the agent works in; the names in
/// its other windows must not reach the caller), plus the main window when a panel or palette is key and the document is main.
/// Every window when the app has no key window. `hung`: the app did not answer at all (not "it has no windows").
func windowsToSearch(_ app: NSRunningApplication) -> (windows: [AXUIElement], hung: Bool) {
    let el = appElement(app.processIdentifier)
    let key = keyWindow(el)
    if let k = key.window {
        var out = [k]
        let (m, _) = copyAttr(el, "AXMainWindow")
        if let m = m, isElement(m) { let mw = m as! AXUIElement; if !CFEqual(mw, k) { out.append(mw) } }
        return (out, key.hung)
    }
    let all = (copyAttr(el, "AXWindows").value as? [AXUIElement]) ?? []
    return (all, key.hung)
}

/// How many other windows the app has besides those searched, for a miss to report as a number (a field of the reply, never a
/// sentence with a window title in it). Counts visible standard windows and dialogs only (not minimized ones, palettes or popovers).
func otherWindowCount(_ app: NSRunningApplication, searched: [AXUIElement]) -> Int {
    let all = (copyAttr(appElement(app.processIdentifier), "AXWindows").value as? [AXUIElement]) ?? []
    if searched.isEmpty { return 0 }
    return all.filter { w in
        if searched.contains(where: { CFEqual($0, w) }) { return false }
        let a = multi(w, ["AXSubrole", "AXMinimized"])
        let sub = str(a["AXSubrole"]) ?? ""
        return (sub == "AXStandardWindow" || sub == "AXDialog") && bool(a["AXMinimized"]) != true
    }.count
}

func hitDict(_ h: Hit, pid: Int32) -> [String: Any] {
    let a = multi(h.element, ["AXPosition", "AXSize", "AXValue", "AXEnabled", "AXFocused", "AXSelected", "AXExpanded", "AXHelp"])
    let secure = h.subrole == "AXSecureTextField"
    var d: [String: Any] = [
        "name": h.name, "automationId": h.ident, "controlType": h.role,
        "bounds": rect(axPoint(a["AXPosition"]), axSize(a["AXSize"])),
        "processId": Int(pid),
    ]
    if !h.subrole.isEmpty { d["subrole"] = h.subrole }
    if secure { d["secure"] = true } else if let v = str(a["AXValue"]), !v.isEmpty { d["value"] = String(v.prefix(500)) }
    if bool(a["AXEnabled"]) == false { d["enabled"] = false }
    if bool(a["AXFocused"]) == true { d["focused"] = true }
    if bool(a["AXSelected"]) == true { d["selected"] = true }
    if let help = str(a["AXHelp"]), !help.isEmpty, help != h.name { d["help"] = help }
    // Same rule as the tree: a disclosure triangle's open state is its AXValue, so `state` of a web <summary> is not "not expandable".
    if let open = openState(role: h.role, expanded: a["AXExpanded"], value: a["AXValue"]) { d["expandable"] = true; d["expanded"] = open }
    return d
}

/// Roles each action should land on, best first (set-value must reach the editable field, not the label beside it).
let actionRoles: [String: [String]] = [
    "set-value": ["textfield", "textarea", "combobox", "searchfield", "incrementor"],
    "get-value": ["textfield", "textarea", "combobox", "searchfield", "incrementor", "statictext"],
    "toggle": ["checkbox", "radiobutton", "switch"],
    "click": ["button", "menuitem", "menubuttonitem", "link", "radiobutton", "checkbox", "popupbutton", "cell", "row", "tab"],
    // What can be opened: the triangle or pop-up, not the label that shares its name.
    "expand": ["disclosuretriangle", "popupbutton", "menubutton", "combobox", "button"],
    "collapse": ["disclosuretriangle", "popupbutton", "menubutton", "combobox", "button"],
    // What a scroll is for: the field, not the label that shares its name.
    "scroll-to-visible": ["textfield", "textarea", "combobox", "searchfield", "checkbox", "radiobutton", "popupbutton", "button", "link", "cell", "row", "tab"],
]

func rankHits(_ hits: [Hit], action: String?) -> [Hit] {
    let pref = actionRoles[action ?? ""] ?? []
    func score(_ h: Hit) -> Int {
        let rank = pref.firstIndex(of: normRole(h.role)) ?? -1
        // Exact beats prefix beats substring (#386), then the role the action wants, then the shallower.
        return (h.exact ? 0 : h.prefix ? 500 : 1000) + (rank == -1 ? 100 : rank) * 10 + h.depth
    }
    return hits.enumerated().sorted { (score($0.element), $0.offset) < (score($1.element), $1.offset) }.map { $0.element }
}

/// The window, sheet or web area an element is in (the nearest one above it), as an ambiguous list names it (#382).
func containerOf(_ el: AXUIElement) -> [String: String]? {
    var cur = copyAttr(el, "AXParent").value
    for _ in 0..<60 {
        guard let c = cur, isElement(c) else { return nil }
        let a = multi(c as! AXUIElement, ["AXRole", "AXTitle", "AXDescription", "AXParent"])
        let role = str(a["AXRole"]) ?? ""
        if ["AXWindow", "AXSheet", "AXWebArea", "AXPopover"].contains(role) {
            let title = str(a["AXTitle"]) ?? ""
            return ["name": title.isEmpty ? (str(a["AXDescription"]) ?? "") : title, "controlType": role]
        }
        cur = a["AXParent"]
    }
    return nil
}

func elementRect(_ el: AXUIElement) -> (rect: [String: Int], point: [String: Int])? {
    let a = multi(el, ["AXPosition", "AXSize"])
    guard let p = axPoint(a["AXPosition"]), let s = axSize(a["AXSize"]) else { return nil }
    return (rect(p, s), ["x": finite(p.x + s.width / 2), "y": finite(p.y + s.height / 2)])
}

/// `reason` is the machine-readable kind of miss (not_found | unsupported | invoke_threw | disabled | timeout | no_window |
/// failed); `extra` carries screen-derived values (detail, otherWindows) as fields. The caller classifies by `reason`, never by
/// the words of `error`, which a window title or an app's own message could imitate.
func miss(_ action: String, _ message: String, element el: AXUIElement? = nil, reason: String? = nil, extra: [String: Any] = [:]) -> [String: Any] {
    var r: [String: Any] = ["ok": true, "success": false, "action": action, "error": message]
    if let reason = reason { r["reason"] = reason }
    for (k, v) in extra { r[k] = v }
    if let el = el, let g = elementRect(el) { r["bounds"] = g.rect; r["clickPoint"] = g.point }
    return r
}

/// The helper declined to act and touched nothing — as opposed to trying and failing. Callers that fall back to guessing (a
/// keyboard heuristic that picks the widest field) must not route around it.
func refuse(_ action: String, _ message: String) -> [String: Any] {
    var r = miss(action, message)
    r["refused"] = true
    return r
}

func settable(_ el: AXUIElement, _ attr: String) -> Bool {
    var s: DarwinBoolean = false
    return AXUIElementIsAttributeSettable(el, attr as CFString, &s) == .success && s.boolValue
}

/// AXUIElementPerformAction. The SDK: kAXErrorCannotComplete "does not necessarily mean that the function has failed" — an
/// action that runs a modal loop (a button that opens a panel or an alert) does not return before the timeout. After a full
/// timeout it was started and is still running: report it as pending, not as a failure to click (callers click again).
///
/// A full timeout also looks like that when the app froze in the middle of the action. The two differ in what happens next: a
/// modal loop keeps answering accessibility requests, a frozen app answers nothing. So after a full timeout, one cheap read of
/// the same element: a second full timeout means `hung`.
func press(_ el: AXUIElement, _ action: String = "AXPress") -> (done: Bool, pending: Bool, hung: Bool, code: Int32) {
    let t0 = Date()
    let r = AXUIElementPerformAction(el, action as CFString)
    if r == .success { return (true, false, false, 0) }
    if r == .cannotComplete && Date().timeIntervalSince(t0) >= Double(axTimeout) * 0.8 {
        let t1 = Date()
        let (_, probe) = copyAttr(el, "AXRole")
        let hung = probe == .cannotComplete && Date().timeIntervalSince(t1) >= Double(axTimeout) * 0.8
        return (!hung, !hung, hung, r.rawValue)
    }
    return (false, false, false, r.rawValue)
}

/// The app stopped answering while an action ran: whether the action happened is not known, and neither "pending" nor
/// "could not click" would be true.
func hungDuringAction(_ action: String, _ appName: String) -> Never {
    // `acted`: the only timeout that may have changed something. A timeout while still searching did nothing.
    emit(["ok": false, "kind": "timeout", "acted": true,
          "error": "\(appName) stopped responding while the \(action) was running — it may or may not have been performed"])
}

func pressed(_ action: String, method: String, pending: Bool, extra: [String: Any] = [:]) -> [String: Any] {
    var d = extra
    if pending { d["pending"] = true }
    var r: [String: Any] = ["ok": true, "success": true, "action": action, "method": method]
    if !d.isEmpty { r["data"] = d }
    return r
}

/// A label inside a selectable row. SwiftUI sidebars (System Settings) accept AXPress on the label's text and do nothing: the
/// selection lives on the ROW. Returns that row — only when it can be selected — or nil for any other element.
func selectableRowAbove(_ el: AXUIElement) -> AXUIElement? {
    guard let role = str(copyAttr(el, "AXRole").value), ["AXStaticText", "AXImage", "AXGroup", "AXCell"].contains(role) else { return nil }
    var cur = el
    for _ in 0..<4 {
        guard let p = copyAttr(cur, "AXParent").value, isElement(p) else { return nil }
        let parent = p as! AXUIElement
        if str(copyAttr(parent, "AXRole").value) == "AXRow" { return settable(parent, "AXSelected") ? parent : nil }
        cur = parent
    }
    return nil
}

/// AXSelected, read every 50 ms until it is no longer false or `tries` reads are done. nil: it cannot be read.
func selectedSoon(_ el: AXUIElement, tries: Int) -> Bool? {
    var read: Bool? = nil
    for _ in 0..<tries {
        Thread.sleep(forTimeInterval: 0.05)
        read = bool(copyAttr(el, "AXSelected").value)
        if read != false { break }
    }
    return read
}

/// Set AXSelected on an element that is not a row (a tab, a radio button, a list item) and read it back for ~0.5 s:
/// `selected` true or false is what the element reads afterwards, and it is left out when AXSelected cannot be read.
/// A set that was accepted and changed nothing is followed by ONE AXPress, and the same read.
/// nil: the set was refused, and the caller presses the element instead.
func setSelected(_ el: AXUIElement, action: String, appName: String) -> [String: Any]? {
    guard AXUIElementSetAttributeValue(el, "AXSelected" as CFString, kCFBooleanTrue) == .success else { return nil }
    var read = selectedSoon(el, tries: 10)
    var method = "AXSelected"
    var pending = false
    if read == false {
        let p = press(el)
        if p.hung { hungDuringAction(action, appName) }
        if p.done {
            method = "AXPress"
            pending = p.pending
            // Still running (a modal loop): what the element reads now says nothing yet.
            read = pending ? nil : selectedSoon(el, tries: 10)
        }
    }
    return pressed(action, method: method, pending: pending, extra: read == nil ? [:] : ["selected": read!])
}

/// Select the row and check that it took: the effect, not the call, is the answer. A press that "succeeded" on the label and
/// changed nothing was reported as a click; now a selection that did not happen is a miss, and the caller clicks coordinates.
/// A row that did not take AXSelected is pressed (AXPress) ONCE, and read again, before that miss.
func selectRow(_ row: AXUIElement, action: String, appName: String) -> [String: Any] {
    if bool(copyAttr(row, "AXSelected").value) == true { return pressed(action, method: "AXSelected", pending: false, extra: ["alreadySelected": true, "selected": true]) }
    AXUIElementSetAttributeValue(row, "AXSelected" as CFString, kCFBooleanTrue)
    if selectedSoon(row, tries: 6) == true { return pressed(action, method: "AXSelected", pending: false, extra: ["selected": true]) }
    let p = press(row)
    if p.hung { hungDuringAction(action, appName) }
    if p.done && selectedSoon(row, tries: 6) == true { return pressed(action, method: "AXPress", pending: false, extra: ["selected": true]) }
    return miss(action, "selecting the row did not take effect — click its coordinates instead", element: row)
}

/// The one element scroll-to-visible should act on. Exact-name hits only when there are any. With the caller's last-seen
/// `--bounds x,y,w,h` the nearest hit wins (hits with no position are dropped; a tie is ambiguous); without, a second hit is
/// ambiguous. Never a guess: scrolling the wrong list row or field moves the page under the agent's next click.
func scrollTarget(_ hits: [Hit]) -> (hit: Hit?, error: String?) {
    let exact = hits.filter { $0.exact }
    let named = exact.isEmpty ? hits : exact
    // A label and its field share a name: keep the actionable roles when any hit has one (see actionRoles).
    let pref = actionRoles["scroll-to-visible"] ?? []
    let typed = named.filter { pref.contains(normRole($0.role)) }
    let pool = typed.isEmpty ? named : typed
    guard let spec = opts["bounds"], !spec.isEmpty else {
        if pool.count == 1 { return (pool[0], nil) }
        return (nil, "\(pool.count) elements match that name - refusing to scroll an arbitrary one")
    }
    let n = spec.split(separator: ",").compactMap { Int($0.trimmingCharacters(in: .whitespaces)) }
    if n.count != 4 { return (nil, "bad --bounds \"\(spec)\"") }
    var scored: [(hit: Hit, d: Int)] = []
    for h in pool {
        guard let g = elementRect(h.element) else { continue }
        let r = g.rect
        let d = abs((r["x"] ?? 0) - n[0]) + abs((r["y"] ?? 0) - n[1]) + abs((r["width"] ?? 0) - n[2]) + abs((r["height"] ?? 0) - n[3])
        scored.append((hit: h, d: d))
    }
    scored.sort { $0.d < $1.d }
    guard let best = scored.first else { return (nil, "no element of that name has a position to compare with the one referenced") }
    if scored.count > 1 && scored[1].d == best.d { return (nil, "several elements match that name and position equally - refusing to scroll an arbitrary one") }
    return (best.hit, nil)
}

// MARK: - Expand / collapse

/// A yes/no the way AX spells it: AXExpanded is a CFBoolean; a disclosure triangle's AXValue is a CFBoolean (WebKit) or 0 / 1 (AppKit).
func flag(_ v: CFTypeRef?) -> Bool? {
    guard let v = v else { return nil }
    if CFGetTypeID(v) == CFBooleanGetTypeID() { return CFBooleanGetValue((v as! CFBoolean)) }
    if CFGetTypeID(v) == CFNumberGetTypeID() {
        let n = (v as! NSNumber).intValue
        return n == 1 ? true : n == 0 ? false : nil
    }
    return nil
}

/// Whether an expandable element is open, or nil when it shows no open / closed state. A disclosure triangle keeps it in AXValue
/// (0 closed, 1 open): WebKit's <summary> is one, and its AXExpanded can be read but not set. Everything else uses AXExpanded.
func openState(role: String, expanded: CFTypeRef?, value: CFTypeRef?) -> Bool? {
    if role == "AXDisclosureTriangle", let v = flag(value) { return v }
    return bool(expanded)
}

func openState(_ el: AXUIElement) -> Bool? {
    let a = multi(el, ["AXRole", "AXExpanded", "AXValue"])
    return openState(role: str(a["AXRole"]) ?? "", expanded: a["AXExpanded"], value: a["AXValue"])
}

/// The state changes a moment AFTER the action returns (the app handles it on its own run loop): wait for it rather than report the old one.
func settles(_ el: AXUIElement, to want: Bool, ms: Int = 800) -> Bool {
    let end = Date().addingTimeInterval(Double(ms) / 1000)
    while true {
        if openState(el) == want { return true }
        if Date() >= end { return false }
        usleep(40_000)
    }
}

func actionNames(_ el: AXUIElement) -> [String] {
    var names: CFArray?
    guard AXUIElementCopyActionNames(el, &names) == .success, let list = names as? [String] else { return [] }
    return list
}

/// Poll `cond` until it holds or `ms` has passed.
func waitUntil(_ ms: Int, _ cond: () -> Bool) -> Bool {
    let end = Date().addingTimeInterval(Double(ms) / 1000)
    while true {
        if cond() { return true }
        if Date() >= end { return false }
        usleep(60_000)
    }
}

/// The key the CALLER has said this call may finish with (--allow-key). The caller sends it through the input guard first (stop, the
/// window the agent works in, own UI) and only then calls again with the key allowed: this helper never presses a key on its own say-so.
func keyAllowed(_ key: String) -> Bool { opts["allow-key"] == key }

/// One key press, as a keyboard sends it, to the app in front. Refuses when `pid` is NOT the app in front (a key meant for this
/// element must not land in another app), and when this process may not post keyboard events.
func postKeyToFrontmost(_ code: CGKeyCode, pid: pid_t) -> Bool {
    if #available(macOS 10.15, *), !CGPreflightPostEventAccess() { return false }
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return false }
    let source = CGEventSource(stateID: .hidSystemState)
    for down in [true, false] {
        guard let ev = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down) else { return false }
        ev.flags = []   // a modifier the user happens to hold must not turn Return into something else
        ev.post(tap: .cghidEventTap)
    }
    usleep(20_000)
    return true
}

func focusedElement(_ pid: pid_t) -> AXUIElement? {
    guard let f = copyAttr(appElement(pid), "AXFocusedUIElement").value, isElement(f) else { return nil }
    return (f as! AXUIElement)
}

/// The same element, reached by two routes (a web page hands out a new reference each time): equal references, or the same role,
/// title and rectangle.
func sameElement(_ a: AXUIElement, _ b: AXUIElement) -> Bool {
    if CFEqual(a, b) { return true }
    let attrs = ["AXRole", "AXTitle", "AXPosition", "AXSize"]
    let x = multi(a, attrs), y = multi(b, attrs)
    guard let p = axPoint(x["AXPosition"]), let q = axPoint(y["AXPosition"]), let s = axSize(x["AXSize"]), let t = axSize(y["AXSize"]) else { return false }
    return str(x["AXRole"]) == str(y["AXRole"]) && str(x["AXTitle"]) == str(y["AXTitle"]) && p == q && s == t
}

/// Whether the app's keyboard focus really is this element. A key sent to an app whose focus is elsewhere would press THAT control.
func hasKeyboardFocus(_ el: AXUIElement, pid: pid_t) -> Bool {
    guard let f = focusedElement(pid) else { return false }
    return sameElement(f, el)
}

/// Whether `f` (the app's focused element) is a field that takes text: an AXValue set sent elsewhere can land in it.
func otherFieldFocused(_ f: AXUIElement) -> Bool {
    let role = str(copyAttr(f, "AXRole").value) ?? ""
    return ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"].contains(role)
}

/// Whether the focus is on `container` or inside it (the focus of an open list sits on one of its items).
func focusIsWithin(_ container: AXUIElement, pid: pid_t) -> Bool {
    guard var cur = focusedElement(pid) else { return false }
    for _ in 0..<6 {
        if sameElement(cur, container) { return true }
        guard let p = copyAttr(cur, "AXParent").value, isElement(p) else { return false }
        cur = p as! AXUIElement
    }
    return false
}

let menuHolderRoles: Set<String> = ["AXPopUpButton", "AXMenuButton"]

enum ListKind { case menu, list }

/// What WebKit and AppKit call a list that is page content, not a listbox of options.
let contentListSubroles: Set<String> = ["AXContentList", "AXDefinitionList", "AXDescriptionList"]

struct ShownMenu {
    let element: AXUIElement
    let frame: CGRect
    /// An AXMenu hung under the control itself (AppKit does that for an open pop-up).
    let child: Bool
    /// An AXMenu (items), or an AXList a page draws for a button with aria-haspopup="listbox" (WebKit shows no AXMenu for that).
    let kind: ListKind
}

func frameOf(_ el: AXUIElement) -> CGRect? {
    let a = multi(el, ["AXPosition", "AXSize"])
    guard let p = axPoint(a["AXPosition"]), let s = axSize(a["AXSize"]) else { return nil }
    return CGRect(origin: p, size: s)
}

/// The rectangle of an AXMenu / AXList that is on screen with something in it, or nil (a menu that is merely there, closed, has no size).
func shownListFrame(_ m: AXUIElement, kind: ListKind) -> CGRect? {
    let a = multi(m, ["AXSize", "AXPosition", "AXChildren"])
    guard let s = axSize(a["AXSize"]), s.width > 0, s.height > 0, let p = axPoint(a["AXPosition"]) else { return nil }
    let shown = ((a["AXChildren"] as? [AXUIElement]) ?? []).contains { k in
        let b = multi(k, ["AXRole", "AXSize"])
        if (axSize(b["AXSize"])?.width ?? 0) <= 0 { return false }
        return kind == .list || str(b["AXRole"]) == "AXMenuItem"
    }
    return shown ? CGRect(origin: p, size: s) : nil
}

/// Every menu and list on screen in the control's window, and the ones hung directly under the control. NOT yet "the control's list": a
/// page's always-visible role="menu" navigation, a context menu and another open pop-up are menus too (see ownMenu).
func shownMenus(around el: AXUIElement, pid: pid_t) -> [ShownMenu] {
    var out: [ShownMenu] = []
    func add(_ m: AXUIElement, child: Bool, kind: ListKind) {
        guard let f = shownListFrame(m, kind: kind) else { return }
        if out.contains(where: { CFEqual($0.element, m) || $0.frame == f }) { return }
        out.append(ShownMenu(element: m, frame: f, child: child, kind: kind))
    }
    for k in (copyAttr(el, "AXChildren").value as? [AXUIElement]) ?? [] where str(copyAttr(k, "AXRole").value) == "AXMenu" { add(k, child: true, kind: .menu) }
    var root: AXUIElement? = nil
    if let w = copyAttr(el, "AXWindow").value, isElement(w) { root = (w as! AXUIElement) } else { root = keyWindow(appElement(pid)).window }
    if let r = root {
        var found = SearchCtx()
        search(r, Aim(name: nil, role: nil, id: nil), maxDepth: 10, limit: 120, until: Date().addingTimeInterval(0.8), anyOfRoles: ["AXMenu", "AXList"], ctx: &found)
        // Not a page's own content list (<ul>, <ol>, role="list": subrole AXContentList, or a definition list): one of those next to
        // the control, or around it, is not its pop-up, and collapse would send Escape for a list that was never open.
        for h in found.hits where h.role == "AXMenu" || !contentListSubroles.contains(h.subrole) { add(h.element, child: false, kind: h.role == "AXMenu" ? .menu : .list) }
    }
    return out
}

/// This control's list: a menu hung under the control, or one right next to it (a page's list opens over or under its control).
/// Not "any menu in the window": that would call a page's navigation menu, a context menu or another pop-up's list this control's.
/// `kinds`: which kinds may stand in (a plain AXList counts only where the caller has other evidence - see expandOrCollapse).
func ownMenu(of el: AXUIElement, in menus: [ShownMenu], kinds: Set<ListKind> = [.menu]) -> ShownMenu? {
    if let c = menus.first(where: { $0.child }) { return c }
    guard let f = frameOf(el) else { return nil }
    let zone = f.insetBy(dx: -28, dy: -28)
    return menus.first { kinds.contains($0.kind) && zone.intersects($0.frame) }
}

/// expand / collapse. Every success is something the element was read to have done: an app that accepts a call and ignores it
/// (WebKit: AXPress on a <summary> returns success and does nothing) used to be reported as expanded. AXShowMenu is NOT used: on
/// web content it opens the page's context menu (Reload, Back, ...), and that was reported as "Expanded" too.
///
/// Two things this call never does on its own: press a key (a web <summary> opens on Return, a stuck list closes on Escape) without
/// --allow-key, which the caller passes only after the input guard has agreed; and treat a menu it cannot tie to this control as its list.
func expandOrCollapse(_ action: String, _ h: Hit, pid: pid_t, appName: String) -> [String: Any] {
    let el = h.element
    let want = action == "expand"
    func done(_ method: String) -> [String: Any] {
        var data: [String: Any] = ["expandState": want ? "Expanded" : "Collapsed"]
        if method == "unchanged" { data["expandChanged"] = false }   // the caller says "still expanded", not "(read back ✓) now expanded"
        return ["ok": true, "success": true, "action": action, "method": method, "data": data]
    }
    /// A miss. `acted`: something was pressed or sent, so the caller should clean up with a collapse.
    func missed(_ message: String, acted: Bool = false) -> [String: Any] {
        var r = miss(action, message, element: el)
        if acted { r["data"] = ["acted": true] }
        return r
    }
    /// Not finished: this key would finish it. The caller runs the input guard, then calls again with --allow-key.
    func needsKey(_ key: String) -> [String: Any] {
        var r = miss(action, "it needs the \(key) key to finish; the caller sends it through the input guard", element: el)
        r["data"] = ["needsKey": key]
        return r
    }

    // A pop-up or pull-down button is "expanded" while ITS list shows. Pressing it opens the list (AXPress, in AppKit and WebKit alike).
    if menuHolderRoles.contains(h.role) {
        let before = shownMenus(around: el, pid: pid)
        let mine = ownMenu(of: el, in: before)          // menus only: a plain list standing next to the control is not proof that it is open
        /// Escape, through the caller's input guard, for a list that is still up and is the control's: only to the app in front, with the focus on the control or inside the list.
        func closeWithEscape(_ list: ShownMenu, gone: @escaping () -> Bool) -> [String: Any] {
            guard keyAllowed("Escape") else { return needsKey("Escape") }
            guard hasKeyboardFocus(el, pid: pid) || focusIsWithin(list.element, pid: pid) else {
                return missed("the list of options would not close, and the keyboard focus is not on it, so Escape would go elsewhere", acted: true)
            }
            guard postKeyToFrontmost(53, pid: pid) else {
                return missed("the list of options would not close, and its app is not in front for the Escape key - bring its window forward (window focus) and try again", acted: true)
            }
            if waitUntil(600, gone) { return done("Escape") }
            return missed("the list of options would not close", acted: true)
        }
        if want {
            if mine != nil || openState(el) == true { return done("unchanged") }
            let p = press(el)
            if p.hung { hungDuringAction(action, appName) }
            // Only a list that APPEARED with the press counts, and only if it is this control's (hung under it or next to it - a menu,
            // or the plain list WebKit shows for aria-haspopup="listbox"); or the control saying it is open.
            if p.done && waitUntil(900, {
                if openState(el) == true { return true }
                let fresh = shownMenus(around: el, pid: pid).filter { n in !before.contains { $0.frame == n.frame } }
                return ownMenu(of: el, in: fresh, kinds: [.menu, .list]) != nil
            }) { return done("AXPress") }
            return missed("pressing it did not open a list of options that I could see - if one is open, collapse closes it", acted: p.done)
        }
        if let m = mine {
            AXUIElementPerformAction(m.element, "AXCancel" as CFString)
            if waitUntil(500, { ownMenu(of: el, in: shownMenus(around: el, pid: pid)) == nil }) { return done("AXCancel") }
            return closeWithEscape(m, gone: { ownMenu(of: el, in: shownMenus(around: el, pid: pid)) == nil })
        }
        if openState(el) == true {
            // A list the page draws itself that says so (aria-expanded): pressing the control again closes it.
            let p = press(el)
            if p.hung { hungDuringAction(action, appName) }
            if p.done && settles(el, to: false) { return done("AXPress") }
            return missed("it shows an open list, but pressing it did not close it", acted: p.done)
        }
        // WebKit says nothing about a button with aria-haspopup="listbox" being open: the list standing next to it is the evidence, and
        // Escape - the keyboard way to close a listbox - the way. (Pressing the control again would OPEN a list that is not open.)
        if let l = ownMenu(of: el, in: before, kinds: [.list]) {
            return closeWithEscape(l, gone: { ownMenu(of: el, in: shownMenus(around: el, pid: pid), kinds: [.list]) == nil })
        }
        return done("unchanged")
    }

    let before = openState(el)
    if before == want { return done("unchanged") }

    // 1. The attribute, where the app lets it be set. It has to stick: a set that was accepted and ignored is not an expand.
    if settable(el, "AXExpanded"),
       AXUIElementSetAttributeValue(el, "AXExpanded" as CFString, want ? kCFBooleanTrue : kCFBooleanFalse) == .success,
       settles(el, to: want) { return done("AXExpanded") }

    // 2. The element's own press - for a disclosure triangle (AppKit's presses open). NOT for any other element that merely shows an
    // AXExpanded: WebKit gives plain buttons one (false), and pressing "Confirm" is not expanding anything. Once the press was
    // accepted there is no Return afterwards: the change may show late, and a second toggle would undo it.
    if h.role == "AXDisclosureTriangle" && actionNames(el).contains("AXPress") {
        let p = press(el)
        if p.hung { hungDuringAction(action, appName) }
        if p.done {
            if settles(el, to: want) { return done("AXPress") }
            return missed("pressed it, but it did not \(action)", acted: true)
        }
    }

    // 3. The keyboard. A web <summary> lists no AXPress (pressing it does nothing) and its AXExpanded is read-only: what opens it is
    // focus + Return - once the caller has run the input guard, with this app in front and its focus really on the element.
    if h.role == "AXDisclosureTriangle" {
        guard keyAllowed("Return") else { return needsKey("Return") }
        let previous = focusedElement(pid)
        func restoreFocus() { if let p = previous { AXUIElementSetAttributeValue(p, "AXFocused" as CFString, kCFBooleanTrue) } }
        let focused = AXUIElementSetAttributeValue(el, "AXFocused" as CFString, kCFBooleanTrue) == .success
        usleep(60_000)
        guard focused && hasKeyboardFocus(el, pid: pid) else {
            restoreFocus()
            return missed("could not move the keyboard focus to it - bring its window forward (window focus) and try again, or click it")
        }
        guard postKeyToFrontmost(36, pid: pid) else {
            restoreFocus()
            return missed("its app is not in front for the Return key (or this process may not post keyboard events) - bring its window forward (window focus) and try again, or click it")
        }
        if settles(el, to: want) { return done("AXFocused+Return") }
        restoreFocus()
        return missed("pressed Return on it, but it did not \(action)", acted: true)
    }
    return missed(before == nil
        ? "the element cannot be \(want ? "expanded" : "collapsed") through accessibility: it shows no open / closed state to set or check"
        : "the element shows an open / closed state, but accessibility cannot set it - if pressing it opens or closes it, use invoke")
}

func perform(_ action: String, _ h: Hit, pid: pid_t, appName: String) -> [String: Any] {
    let el = h.element
    switch action {
    case "click":
        if let row = selectableRowAbove(el) { return selectRow(row, action: action, appName: appName) }
        let p = press(el)
        if p.hung { hungDuringAction(action, appName) }
        if p.done { return pressed(action, method: "AXPress", pending: p.pending) }
        return miss(action, "the element does not support AXPress (AXError \(p.code)) — click its coordinates instead", element: el, reason: "unsupported", extra: ["cascade": true])
    case "focus":
        let r = AXUIElementSetAttributeValue(el, "AXFocused" as CFString, kCFBooleanTrue)
        return r == .success ? ["ok": true, "success": true, "action": action] : miss(action, "could not focus the element (AXError \(r.rawValue))", element: el)
    case "set-value":
        guard let v = opts["value"] else { return miss(action, "set-value needs --value") }
        if h.subrole == "AXSecureTextField" { return refuse(action, "refusing to write to a secure text field") }
        if !settable(el, "AXValue") { return miss(action, "the element's value is not settable", element: el) }
        // WebKit applies an AXValue set to the FOCUSED field, whatever element it is sent to (live, Safari: a set on
        // "Full name" changed the focused "Email"). So the focus goes to this field first; when another text field keeps
        // it, nothing is set: the value would land there.
        if !hasKeyboardFocus(el, pid: pid) {
            if settable(el, "AXFocused") {
                _ = AXUIElementSetAttributeValue(el, "AXFocused" as CFString, kCFBooleanTrue)
                usleep(60_000)
            }
            if !hasKeyboardFocus(el, pid: pid), let f = focusedElement(pid), otherFieldFocused(f) {
                return miss(action, "another text field has the keyboard focus and would take the value, and the focus could not be moved to this one", element: el, reason: "focus")
            }
        }
        // A stepper (AXIncrementor) holds a number, not text.
        var newValue: CFTypeRef = v as CFString
        if h.role == "AXIncrementor", let n = Double(v) { newValue = NSNumber(value: n) }
        let r = AXUIElementSetAttributeValue(el, "AXValue" as CFString, newValue)
        return r == .success ? ["ok": true, "success": true, "action": action, "method": "AXValue", "value": v] : miss(action, "could not set the value (AXError \(r.rawValue))", element: el)
    case "get-value":
        if h.subrole == "AXSecureTextField" { return refuse(action, "the element is a secure text field — its value is withheld") }
        let a = multi(el, ["AXValue", "AXTitle", "AXDescription"])
        // A text field's value is its AXValue, "" when it is empty: never its title or description (an empty web field
        // "Your name" read back as "Your name", and a set that did nothing could not be told from one that worked).
        // `readable`: the value itself was read. false: the element has no value (the reply is its NAME), or it did not answer.
        let holdsText = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXIncrementor"].contains(h.role)
        if let v = str(a["AXValue"]), holdsText || !v.isEmpty {
            return ["ok": true, "success": true, "action": action, "value": v, "method": "AXValue", "readable": true]
        }
        if !holdsText {
            for key in ["AXTitle", "AXDescription"] {
                if let v = str(a[key]), !v.isEmpty { return ["ok": true, "success": true, "action": action, "value": v, "method": "name", "readable": false] }
            }
        }
        return ["ok": true, "success": true, "action": action, "value": "", "method": "empty", "readable": false]
    case "expand", "collapse":
        return expandOrCollapse(action, h, pid: pid, appName: appName)
    case "scroll-to-visible":
        // Scrolls the element's enclosing scroll area; sends no input and raises no window. The reply carries where the
        // element is NOW — the caller checks that it is on screen.
        let p = press(el, "AXScrollToVisible")
        if p.hung { hungDuringAction(action, appName) }
        if !p.done { return miss(action, "the element does not support AXScrollToVisible (AXError \(p.code))", element: el, reason: "unsupported") }
        Thread.sleep(forTimeInterval: 0.15)
        // name and role: what was scrolled, so the caller can check it is the element it meant.
        var r = pressed(action, method: "AXScrollToVisible", pending: false, extra: ["name": h.name, "role": h.role])
        if let g = elementRect(el) { r["bounds"] = g.rect }
        return r
    case "toggle":
        let beforeValue = str(copyAttr(el, "AXValue").value)
        let p = press(el)
        if p.hung { hungDuringAction(action, appName) }
        if !p.done { return miss(action, "the element does not support toggle (no AXPress; AXError \(p.code))", element: el, reason: "unsupported") }
        if p.pending { return pressed(action, method: "AXPress", pending: true, extra: ["toggleState": "unknown"]) }
        // Apps update AXValue after the press returns: read it back until it differs from before, or ~0.5 s.
        var after = beforeValue
        for _ in 0..<10 {
            Thread.sleep(forTimeInterval: 0.05)
            after = str(copyAttr(el, "AXValue").value)
            if after != beforeValue { break }
        }
        // AXValue 2 is a mixed checkbox: it was reported "On".
        let state = after == "0" ? "Off" : after == "1" ? "On" : after == "2" ? "Indeterminate" : "unknown"
        return ["ok": true, "success": true, "action": action, "method": "AXPress", "data": ["toggleState": state, "toggleChanged": after != beforeValue]]
    case "select":
        if let row = selectableRowAbove(el) { return selectRow(row, action: action, appName: appName) }
        if settable(el, "AXSelected"), let done = setSelected(el, action: action, appName: appName) { return done }
        let p = press(el)
        if p.hung { hungDuringAction(action, appName) }
        if p.done { return pressed(action, method: "AXPress", pending: p.pending) }
        return miss(action, "the element does not support select (no AXSelected / AXPress)", element: el, reason: "unsupported")
    default:
        return miss(action, "unknown action: \(action)")
    }
}

// MARK: - Commands

/// The largest on-screen window of --pid (layer 0, not minimized, on this Space; "on screen" includes a window that others
/// cover): its CGWindowID and bounds in points, top-left origin, for capturing it by itself (screenshot-helper <windowId>).
/// Window numbers, owners and bounds need no permission; the title only comes with Screen Recording.
func cmdWindowOf() -> Never {
    guard let pid = Int32(opts["pid"] ?? ""), pid > 0 else { fail("failed", "window-of: needs --pid") }
    let list = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
    var best: [String: Any]? = nil
    var bestArea = 0.0
    for w in list {
        guard (w[kCGWindowOwnerPID as String] as? Int32) == pid, (w[kCGWindowLayer as String] as? Int) == 0,
              ((w[kCGWindowAlpha as String] as? Double) ?? 1) > 0,
              let id = w[kCGWindowNumber as String] as? Int,
              let b = w[kCGWindowBounds as String] as? [String: Double] else { continue }
        let width = b["Width"] ?? 0, height = b["Height"] ?? 0
        guard width > 0, height > 0, width * height > bestArea else { continue }
        bestArea = width * height
        var d: [String: Any] = ["id": id, "x": b["X"] ?? 0, "y": b["Y"] ?? 0, "width": width, "height": height]
        if let t = w[kCGWindowName as String] as? String, !t.isEmpty { d["title"] = t }
        if let name = NSRunningApplication(processIdentifier: pid)?.localizedName { d["processName"] = name }
        best = d
    }
    if let found = best { emit(["ok": true, "window": found]) }
    emit(["ok": true, "window": NSNull()])
}

func cmdFrontmost() -> Never {
    let locked = screenLocked()
    guard let app = NSWorkspace.shared.frontmostApplication else {
        emit(["ok": true, "locked": locked, "frontmost": NSNull()])
    }
    var windows: [[String: Any]] = []
    // Only a non-ordinary app can be a dialog that owns the keyboard; read what it shows so the caller can tell.
    if !locked && app.activationPolicy != .regular && AXIsProcessTrusted() {
        let el = appElement(app.processIdentifier)
        for w in ((copyAttr(el, "AXWindows").value as? [AXUIElement]) ?? []).prefix(6) {
            if timeUp() { break }
            let a = multi(w, ["AXTitle", "AXSubrole", "AXRole", "AXModal"])
            var d: [String: Any] = ["title": str(a["AXTitle"]) ?? "", "subrole": str(a["AXSubrole"]) ?? "", "role": str(a["AXRole"]) ?? ""]
            if bool(a["AXModal"]) == true { d["modal"] = true }
            windows.append(d)
        }
    }
    var info: [String: Any] = [
        "name": app.localizedName ?? "unknown",
        "processId": Int(app.processIdentifier),
        "activationPolicy": policyName(app),
        "windows": windows,
    ]
    if let b = app.bundleIdentifier { info["bundleId"] = b }
    emit(["ok": true, "locked": locked, "frontmost": info])
}

/// The window a click at a point would reach (--x, --y: points, top-left origin, like a click), modal and alert windows
/// included. Asked of the system-wide accessibility element, which hit-tests the way a click is routed: a click-through
/// overlay is not "on top". The first CGWindowList window containing the point was the Dock's full-screen window (layer
/// 20) for every point, or a writing assistant's overlay (Mac check 2026-11-17). `window` is null when it cannot be told
/// (no answer, no Accessibility permission) or the point is on clawdcursor's own window: callers then go ahead.
func cmdWindowAt() -> Never {
    guard let x = Double(opts["x"] ?? ""), let y = Double(opts["y"] ?? "") else { fail("failed", "window-at: needs --x and --y") }
    var hit: AXUIElement?
    var pid: pid_t = 0
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(x), Float(y), &hit) == .success,
          let el = hit, AXUIElementGetPid(el, &pid) == .success, pid > 0, pid != ownPid else {
        emit(["ok": true, "window": NSNull()])
    }
    let owner = NSRunningApplication(processIdentifier: pid)?.localizedName ?? ""
    if isOwnProcessName(owner) { emit(["ok": true, "window": NSNull()]) }
    var d: [String: Any] = ["processId": Int(pid), "processName": owner]
    // The title of the window the hit element is in (or the window itself).
    let win: CFTypeRef? = str(copyAttr(el, "AXRole").value) == "AXWindow" ? (el as CFTypeRef) : copyAttr(el, "AXWindow").value
    if let w = win, isElement(w), let t = str(copyAttr(w as! AXUIElement, "AXTitle").value), !t.isEmpty { d["title"] = t }
    emit(["ok": true, "window": d])
}

func cmdWindows() -> Never {
    requireUsableSession()
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let apps = candidateApps().sorted { a, b in
        if a.processIdentifier == front { return true }
        if b.processIdentifier == front { return false }
        return a.processIdentifier < b.processIdentifier
    }
    let reads = readAllApps(apps)
    var windows: [[String: Any]] = []
    for app in apps {
        for w in reads.windows[Int(app.processIdentifier)] ?? [] where worthListing(w, app) {
            var d = w
            d.removeValue(forKey: "subrole")
            windows.append(d)
        }
    }
    var reply: [String: Any] = ["ok": true, "windows": windows, "unresponsive": reads.unresponsive, "skipped": reads.skipped,
                                "truncated": !reads.skipped.isEmpty, "elapsedMs": elapsedMs()]
    if let other = windowsOnOtherSpaces(apps) { reply["otherSpaces"] = other }
    emit(reply)
}

func cmdActive() -> Never {
    requireUsableSession()
    guard let app = activeApplication() else { emit(["ok": true, "active": NSNull()]) }
    let el = appElement(app.processIdentifier)
    let key = keyWindow(el)
    if key.hung { fail("timeout", "the frontmost app (\(app.localizedName ?? "unknown")) is not responding") }
    var d: [String: Any]
    if let w = key.window {
        d = windowDict(w, app)
    } else {
        d = ["title": "", "processName": app.localizedName ?? "unknown", "processId": Int(app.processIdentifier),
             "bounds": rect(nil, nil), "isMinimized": false, "subrole": ""]
    }
    d["source"] = key.source
    d["activationPolicy"] = policyName(app)
    if let b = app.bundleIdentifier { d["bundleId"] = b }
    emit(["ok": true, "active": d, "elapsedMs": elapsedMs()])
}

func appNames(_ app: NSRunningApplication) -> [String] {
    var names: [String] = []
    if let n = app.localizedName { names.append(n) }
    if let url = app.bundleURL {
        names.append(url.deletingPathExtension().lastPathComponent)
        if let info = Bundle(url: url)?.infoDictionary {
            for k in ["CFBundleName", "CFBundleDisplayName"] { if let v = info[k] as? String { names.append(v) } }
        }
    }
    if let n = app.executableURL?.lastPathComponent { names.append(n) }
    return names.map { $0.lowercased() }
}

func cmdApps() -> Never {
    requireUsableSession()
    let want = (opts["name"] ?? "").lowercased()
    let apps = candidateApps(allowLaunching: true).filter { want.isEmpty || appNames($0).contains { $0.contains(want) } }
    let reads = readAllApps(apps)
    var out: [[String: Any]] = []
    for app in apps {
        var d: [String: Any] = [
            "name": app.localizedName ?? "unknown",
            // Every name the app goes by (lower-case): a launch accepts it only when one EQUALS the name asked for.
            "names": appNames(app),
            "processId": Int(app.processIdentifier),
            "finishedLaunching": app.isFinishedLaunching,
            "active": app.isActive,
            "activationPolicy": policyName(app),
            "windows": (reads.windows[Int(app.processIdentifier)] ?? []).filter { worthListing($0, app) }.map { w -> [String: Any] in
                var x = w; x.removeValue(forKey: "subrole"); return x
            },
        ]
        if let b = app.bundleIdentifier { d["bundleId"] = b }
        if let t = app.launchDate { d["launchDate"] = t.timeIntervalSince1970 }
        out.append(d)
    }
    emit(["ok": true, "apps": out, "unresponsive": reads.unresponsive, "skipped": reads.skipped,
          "truncated": !reads.skipped.isEmpty, "elapsedMs": elapsedMs()])
}

func cmdTree() -> Never {
    requireUsableSession()
    let app = targetApplication()
    let el = appElement(app.processIdentifier)
    let key = keyWindow(el)
    if key.hung { fail("timeout", "\(app.localizedName ?? "the app") is not responding") }
    var reply: [String: Any] = ["ok": true, "processId": Int(app.processIdentifier), "processName": app.localizedName ?? "unknown"]
    guard let win = key.window else {
        reply["tree"] = NSNull(); reply["truncated"] = false; reply["reason"] = NSNull(); reply["nodeCount"] = 0; reply["elapsedMs"] = elapsedMs()
        emit(reply)
    }
    var walk = Walk(maxNodes: Int(opts["max-nodes"] ?? "") ?? 3000, maxDepth: Int(opts["max-depth"] ?? "") ?? 12)
    let root = buildNode(win, 0, &walk)
    // The window itself unreadable (hung, or gone): an error, not an empty window.
    if let e = walk.rootError {
        fail(e == .cannotComplete ? "timeout" : "failed", "could not read the window of \(app.localizedName ?? "the app") (AXError \(e.rawValue))")
    }
    // Out of time before even the window itself was read: that is a timeout, not an empty window.
    if root == nil && walk.cut == "time" { fail("timeout", "ran out of time before reading the window") }
    reply["tree"] = root ?? NSNull()
    reply["truncated"] = walk.cut != nil || walk.unreadable > 0
    reply["reason"] = walk.cut ?? (walk.unreadable > 0 ? "unreadable" : NSNull())
    reply["unreadable"] = walk.unreadable
    reply["nodeCount"] = walk.nodes
    reply["window"] = ["source": key.source]
    reply["elapsedMs"] = elapsedMs()
    emit(reply)
}

func cmdFocused() -> Never {
    requireUsableSession()
    let app = targetApplication()
    let appEl = appElement(app.processIdentifier)
    guard let focused = copyAttr(appEl, "AXFocusedUIElement").value, isElement(focused) else {
        emit(["ok": true, "focused": NSNull(), "elapsedMs": elapsedMs()])
    }
    let el = focused as! AXUIElement
    let a = multi(el, ["AXRole", "AXSubrole", "AXTitle", "AXDescription", "AXIdentifier", "AXValue", "AXPosition", "AXSize", "AXEnabled"])
    let secure = str(a["AXSubrole"]) == "AXSecureTextField"
    let title = str(a["AXTitle"]) ?? ""
    var d: [String: Any] = [
        "name": title.isEmpty ? (str(a["AXDescription"]) ?? "") : title,
        "automationId": str(a["AXIdentifier"]) ?? "",
        "controlType": str(a["AXRole"]) ?? "",
        "bounds": rect(axPoint(a["AXPosition"]), axSize(a["AXSize"])),
        "processId": Int(app.processIdentifier),
    ]
    if secure { d["secure"] = true } else if let v = str(a["AXValue"]), !v.isEmpty { d["value"] = String(v.prefix(500)) }
    // readable: the value is a string that was read, so "" is an empty field (not an element with no value).
    d["readable"] = !secure && str(a["AXValue"]) != nil
    if bool(a["AXEnabled"]) == false { d["enabled"] = false }
    emit(["ok": true, "focused": d, "elapsedMs": elapsedMs()])
}

func cmdFind() -> Never {
    requireUsableSession()
    let app = targetApplication()
    let aim = currentAim()
    let limit = Int(opts["max-results"] ?? "") ?? 200
    let idOnly = aim.id != nil && aim.name == nil && aim.role == nil
    var found = SearchCtx()
    let (windows, hung) = windowsToSearch(app)
    if hung { fail("timeout", "\(app.localizedName ?? "the app") is not responding") }
    for w in windows where !timeUp() && found.hits.count < limit {
        search(w, aim, maxDepth: 12, limit: limit * 4, stopAtExactId: idOnly, ctx: &found)
        if idOnly && found.hits.contains(where: { $0.exact }) { break }
    }
    if found.hits.isEmpty && timeUp() {
        fail("timeout", "the element search ran out of time before it had read the whole window (\(found.unreadable) element(s) did not answer) — not \"nothing found\"")
    }
    if found.hits.isEmpty && found.unreadable > 0 {
        fail("partial", "not found in the readable part of the window (\(found.unreadable) element\(found.unreadable == 1 ? "" : "s") did not answer)")
    }
    let ranked = rankHits(found.hits, action: nil).prefix(limit)
    emit(["ok": true, "elements": ranked.map { hitDict($0, pid: app.processIdentifier) }, "truncated": timeUp() || found.unreadable > 0, "elapsedMs": elapsedMs()])
}

/// Actions that press or change something. Aimed at a role alone ("Button") they would act on whichever match ranks first —
/// the shallowest button in the window.
let pressingActions: Set<String> = ["click", "toggle", "select", "expand", "collapse"]

/// What an agent can do when the helper declines to act on an incomplete read.
let wayForward = " — read the tree (accessibility read_tree), then click the element's centre with computer click space:\"screen\""

func cmdInvoke() -> Never {
    requireUsableSession()
    guard let action = opts["action"], !action.isEmpty else { emit(miss("", "invoke needs --action")) }
    let aim = currentAim()
    // With nothing to aim at every element matches and "best" is arbitrary — never act on that.
    if aim.isEmpty { emit(refuse(action, "invoke needs a name, role or id to aim at — refusing to act on an arbitrary element")) }
    // A role is something, but not enough to press: there is rarely only one button.
    let byRoleOnly = aim.name == nil && aim.id == nil
    if byRoleOnly && pressingActions.contains(action) {
        let role = aim.role ?? ""
        emit(refuse(action, "\(action) needs a name or id to aim at — role=\"\(role)\" alone would act on whichever \(role) comes first"))
    }
    let app = targetApplication()
    var found = SearchCtx()
    let (windows, hung) = windowsToSearch(app)
    if hung { fail("timeout", "\(app.localizedName ?? "the app") is not responding") }
    // scroll-to-visible searches the KEY window only (the one the caller was bound to): a miss there must not fall through to
    // another window of the app, and with no key window there is nothing to scroll in.
    var toSearch = windows
    if action == "scroll-to-visible" {
        guard let k = keyWindow(appElement(app.processIdentifier)).window else { emit(refuse(action, "the app has no key window - refusing to look for the element in another window")) }
        toSearch = [k]
    }
    let within = opts["within"]?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
    for w in toSearch where !timeUp() {
        search(w, aim, maxDepth: 12, limit: 400, ctx: &found)
        // `within` names the window, sheet or web area the element is in, as an ambiguous list shows it: the nearest one, so
        // naming the outer window (or the app) does not also take the sheet inside it (#382).
        if !within.isEmpty { found.hits = found.hits.filter { (containerOf($0.element)?["name"] ?? "").lowercased().contains(within) } }
        if found.hits.contains(where: { $0.exact }) { break }
    }
    // scroll-to-visible never takes "the best-ranked" hit: it acts only on the one the caller meant (see scrollTarget), and only
    // when the whole window was read - an unread part could hold a second element of the same name.
    if action == "scroll-to-visible" && !found.hits.isEmpty {
        if timeUp() || found.unreadable > 0 {
            fail("timeout", "the search could not read the whole window (\(found.unreadable) element(s) did not answer) — refusing to scroll a possibly wrong element\(wayForward)")
        }
        let pick = scrollTarget(found.hits)
        guard let hit = pick.hit else { emit(refuse(action, pick.error ?? "no element to scroll")) }
        emit(perform(action, hit, pid: app.processIdentifier, appName: app.localizedName ?? "the app"))
    }
    guard let best = rankHits(found.hits, action: action).first else {
        if timeUp() || found.unreadable > 0 { fail("timeout", "the element search could not read part of the window — not \"Element not found\"") }
        var what = ""
        if let n = aim.name { what += "name=\"\(n)\" " }
        if let r = aim.role { what += "role=\"\(r)\" " }
        if let i = aim.id { what += "id=\"\(i)\" " }
        emit(miss(action, "Element not found", reason: "not_found", extra: ["otherWindows": otherWindowCount(app, searched: toSearch)]))
    }
    // Aimed at a role alone (set-value / focus / get-value), the role must pick exactly one element.
    if byRoleOnly {
        if found.hits.count > 1 {
            let ranked = rankHits(found.hits, action: action)
            let who = ranked.prefix(6).map { h -> String in
                let label = h.name.isEmpty ? h.ident : h.name
                return "\"\(label)\"" + (!h.name.isEmpty && !h.ident.isEmpty ? " (id \(h.ident))" : "")
            }.joined(separator: ", ")
            emit(refuse(action, "role=\"\(aim.role ?? "")\" matches \(found.hits.count) elements — \(who)\(ranked.count > 6 ? ", …" : "") — add a name or id to pick one"))
        }
        if timeUp() || found.unreadable > 0 {
            fail("timeout", "the search could not read the whole window (\(found.unreadable) element(s) did not answer) — cannot tell that only one element has this role\(wayForward)")
        }
    }
    // A name that is only a substring of the best hit ("Save As…" for "Save") may be hiding its exact match in the part of the
    // window that did not answer or past the deadline: acting on that would press the wrong control.
    if !best.exact && (aim.name != nil || aim.id != nil) && (timeUp() || found.unreadable > 0) {
        fail("timeout", "the search could not read the whole window (\(found.unreadable) element(s) did not answer) — refusing to act on a partial match (\"\(best.name.isEmpty ? best.ident : best.name)\")\(wayForward)")
    }
    // An act lands only on an element named exactly that: a name that only STARTS WITH or CONTAINS the one asked for
    // ("Blue-gray" for "Blue", "What's New" for "New", #376) is never acted on. The matches are listed and the caller names
    // the one it means in full. A value read acts on nothing and keeps the best match.
    if aim.name != nil && !best.exact && action != "get-value" {
        let list = rankHits(found.hits, action: action).prefix(8).map { h -> [String: Any] in
            var d: [String: Any] = ["name": h.name, "controlType": h.role]
            if let g = elementRect(h.element) { d["bounds"] = g.rect }
            if let c = containerOf(h.element) { d["container"] = c }
            return d
        }
        emit(miss(action, "no element is named exactly that", reason: "ambiguous", extra: ["candidates": list, "inexact": true]))
    }
    var out = perform(action, best, pid: app.processIdentifier, appName: app.localizedName ?? "the app")
    // The element acted on, not the name asked for: the caller's reply names it.
    if out["success"] as? Bool == true && aim.name != nil {
        out["target"] = ["name": best.name, "controlType": best.role, "match": best.exact ? "exact" : best.prefix ? "prefix" : "substring"]
    }
    emit(out)
}

/// Bring one window of ONE process to the front, by pid. System Events names an app's windows by process NAME, so with two
/// processes of one app (the user's Chrome and the agent's own) focus-window.jxa read the first one's windows: it raised the
/// wrong window while saying "focused", and found no window for a title the other process had. This talks to the process it
/// was given, looks a title up among ITS windows only, and checks who really is frontmost afterwards.
/// A focus never changes a window's size, position, zoom or full-screen state; it only clears AXMinimized.
func cmdFocus() -> Never {
    requireUsableSession()
    guard opts["pid"] != nil else { fail("failed", "focus: no --pid given") }
    let app = targetApplication()
    let name = app.localizedName ?? "unknown"
    let pid = app.processIdentifier
    let el = appElement(pid)
    let t0 = Date()
    let (value, err) = copyAttr(el, "AXWindows")
    if err == .cannotComplete && Date().timeIntervalSince(t0) >= Double(axTimeout) * 0.8 { fail("timeout", "\(name) is not responding") }
    let windows = (value as? [AXUIElement]) ?? []
    let wanted = opts["title"] ?? ""
    let needle = titleKey(wanted)

    var target: AXUIElement? = nil
    var best = Int.min
    for w in windows {
        let a = multi(w, windowAttrs)
        let size = axSize(a["AXSize"]) ?? .zero
        if size.width * size.height <= 0 { continue }                      // not a window that can be raised
        let title = str(a["AXTitle"]) ?? ""
        if !needle.isEmpty {
            if titleKey(title).contains(needle) { target = w; break }
            continue
        }
        // No title: the window to work in — a standard window beats a popover, an on-screen one beats a minimized one.
        var score = Int(size.width * size.height)
        if bool(a["AXMinimized"]) == true { score -= 100_000_000 }
        switch str(a["AXSubrole"]) ?? "" {
        case "AXStandardWindow": score += 2_000_000
        case "AXFloatingWindow": score -= 5_000_000
        case "AXDialog", "AXSystemDialog": score -= 3_000_000
        default: break
        }
        if ["downloads", "notifications", "updates", "inspector", "activity"].contains(title.trimmingCharacters(in: .whitespaces).lowercased()) { score -= 1_500_000 }
        if score > best { best = score; target = w }
    }
    if target == nil && !needle.isEmpty {
        fail("failed", "\(name) (pid \(pid)) has no window with a title containing \"\(wanted)\"")
    }

    // A minimized window cannot take focus; clearing AXMinimized puts it back exactly as it was.
    if let w = target, bool(copyAttr(w, "AXMinimized").value) == true {
        AXUIElementSetAttributeValue(w, "AXMinimized" as CFString, kCFBooleanFalse)
    }
    // Frontmost through the accessibility API: it needs no activation handshake from a background process.
    AXUIElementSetAttributeValue(el, "AXFrontmost" as CFString, kCFBooleanTrue)
    if let w = target {
        AXUIElementPerformAction(w, "AXRaise" as CFString)
        AXUIElementSetAttributeValue(w, "AXMain" as CFString, kCFBooleanTrue)
    }
    func frontmostPid() -> pid_t? { NSWorkspace.shared.frontmostApplication?.processIdentifier }
    func waitFront(_ tenths: Int) { var n = 0; while frontmostPid() != pid && n < tenths { usleep(100_000); n += 1 } }
    waitFront(8)
    if frontmostPid() != pid {
        if #available(macOS 14.0, *) { app.activate() } else { app.activate(options: [.activateIgnoringOtherApps]) }
        waitFront(5)
    }
    if let now = NSWorkspace.shared.frontmostApplication, now.processIdentifier != pid {
        fail("failed", "focus went to \(now.localizedName ?? "another app") (pid \(now.processIdentifier)), not to \(name) (pid \(pid))")
    }
    var d: [String: Any] = target.map { windowDict($0, app) }
        ?? ["title": "", "processName": name, "processId": Int(pid), "bounds": rect(nil, nil), "isMinimized": false, "subrole": ""]
    d.removeValue(forKey: "isMinimized")
    d["ok"] = true
    d["success"] = true
    d["elapsedMs"] = elapsedMs()
    emit(d)
}

// MARK: - type

/// Types `text` into whatever has the keyboard, one character per key event, with the character itself attached to the event
/// (CGEventKeyboardSetUnicodeString). System Events' `keystroke` maps each character to a key of the current layout and
/// types key code 0 ("a") for any it cannot find, so "café 日本語" came out as "cafa aaa" (#242). Newline and tab are sent as
/// the Return and Tab keys, which is what a text field expects.
func cmdType() -> Never {
    requireUsableSession()
    guard let text = opts["text"], !text.isEmpty else { fail("failed", "type: no text given") }
    if #available(macOS 10.15, *), !CGPreflightPostEventAccess() {
        fail("permission", "the app running clawdcursor may not post keyboard events (System Settings → Privacy & Security → Accessibility)")
    }
    let source = CGEventSource(stateID: .hidSystemState)
    func post(_ code: CGKeyCode, _ units: [UniChar]?) {
        for down in [true, false] {
            guard let ev = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down) else { continue }
            ev.flags = []   // a modifier the user happens to hold must not turn "a" into ⌘A
            if var u = units { ev.keyboardSetUnicodeString(stringLength: u.count, unicodeString: &u) }
            ev.post(tap: .cghidEventTap)
        }
        usleep(4_000)   // apps drop key events that arrive faster than they are read
    }
    let total = text.count
    var typed = 0
    for ch in text {
        if timeUp() {
            // `acted` when some of the text is already in the target: a caller that retries blind would type it twice. Out of
            // time before the first key, nothing was typed and a retry is safe.
            let partial = typed > 0
            var reply: [String: Any] = ["ok": false, "kind": "timeout",
                "error": "typed \(typed) of \(total) characters before the deadline" + (partial ? " — those \(typed) are already in the target" : "")]
            if partial { reply["acted"] = true }
            emit(reply)
        }
        switch ch {
        case "\n", "\r", "\r\n": post(36, nil)   // Return
        case "\t": post(48, nil)                 // Tab
        default: post(0, Array(String(ch).utf16))
        }
        typed += 1
    }
    emit(["ok": true, "typed": typed])
}

// MARK: - key

/// Is the active keyboard layout a US one? A letter key's virtual key code is a position on a US keyboard: on another layout
/// the same code is another character, so a shortcut aimed by letter would press the wrong key.
func layoutIsUS() -> Bool {
    guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
          let raw = TISGetInputSourceProperty(source, kTISPropertyInputSourceID) else { return false }
    let id = Unmanaged<CFString>.fromOpaque(raw).takeUnretainedValue() as String
    return id == "com.apple.keylayout.US" || id == "com.apple.keylayout.ABC"
}

/// One key by virtual key code, with modifier flags: --phase tap (down then up, the default), down or up. The modifiers are
/// flags on the key's own events, added to the flags the system already holds, so a modifier the agent holds with key-down stays.
/// Refuses (kind "permission") when this process may not post key events, so the caller sends the key another way: a key that
/// is posted and silently dropped is the failure to avoid. --us-layout 1: the code was picked from a US keyboard's letters, so
/// any other active layout is refused (kind "failed").
func cmdKey() -> Never {
    requireUsableSession()
    guard let code = UInt16(opts["code"] ?? "") else { fail("failed", "key: needs --code N") }
    let phase = opts["phase"] ?? "tap"
    guard ["tap", "down", "up"].contains(phase) else { fail("failed", "key: --phase is tap, down or up") }
    var flags: CGEventFlags = []
    for m in (opts["mods"] ?? "").split(separator: ",") {
        switch m {
        case "command": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "option": flags.insert(.maskAlternate)
        case "control": flags.insert(.maskControl)
        default: fail("failed", "key: unknown modifier \"\(m)\"")
        }
    }
    if #available(macOS 10.15, *), !CGPreflightPostEventAccess() {
        fail("permission", "the app running clawdcursor may not post keyboard events (System Settings → Privacy & Security → Accessibility)")
    }
    if opts["us-layout"] == "1" && !layoutIsUS() { fail("failed", "key: the active keyboard layout is not a US one") }
    let source = CGEventSource(stateID: .hidSystemState)
    var events: [CGEvent] = []
    for down in (phase == "tap" ? [true, false] : [phase == "down"]) {
        guard let ev = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(code), keyDown: down) else { fail("failed", "key: could not build the key event") }
        if !flags.isEmpty { ev.flags.formUnion(flags) }
        events.append(ev)
    }
    for ev in events { ev.post(tap: .cghidEventTap) }
    emit(["ok": true])
}

// MARK: - pagetext

/// A web page's text with a line break at the end of every block (heading, paragraph, list item, table row…). Text runs
/// (AXStaticText) are joined as they come: the page's own spaces are in them. A secure text field is never read.
struct PageWalk {
    var out = ""
    var nodes = 0
    var aborted = false   // out of time or nodes: the caller then uses the single read
    /// Roles that start and end on a line of their own.
    static let blocks: Set<String> = ["AXHeading", "AXParagraph", "AXGroup", "AXList", "AXListItem", "AXTable", "AXRow", "AXOutline",
                                      "AXWebArea", "AXToolbar", "AXTabGroup", "AXRadioGroup", "AXMenu"]
    /// An AXGroup the browser makes for an inline element: it stays in its line.
    static let inlineDescriptions: Set<String> = ["code", "emphasis", "strong", "mark", "time", "insertion", "deletion", "subscript",
                                                  "superscript", "abbreviation"]

    mutating func breakLine() {
        while out.last == " " || out.last == "\t" { out.removeLast() }
        if !out.isEmpty && out.last != "\n" { out.append("\n") }
    }

    mutating func visit(_ el: AXUIElement, depth: Int) {
        if aborted { return }
        nodes += 1
        if nodes > 20_000 || depth > 80 || timeUp() { aborted = true; return }
        let a = multi(el, ["AXRole", "AXSubrole", "AXRoleDescription", "AXValue", "AXChildren"])
        if str(a["AXSubrole"]) == "AXSecureTextField" { return }
        let role = str(a["AXRole"]) ?? ""
        switch role {
        case "AXStaticText":
            if let v = str(a["AXValue"]) { out += v }
            return
        case "AXTextField", "AXTextArea", "AXComboBox":
            breakLine()
            if let v = str(a["AXValue"]) { out += v }
            breakLine()
            return
        case "AXImage":
            return
        default:
            break
        }
        let block = PageWalk.blocks.contains(role) && !PageWalk.inlineDescriptions.contains((str(a["AXRoleDescription"]) ?? "").lowercased())
        if block { breakLine() }
        for kid in (a["AXChildren"] as? [AXUIElement]) ?? [] { visit(kid, depth: depth + 1) }
        if block { breakLine() } else if role == "AXCell", let last = out.last, last != " ", last != "\n" { out.append(" ") }
    }
}

/// The whole text of the frontmost app's document — what VoiceOver reads — with no keystrokes: nothing is selected and
/// the clipboard is not touched (copy_all_text pressed Cmd+A / Cmd+C, which left the page highlighted). An editor with the
/// focus (AXTextArea): its value. A web page (AXWebArea holding the focus): AXStringForTextMarkerRange over the whole area.
/// A password field is never read.
func cmdPageText() -> Never {
    requireUsableSession()
    let app = targetApplication()
    let appEl = appElement(app.processIdentifier)
    let maxChars = Int(opts["max-chars"] ?? "") ?? 2_000_000
    let focusedRef = copyAttr(appEl, "AXFocusedUIElement").value
    let focused: AXUIElement? = focusedRef.flatMap { isElement($0) ? ($0 as! AXUIElement) : nil }
    // The page first, as on Windows and Linux: a text box on a web page (a comment box, a compose field) is part of the
    // page, so its draft alone is not the page's text.
    var web: AXUIElement? = nil
    var cur: AXUIElement? = focused
    var hops = 0
    while let c = cur, hops < 60, !timeUp() {
        if str(copyAttr(c, "AXRole").value) == "AXWebArea" { web = c; break }
        guard let p = copyAttr(c, "AXParent").value, isElement(p) else { break }
        cur = (p as! AXUIElement)
        hops += 1
    }
    // A native editor (TextEdit, Notes): its text is the document.
    if web == nil, let f = focused {
        let a = multi(f, ["AXRole", "AXSubrole", "AXValue"])
        if str(a["AXRole"]) == "AXTextArea", str(a["AXSubrole"]) != "AXSecureTextField",
           let v = str(a["AXValue"]), !v.isEmpty {
            emit(["ok": true, "text": String(v.prefix(maxChars)), "source": "AXTextArea", "elapsedMs": elapsedMs()])
        }
    }
    // The focus is outside the page (the address bar, a toolbar): the window's first web page.
    if web == nil, let win = keyWindow(appEl).window {
        var queue: [AXUIElement] = [win]
        var seen = 0
        while !queue.isEmpty, seen < 1500, !timeUp() {
            let el = queue.removeFirst()
            seen += 1
            let a = multi(el, ["AXRole", "AXChildren"])
            if str(a["AXRole"]) == "AXWebArea" { web = el; break }
            if let kids = a["AXChildren"] as? [AXUIElement] { queue.append(contentsOf: kids) }
        }
    }
    guard let area = web else { fail("failed", "no web page or text document has the focus") }
    // The whole area in one read, as before: the fallback, and the yardstick the block walk is checked against.
    var whole: String? = nil
    var range: CFTypeRef?
    if AXUIElementCopyParameterizedAttributeValue(area, "AXTextMarkerRangeForUIElement" as CFString, area, &range) == .success, let markers = range {
        var out: CFTypeRef?
        if AXUIElementCopyParameterizedAttributeValue(area, "AXStringForTextMarkerRange" as CFString, markers, &out) == .success,
           let text = out as? String, !text.isEmpty { whole = text }
    }
    // The single read runs headings, paragraphs and list items together ("lazy dog.Second paragraph", #266). Walk the page's
    // blocks instead and end each with a line break, as Windows (UIA TextPattern) and Linux (AT-SPI) do. It is used only when
    // it kept (nearly) every character the whole read found; otherwise nothing that read today gets worse.
    var walk = PageWalk()
    walk.visit(area, depth: 0)
    walk.breakLine()
    func letters(_ s: String) -> Int {
        s.unicodeScalars.filter { !CharacterSet.whitespacesAndNewlines.contains($0) && $0.value != 0xFFFC }.count
    }
    if !walk.aborted, !walk.out.isEmpty, letters(walk.out) * 10 >= letters(whole ?? "") * 9 {
        emit(["ok": true, "text": String(walk.out.prefix(maxChars)), "source": "AXWebArea:blocks", "elapsedMs": elapsedMs()])
    }
    guard let text = whole else { fail("failed", "the page did not return its text") }
    emit(["ok": true, "text": String(text.prefix(maxChars)), "source": "AXWebArea", "elapsedMs": elapsedMs()])
}

/// Milliseconds since the user's last keyboard or mouse event (the HID system's state), and when it was (ms since 1970,
/// computed here, so two reads of the same event agree): the idle check before the agent's real input
/// (src/core/control.ts). No permission needed.
func cmdIdle() -> Never {
    guard let anyInput = CGEventType(rawValue: ~0) else { fail("failed", "no event type for any input") }
    let s = max(0, CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: anyInput))
    let lastAt = (Date().timeIntervalSince1970 - s) * 1000
    emit(["ok": true, "idleMs": Int((s * 1000).rounded()), "lastAt": Int64(lastAt.rounded())])
}

switch command {
case "frontmost": cmdFrontmost()
case "idle": cmdIdle()
case "window-at": cmdWindowAt()
case "windows": cmdWindows()
case "active": cmdActive()
case "apps": cmdApps()
case "focused": cmdFocused()
case "tree": cmdTree()
case "find": cmdFind()
case "invoke": cmdInvoke()
case "type": cmdType()
case "key": cmdKey()
case "focus": cmdFocus()
case "pagetext": cmdPageText()
case "window-of": cmdWindowOf()
default: fail("failed", "usage: ax-helper windows|window-at|window-of|active|frontmost|idle|apps|focused|tree|find|invoke|type|key|focus|pagetext [options] (got \"\(command)\")")
}
