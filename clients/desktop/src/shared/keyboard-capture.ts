/**
 * Keyboard capture for a remote desktop session, the way mstsc does it: while
 * the session's window is in front, the keys the system would otherwise act
 * on itself - the Windows key, Alt+Tab, Win+D, Ctrl+Esc, Alt+F4, Print Screen -
 * go to the remote computer instead. Ctrl+Alt+Home hands the keyboard back.
 *
 * This file holds the parts with no system in them: what a line from the hook
 * helper means (`parseHookLine`, `codeForKey`) and when the hook should be on
 * (`captureStep`). The helper itself is Windows only today
 * (`main/keyboard-hook.ts`); a macOS (event tap) or Linux (XGrabKeyboard)
 * helper only has to print the same lines.
 */

/** A key the helper took away from the system, as `KeyboardEvent.code`. */
export interface CapturedKey {
    readonly code: string;
    readonly down: boolean;
}

export type HookLine = { readonly kind: "key"; readonly key: CapturedKey; } | { readonly kind: "release"; } | { readonly kind: "ready"; } | { readonly kind: "failed"; };

/** LLKHF_EXTENDED: the E0-prefixed half of a pair, like the right Ctrl or the arrows. */
const EXTENDED = 0x01;

/** Set 1 scan codes, as a low-level hook reports them, to `KeyboardEvent.code`
 *  - the physical key, so it is the same on every keyboard layout. Same table
 *  Chromium uses on Windows (`dom_code_data.inc`). */
const PLAIN: Readonly<Record<number, string>> = {
    0x01: "Escape", 0x02: "Digit1", 0x03: "Digit2", 0x04: "Digit3", 0x05: "Digit4", 0x06: "Digit5", 0x07: "Digit6",
    0x08: "Digit7", 0x09: "Digit8", 0x0a: "Digit9", 0x0b: "Digit0", 0x0c: "Minus", 0x0d: "Equal", 0x0e: "Backspace",
    0x0f: "Tab", 0x10: "KeyQ", 0x11: "KeyW", 0x12: "KeyE", 0x13: "KeyR", 0x14: "KeyT", 0x15: "KeyY", 0x16: "KeyU",
    0x17: "KeyI", 0x18: "KeyO", 0x19: "KeyP", 0x1a: "BracketLeft", 0x1b: "BracketRight", 0x1c: "Enter", 0x1d: "ControlLeft",
    0x1e: "KeyA", 0x1f: "KeyS", 0x20: "KeyD", 0x21: "KeyF", 0x22: "KeyG", 0x23: "KeyH", 0x24: "KeyJ", 0x25: "KeyK",
    0x26: "KeyL", 0x27: "Semicolon", 0x28: "Quote", 0x29: "Backquote", 0x2a: "ShiftLeft", 0x2b: "Backslash", 0x2c: "KeyZ",
    0x2d: "KeyX", 0x2e: "KeyC", 0x2f: "KeyV", 0x30: "KeyB", 0x31: "KeyN", 0x32: "KeyM", 0x33: "Comma", 0x34: "Period",
    0x35: "Slash", 0x36: "ShiftRight", 0x37: "NumpadMultiply", 0x38: "AltLeft", 0x39: "Space", 0x3a: "CapsLock",
    0x3b: "F1", 0x3c: "F2", 0x3d: "F3", 0x3e: "F4", 0x3f: "F5", 0x40: "F6", 0x41: "F7", 0x42: "F8", 0x43: "F9", 0x44: "F10",
    0x45: "Pause", 0x46: "ScrollLock", 0x47: "Numpad7", 0x48: "Numpad8", 0x49: "Numpad9", 0x4a: "NumpadSubtract",
    0x4b: "Numpad4", 0x4c: "Numpad5", 0x4d: "Numpad6", 0x4e: "NumpadAdd", 0x4f: "Numpad1", 0x50: "Numpad2", 0x51: "Numpad3",
    0x52: "Numpad0", 0x53: "NumpadDecimal", 0x54: "PrintScreen", 0x56: "IntlBackslash", 0x57: "F11", 0x58: "F12",
    0x70: "KanaMode", 0x73: "IntlRo", 0x79: "Convert", 0x7b: "NonConvert", 0x7d: "IntlYen"
};

const EXTENDED_CODES: Readonly<Record<number, string>> = {
    0x1c: "NumpadEnter", 0x1d: "ControlRight", 0x35: "NumpadDivide", 0x37: "PrintScreen", 0x38: "AltRight",
    0x45: "NumLock", 0x47: "Home", 0x48: "ArrowUp", 0x49: "PageUp", 0x4b: "ArrowLeft", 0x4d: "ArrowRight",
    0x4f: "End", 0x50: "ArrowDown", 0x51: "PageDown", 0x52: "Insert", 0x53: "Delete", 0x5b: "MetaLeft",
    0x5c: "MetaRight", 0x5d: "ContextMenu"
};

/** Virtual-key codes, for the keys a hook sometimes reports with no scan code
 *  (synthesized by a driver or a remapping tool). */
const BY_VIRTUAL_KEY: Readonly<Record<number, string>> = {
    0x09: "Tab", 0x1b: "Escape", 0x20: "Space", 0x2c: "PrintScreen", 0x5b: "MetaLeft", 0x5c: "MetaRight", 0x5d: "ContextMenu",
    0x73: "F4", 0x24: "Home", 0x44: "KeyD", 0xa2: "ControlLeft", 0xa3: "ControlRight", 0xa4: "AltLeft", 0xa5: "AltRight"
};

/** The `KeyboardEvent.code` of what a low-level hook reported, or null when it
 *  is a key nothing on the other side would understand. */
export function codeForKey(virtualKey: number, scanCode: number, flags: number): string | null {
    const table = (flags & EXTENDED) !== 0 ? EXTENDED_CODES : PLAIN;
    return table[scanCode] ?? BY_VIRTUAL_KEY[virtualKey] ?? null;
}

const NUMBER = /^\d{1,10}$/;

/**
 * One line of the helper's output: `d|u <vk> <scan> <flags>` for a key taken
 * from the system, `release` after Ctrl+Alt+Home, `ready` once it is running,
 * `failed` when the system refused the hook. Anything else is not a line it
 * wrote, and means nothing.
 */
export function parseHookLine(line: string): HookLine | null {
    const text = line.trim();
    if (text === "release" || text === "ready" || text === "failed") return { kind: text };
    const parts = text.split(" ");
    if (parts.length !== 4 || (parts[0] !== "d" && parts[0] !== "u")) return null;
    if (!parts.slice(1).every((part) => NUMBER.test(part))) return null;
    const [virtualKey = 0, scanCode = 0, flags = 0] = parts.slice(1).map(Number);
    const code = codeForKey(virtualKey, scanCode, flags);
    return code ? { kind: "key", key: { code, down: parts[0] === "d" } } : null;
}

/**
 * When the hook is on. `idle`: the page has not asked. `armed`: it has, but the
 * window is not in front, so the system keeps its keys. `capturing`: the hook
 * is on. `released`: the person pressed Ctrl+Alt+Home - the hook stays off
 * until the page asks again or the window comes back to the front.
 */
export type CapturePhase = "idle" | "armed" | "capturing" | "released";

export interface CaptureState {
    readonly phase: CapturePhase;
    readonly focused: boolean;
}

export type CaptureEvent =
    | { readonly type: "want"; readonly on: boolean; }
    | { readonly type: "focus"; }
    | { readonly type: "blur"; }
    | { readonly type: "minimize"; }
    | { readonly type: "escape"; }
    | { readonly type: "closed"; }
    | { readonly type: "sessionEnd"; };

export type CaptureEffect = "hookOn" | "hookOff" | "notifyRelease";

export function initialCapture(focused: boolean): CaptureState {
    return { phase: "idle", focused };
}

function next(state: CaptureState, event: CaptureEvent): CaptureState {
    switch (event.type) {
        case "want":
            if (!event.on) return { ...state, phase: "idle" };
            return { ...state, phase: state.focused ? "capturing" : "armed" };
        case "focus":
            return { focused: true, phase: state.phase === "idle" ? "idle" : "capturing" };
        case "blur":
        case "minimize":
            return { focused: false, phase: state.phase === "idle" ? "idle" : "armed" };
        case "escape":
            return state.phase === "capturing" ? { ...state, phase: "released" } : state;
        case "closed":
        case "sessionEnd":
            return { ...state, phase: "idle" };
    }
}

/** One step: the new state, and what has to happen for the hook to match it.
 *  The hook is on in `capturing` and nowhere else. */
export function captureStep(state: CaptureState, event: CaptureEvent): { state: CaptureState; effects: CaptureEffect[]; } {
    const after = next(state, event);
    const effects: CaptureEffect[] = [];
    const was = state.phase === "capturing";
    const is = after.phase === "capturing";
    if (!was && is) effects.push("hookOn");
    if (was && !is) effects.push("hookOff");
    if (event.type === "escape" && was) effects.push("notifyRelease");
    return { state: after, effects };
}
