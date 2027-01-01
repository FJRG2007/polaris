// The macOS helper of Polar's use of this computer: windows and whose they are,
// what a window holds (the accessibility interface), input, and whether the
// person is at the computer. The app starts it, so the system's permissions are
// the app's own. One request a line, tab separated, one JSON line back.
//
// Screenshots are taken by the app, not here.

import Cocoa
import Carbon
import ApplicationServices

/// Carried by the input posted here, so it is not mistaken for the person's.
let ownMark: Int64 = 0x504C5253

// MARK: - Answers

func say(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
    FileHandle.standardOutput.write(data + Data([10]))
}

// MARK: - The person

var tap: CFMachPort?
var lastPerson: UInt64 = 0
var escapeDown = false

let heard: CGEventTapCallBack = { _, type, event, _ in
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        if let port = tap { CGEvent.tapEnable(tap: port, enable: true) }
    } else if event.getIntegerValueField(.eventSourceUserData) != ownMark {
        lastPerson = DispatchTime.now().uptimeNanoseconds
        if (type == .keyDown || type == .keyUp) && event.getIntegerValueField(.keyboardEventKeycode) == 53 {
            let down = type == .keyDown
            if down && !escapeDown { say(["event": "esc"]) }
            escapeDown = down
        }
    }
    return Unmanaged.passUnretained(event)
}

/// A listen-only tap. It can only be made once Accessibility is granted, so it
/// is tried again on every state request until it is.
func listen() {
    if tap != nil || !AXIsProcessTrusted() { return }
    let types: [CGEventType] = [.keyDown, .keyUp, .flagsChanged, .leftMouseDown, .rightMouseDown, .otherMouseDown, .mouseMoved, .leftMouseDragged, .rightMouseDragged, .scrollWheel]
    var mask: CGEventMask = 0
    for type in types { mask |= CGEventMask(1) << type.rawValue }
    guard let port = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .tailAppendEventTap, options: .listenOnly, eventsOfInterest: mask, callback: heard, userInfo: nil) else { return }
    CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(kCFAllocatorDefault, port, 0), .commonModes)
    CGEvent.tapEnable(tap: port, enable: true)
    tap = port
}

// MARK: - Windows

func displays() -> [CGRect] {
    var ids = [CGDirectDisplayID](repeating: 0, count: 16)
    var count: UInt32 = 0
    CGGetActiveDisplayList(16, &ids, &count)
    return ids.prefix(Int(count)).map { CGDisplayBounds($0) }
}

struct Window {
    let id: Int
    let pid: pid_t
    let layer: Int
    let bounds: CGRect
    let title: String
    let owner: String
    let unseen: Bool
}

func window(from info: [String: Any]) -> Window? {
    guard let id = info[kCGWindowNumber as String] as? Int,
          let pid = info[kCGWindowOwnerPID as String] as? Int,
          let box = info[kCGWindowBounds as String] as? NSDictionary,
          let bounds = CGRect(dictionaryRepresentation: box as CFDictionary) else { return nil }
    if (info[kCGWindowAlpha as String] as? Double ?? 1) == 0 || bounds.width < 2 || bounds.height < 2 { return nil }
    return Window(
        id: id,
        pid: pid_t(pid),
        layer: info[kCGWindowLayer as String] as? Int ?? 0,
        bounds: bounds,
        title: info[kCGWindowName as String] as? String ?? "",
        owner: info[kCGWindowOwnerName as String] as? String ?? "",
        unseen: (info[kCGWindowSharingState as String] as? Int) == 0
    )
}

func integers(_ rect: CGRect) -> [Int] {
    return [Int(rect.origin.x.rounded()), Int(rect.origin.y.rounded()), Int(rect.width.rounded()), Int(rect.height.rounded())]
}

/// Front to back, as the system lists them.
func windows() -> [[String: Any]] {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let screens = displays()
    let cursorLevel = Int(CGWindowLevelForKey(.cursorWindow))
    var taken = false
    var found: [[String: Any]] = []
    for info in list {
        guard let each = window(from: info), each.layer < cursorLevel else { continue }
        let app = NSRunningApplication(processIdentifier: each.pid)
        let bundle = app?.bundleIdentifier ?? app?.executableURL?.path ?? ""
        // The system's own sheets of glass over a whole display show nothing and
        // take no click; listed, they would hide every window under them.
        let glass = each.layer != 0 && (bundle == "com.apple.dock" || bundle == "com.apple.WindowManager" || each.owner == "Window Server")
        if glass && screens.contains(where: { each.bounds.contains($0) }) { continue }
        let isFront = !taken && each.pid == front && each.layer == 0
        if isFront { taken = true }
        found.append([
            "h": each.id, "path": bundle, "name": app?.localizedName ?? each.owner, "title": each.title, "r": integers(each.bounds),
            "front": isFront, "through": false, "unseen": each.unseen
        ])
        if found.count >= 200 { break }
    }
    return found
}

func windowOf(_ id: Int) -> Window? {
    let list = CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(id)) as? [[String: Any]] ?? []
    return list.first.flatMap { window(from: $0) }
}

// MARK: - The accessibility interface

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func string(_ element: AXUIElement, _ name: String) -> String {
    return attribute(element, name) as? String ?? ""
}

func children(_ element: AXUIElement, _ name: String = kAXChildrenAttribute) -> [AXUIElement] {
    return attribute(element, name) as? [AXUIElement] ?? []
}

func frame(_ element: AXUIElement) -> CGRect? {
    guard let at = attribute(element, kAXPositionAttribute), let size = attribute(element, kAXSizeAttribute),
          CFGetTypeID(at) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
    var point = CGPoint.zero
    var extent = CGSize.zero
    AXValueGetValue(at as! AXValue, .cgPoint, &point)
    AXValueGetValue(size as! AXValue, .cgSize, &extent)
    return CGRect(origin: point, size: extent)
}

func application(_ pid: pid_t) -> AXUIElement {
    let app = AXUIElementCreateApplication(pid)
    // An app that hangs must not hang the step.
    AXUIElementSetMessagingTimeout(app, 1.0)
    return app
}

/// The accessibility window that is the listed one: the same place, else the same title.
func element(for listed: Window) -> AXUIElement? {
    let all = children(application(listed.pid), kAXWindowsAttribute)
    let near = all.first { each in
        guard let box = frame(each) else { return false }
        return abs(box.origin.x - listed.bounds.origin.x) <= 2 && abs(box.origin.y - listed.bounds.origin.y) <= 2
            && abs(box.width - listed.bounds.width) <= 2 && abs(box.height - listed.bounds.height) <= 2
    }
    return near ?? all.first { !listed.title.isEmpty && string($0, kAXTitleAttribute) == listed.title }
}

func isSecret(_ element: AXUIElement) -> Bool {
    return string(element, kAXSubroleAttribute) == "AXSecureTextField"
}

func clipped(_ text: String) -> String {
    return String(text.prefix(120))
}

func kind(_ element: AXUIElement) -> String {
    let role = string(element, kAXRoleAttribute)
    return (role.hasPrefix("AX") ? String(role.dropFirst(2)) : role).lowercased()
}

/// Depth first, bounded in elements listed, visited and in time.
func walk(_ root: AXUIElement, visit: (AXUIElement) -> Bool) {
    var stack = [root]
    var visited = 0
    let end = DispatchTime.now().uptimeNanoseconds + 3_000_000_000
    while let next = stack.popLast() {
        visited += 1
        if visited > 1500 || DispatchTime.now().uptimeNanoseconds > end { break }
        if !visit(next) { break }
        stack.append(contentsOf: children(next).prefix(200).reversed())
    }
}

func tree(_ id: Int) -> [[String: Any]] {
    guard let listed = windowOf(id), let root = element(for: listed) else { return [] }
    var found: [[String: Any]] = []
    walk(root) { each in
        guard let box = frame(each), box.width >= 2, box.height >= 2, box.intersects(listed.bounds) else { return true }
        let secret = isSecret(each)
        var name = clipped(string(each, kAXTitleAttribute))
        if name.isEmpty { name = clipped(string(each, kAXDescriptionAttribute)) }
        if name.isEmpty { name = clipped(string(each, "AXPlaceholderValue")) }
        var value = ""
        // The value of a secure field is never asked for.
        if !secret, let raw = attribute(each, kAXValueAttribute) {
            if let text = raw as? String { value = clipped(text) } else if let number = raw as? NSNumber { value = number.stringValue }
        }
        let type = kind(each)
        if !secret && name.isEmpty && value.isEmpty && ["group", "unknown", "image", "splitgroup", "scrollarea"].contains(type) { return true }
        found.append([
            "type": type, "name": name, "value": value, "r": integers(box), "password": secret,
            "enabled": (attribute(each, kAXEnabledAttribute) as? Bool) ?? true
        ])
        return found.count < 400
    }
    return found
}

func page(_ id: Int) -> [String] {
    guard let listed = windowOf(id) else { return [] }
    // Browsers keep their page's tree back until something asks for it.
    AXUIElementSetAttributeValue(application(listed.pid), "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
    guard let root = element(for: listed) else { return [] }
    var found: [String] = []
    walk(root) { each in
        if string(each, kAXRoleAttribute) == "AXWebArea", let url = attribute(each, "AXURL") as? URL {
            found.append(String(url.absoluteString.prefix(300)))
        }
        return found.count < 10
    }
    return found
}

func focus(_ id: Int) -> Bool {
    guard let listed = windowOf(id), let app = NSRunningApplication(processIdentifier: listed.pid) else { return false }
    app.activate(options: [])
    AXUIElementSetAttributeValue(application(listed.pid), kAXFrontmostAttribute as CFString, kCFBooleanTrue)
    if let window = element(for: listed) { AXUIElementPerformAction(window, kAXRaiseAction as CFString) }
    return true
}

// MARK: - State

func state() -> [String: Any] {
    listen()
    let session = CGSessionCopyCurrentDictionary() as? [String: Any]
    let locked = session == nil || (session?["CGSSessionScreenIsLocked"] as? Bool ?? false)
    let idle = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!)
    // What cannot be read counts as a password field: nothing is typed into it.
    var secret = !AXIsProcessTrusted() || IsSecureEventInputEnabled()
    var focused: Any = NSNull()
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, 1.0)
    if let raw = attribute(system, kAXFocusedUIElementAttribute), CFGetTypeID(raw) == AXUIElementGetTypeID() {
        let element = raw as! AXUIElement
        if isSecret(element) { secret = true }
        var name = string(element, kAXTitleAttribute)
        if name.isEmpty { name = string(element, kAXDescriptionAttribute) }
        focused = ["type": kind(element), "name": clipped(name)]
    }
    let screen = displays().reduce(CGRect.null) { $0.union($1) }
    let cursor = CGEvent(source: nil)?.location ?? .zero
    var answer: [String: Any] = [
        "locked": locked, "idleMs": Int(idle * 1000), "password": secret, "focus": focused,
        "cursor": [Int(cursor.x), Int(cursor.y)], "screen": screen.isNull ? [0, 0, 0, 0] : integers(screen)
    ]
    if tap != nil {
        answer["personMs"] = lastPerson == 0 ? 1_000_000_000 : Int((DispatchTime.now().uptimeNanoseconds - lastPerson) / 1_000_000)
    }
    return answer
}

// MARK: - Apps

func installed() -> [[String: Any]] {
    let home = FileManager.default.homeDirectoryForCurrentUser.path
    var found: [[String: Any]] = []
    for folder in ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities", "\(home)/Applications"] {
        for entry in (try? FileManager.default.contentsOfDirectory(atPath: folder)) ?? [] where entry.hasSuffix(".app") {
            let path = "\(folder)/\(entry)"
            guard let bundle = Bundle(path: path)?.bundleIdentifier else { continue }
            found.append(["name": String(entry.dropLast(4)), "path": bundle, "shortcut": path])
        }
    }
    return found
}

// MARK: - Input

let keyCodes: [String: CGKeyCode] = [
    "KeyA": 0, "KeyS": 1, "KeyD": 2, "KeyF": 3, "KeyH": 4, "KeyG": 5, "KeyZ": 6, "KeyX": 7, "KeyC": 8, "KeyV": 9, "IntlBackslash": 10, "KeyB": 11,
    "KeyQ": 12, "KeyW": 13, "KeyE": 14, "KeyR": 15, "KeyY": 16, "KeyT": 17, "Digit1": 18, "Digit2": 19, "Digit3": 20, "Digit4": 21, "Digit6": 22,
    "Digit5": 23, "Equal": 24, "Digit9": 25, "Digit7": 26, "Minus": 27, "Digit8": 28, "Digit0": 29, "BracketRight": 30, "KeyO": 31, "KeyU": 32,
    "BracketLeft": 33, "KeyI": 34, "KeyP": 35, "Enter": 36, "KeyL": 37, "KeyJ": 38, "Quote": 39, "KeyK": 40, "Semicolon": 41, "Backslash": 42,
    "Comma": 43, "Slash": 44, "KeyN": 45, "KeyM": 46, "Period": 47, "Tab": 48, "Space": 49, "Backquote": 50, "Backspace": 51, "Escape": 53,
    "MetaRight": 54, "MetaLeft": 55, "ShiftLeft": 56, "CapsLock": 57, "AltLeft": 58, "ControlLeft": 59, "ShiftRight": 60, "AltRight": 61,
    "ControlRight": 62, "NumpadEnter": 76, "F5": 96, "F6": 97, "F7": 98, "F3": 99, "F8": 100, "F9": 101, "F11": 103, "F10": 109, "F12": 111,
    "Insert": 114, "Home": 115, "PageUp": 116, "Delete": 117, "F4": 118, "End": 119, "F2": 120, "PageDown": 121, "F1": 122,
    "ArrowLeft": 123, "ArrowRight": 124, "ArrowDown": 125, "ArrowUp": 126
]

let source = CGEventSource(stateID: .combinedSessionState)
var flags: CGEventFlags = []
var pressed: Int? = nil
var pointer = CGEvent(source: nil)?.location ?? .zero
var lastDown: (at: CGPoint, time: UInt64, count: Int64) = (.zero, 0, 0)

func post(_ event: CGEvent?) {
    guard let event = event else { return }
    event.setIntegerValueField(.eventSourceUserData, value: ownMark)
    event.flags = flags
    event.post(tap: .cghidEventTap)
    usleep(2000)
}

func mouse(_ type: CGEventType, _ button: CGMouseButton, clicks: Int64 = 0) {
    let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: pointer, mouseButton: button)
    if clicks > 0 { event?.setIntegerValueField(.mouseEventClickState, value: clicks) }
    post(event)
}

func key(_ code: CGKeyCode, _ down: Bool) {
    let modifiers: [CGKeyCode: CGEventFlags] = [54: .maskCommand, 55: .maskCommand, 56: .maskShift, 60: .maskShift, 58: .maskAlternate, 61: .maskAlternate, 59: .maskControl, 62: .maskControl]
    if let flag = modifiers[code] {
        if down { flags.insert(flag) } else { flags.remove(flag) }
    }
    post(CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down))
}

/// Characters as they are, whatever the keyboard layout.
func type(_ text: String) {
    var run: [UniChar] = []
    func flush() {
        if run.isEmpty { return }
        for down in [true, false] {
            let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
            event?.keyboardSetUnicodeString(stringLength: run.count, unicodeString: run)
            post(event)
        }
        run = []
    }
    for character in text {
        if character == "\n" || character == "\r\n" || character == "\t" {
            flush()
            let code: CGKeyCode = character == "\t" ? 48 : 36
            key(code, true)
            key(code, false)
            continue
        }
        let units = Array(String(character).utf16)
        if run.count + units.count > 20 { flush() }
        run.append(contentsOf: units)
    }
    flush()
}

func input(_ parts: [String]) -> Bool {
    guard let what = parts.first, AXIsProcessTrusted() else { return false }
    let numbers = parts.dropFirst().compactMap { Int($0) }
    switch what {
    case "move":
        guard numbers.count == 2 else { return false }
        pointer = CGPoint(x: numbers[0], y: numbers[1])
        if pressed == 0 { mouse(.leftMouseDragged, .left) } else if pressed == 2 { mouse(.rightMouseDragged, .right) } else { mouse(.mouseMoved, .left) }
    case "button":
        guard parts.count == 3, let button = Int(parts[1]) else { return false }
        let down = parts[2] == "d"
        pressed = down ? button : nil
        if down {
            let now = DispatchTime.now().uptimeNanoseconds
            let again = now - lastDown.time < 500_000_000 && abs(lastDown.at.x - pointer.x) < 4 && abs(lastDown.at.y - pointer.y) < 4
            lastDown = (pointer, now, again ? lastDown.count + 1 : 1)
        }
        if button == 0 { mouse(down ? .leftMouseDown : .leftMouseUp, .left, clicks: lastDown.count) }
        else if button == 2 { mouse(down ? .rightMouseDown : .rightMouseUp, .right, clicks: lastDown.count) }
        else { mouse(down ? .otherMouseDown : .otherMouseUp, .center, clicks: lastDown.count) }
    case "wheel":
        guard numbers.count == 2 else { return false }
        // Down and right are positive in the request; up and left in the system.
        post(CGEvent(scrollWheelEvent2Source: source, units: .line, wheelCount: 2, wheel1: Int32(-numbers[1]), wheel2: Int32(-numbers[0]), wheel3: 0))
    case "key":
        guard parts.count == 3, let code = keyCodes[parts[1]] else { return false }
        key(code, parts[2] == "d")
    case "text":
        guard parts.count == 2, let data = Data(base64Encoded: parts[1]), let text = String(data: data, encoding: .utf8) else { return false }
        type(text)
    default:
        return false
    }
    return true
}

// MARK: - The loop

func handle(_ line: String) {
    let parts = line.components(separatedBy: "\t")
    guard parts.count >= 2, let id = Int(parts[1]) else { return }
    let rest = Array(parts.dropFirst(2))
    let number = rest.first.flatMap { Int($0) } ?? 0
    let value: Any
    switch parts[0] {
    case "windows": value = windows()
    case "tree": value = tree(number)
    case "state": value = state()
    case "page": value = page(number)
    case "focus": value = focus(number)
    case "apps": value = installed()
    case "input":
        if !input(rest) {
            say(["id": id, "error": true])
            return
        }
        value = true
    default:
        say(["id": id, "error": true])
        return
    }
    say(["id": id, "value": value])
}

// Requests are read aside and done on the main thread, whose run loop keeps the
// event tap and the system's list of apps current.
Thread {
    while let line = readLine() {
        DispatchQueue.main.sync { handle(line) }
    }
    exit(0)
}.start()
listen()
CFRunLoopRun()
