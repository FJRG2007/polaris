/**
 * Control of this computer by somebody watching its screen in a call: the
 * input a page may pass on, checked by hand (the main process takes nothing
 * from a page unchecked), and how each event becomes what the Windows input
 * helper (`main/remote-control.ts`) types.
 *
 * Keys travel by their place on the keyboard (`KeyboardEvent.code`) and are
 * typed as scan codes, so the controller's keyboard layout does not matter: the
 * key at the same place is pressed here, as Remote Desktop does it. Pointer
 * positions travel as fractions of the shared screen and are turned into this
 * computer's pixels against that screen only, so input can never land outside
 * what the controller can see.
 */

export type ControlInput =
    | { readonly t: "move"; readonly x: number; readonly y: number; }
    | { readonly t: "button"; readonly b: 0 | 1 | 2; readonly down: boolean; }
    | { readonly t: "wheel"; readonly dx: number; readonly dy: number; }
    | { readonly t: "key"; readonly code: string; readonly down: boolean; };

/** Events one call may carry: a burst of pointer moves, never a flood. */
export const MAX_CONTROL_BATCH = 64;

/** One notch of a wheel, as Windows counts it. */
const WHEEL_DELTA = 120;

const fraction = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;

/** One event from a page, or null when it is not exactly one. */
export function parseControlInput(raw: unknown): ControlInput | null {
    if (!raw || typeof raw !== "object") return null;
    const event = raw as Record<string, unknown>;
    switch (event["t"]) {
        case "move":
            return fraction(event["x"]) && fraction(event["y"]) ? { t: "move", x: event["x"], y: event["y"] } : null;
        case "button": {
            const b = event["b"];
            return (b === 0 || b === 1 || b === 2) && typeof event["down"] === "boolean" ? { t: "button", b, down: event["down"] } : null;
        }
        case "wheel": {
            const dx = event["dx"];
            const dy = event["dy"];
            const notches = (value: unknown): value is number => Number.isInteger(value) && Math.abs(value as number) <= 20;
            return notches(dx) && notches(dy) && (dx !== 0 || dy !== 0) ? { t: "wheel", dx, dy } : null;
        }
        case "key": {
            const code = event["code"];
            return typeof code === "string" && Object.hasOwn(SCAN_CODES, code) && typeof event["down"] === "boolean" ? { t: "key", code, down: event["down"] } : null;
        }
        default:
            return null;
    }
}

/** A key event well formed but for a key this computer has no scan code for. */
function unknownKey(raw: unknown): boolean {
    if (!raw || typeof raw !== "object") return false;
    const event = raw as Record<string, unknown>;
    return event["t"] === "key" && typeof event["code"] === "string" && /^[A-Za-z0-9]{1,24}$/.test(event["code"]) && typeof event["down"] === "boolean";
}

/**
 * Every event of a batch, or null when the batch or any event in it is not one.
 * A key with no scan code here is skipped alone, so the key-ups and button-ups
 * sent beside it still land.
 */
export function parseControlBatch(raw: unknown): ControlInput[] | null {
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_CONTROL_BATCH) return null;
    const events: ControlInput[] = [];
    for (const item of raw) {
        const event = parseControlInput(item);
        if (event) events.push(event);
        else if (!unknownKey(item)) return null;
    }
    return events;
}

/** `KeyboardEvent.code` as a set-1 scan code and whether it is an extended (E0) key. */
export const SCAN_CODES: Readonly<Record<string, readonly [scan: number, extended: boolean]>> = Object.freeze({
    Escape: [0x01, false], Digit1: [0x02, false], Digit2: [0x03, false], Digit3: [0x04, false], Digit4: [0x05, false],
    Digit5: [0x06, false], Digit6: [0x07, false], Digit7: [0x08, false], Digit8: [0x09, false], Digit9: [0x0a, false],
    Digit0: [0x0b, false], Minus: [0x0c, false], Equal: [0x0d, false], Backspace: [0x0e, false], Tab: [0x0f, false],
    KeyQ: [0x10, false], KeyW: [0x11, false], KeyE: [0x12, false], KeyR: [0x13, false], KeyT: [0x14, false],
    KeyY: [0x15, false], KeyU: [0x16, false], KeyI: [0x17, false], KeyO: [0x18, false], KeyP: [0x19, false],
    BracketLeft: [0x1a, false], BracketRight: [0x1b, false], Enter: [0x1c, false], ControlLeft: [0x1d, false],
    KeyA: [0x1e, false], KeyS: [0x1f, false], KeyD: [0x20, false], KeyF: [0x21, false], KeyG: [0x22, false],
    KeyH: [0x23, false], KeyJ: [0x24, false], KeyK: [0x25, false], KeyL: [0x26, false], Semicolon: [0x27, false],
    Quote: [0x28, false], Backquote: [0x29, false], ShiftLeft: [0x2a, false], Backslash: [0x2b, false],
    KeyZ: [0x2c, false], KeyX: [0x2d, false], KeyC: [0x2e, false], KeyV: [0x2f, false], KeyB: [0x30, false],
    KeyN: [0x31, false], KeyM: [0x32, false], Comma: [0x33, false], Period: [0x34, false], Slash: [0x35, false],
    ShiftRight: [0x36, false], NumpadMultiply: [0x37, false], AltLeft: [0x38, false], Space: [0x39, false],
    CapsLock: [0x3a, false], F1: [0x3b, false], F2: [0x3c, false], F3: [0x3d, false], F4: [0x3e, false],
    F5: [0x3f, false], F6: [0x40, false], F7: [0x41, false], F8: [0x42, false], F9: [0x43, false], F10: [0x44, false],
    NumLock: [0x45, true], ScrollLock: [0x46, false], Numpad7: [0x47, false], Numpad8: [0x48, false],
    Numpad9: [0x49, false], NumpadSubtract: [0x4a, false], Numpad4: [0x4b, false], Numpad5: [0x4c, false],
    Numpad6: [0x4d, false], NumpadAdd: [0x4e, false], Numpad1: [0x4f, false], Numpad2: [0x50, false],
    Numpad3: [0x51, false], Numpad0: [0x52, false], NumpadDecimal: [0x53, false], IntlBackslash: [0x56, false],
    F11: [0x57, false], F12: [0x58, false],
    NumpadEnter: [0x1c, true], ControlRight: [0x1d, true], NumpadDivide: [0x35, true], PrintScreen: [0x37, true],
    AltRight: [0x38, true], Home: [0x47, true], ArrowUp: [0x48, true], PageUp: [0x49, true], ArrowLeft: [0x4b, true],
    ArrowRight: [0x4d, true], End: [0x4f, true], ArrowDown: [0x50, true], PageDown: [0x51, true], Insert: [0x52, true],
    Delete: [0x53, true], MetaLeft: [0x5b, true], MetaRight: [0x5c, true], ContextMenu: [0x5d, true]
});

export interface PixelRect {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

/**
 * One event as a line for the input helper, against the shared screen's
 * rectangle in physical pixels: `m <x> <y>`, `b <button> <d|u>`,
 * `w <dy> <dx>` (wheel units), `k <scan> <0|1 extended> <d|u>`.
 */
export function helperLine(event: ControlInput, screen: PixelRect): string {
    switch (event.t) {
        case "move": {
            const x = screen.x + Math.min(screen.width - 1, Math.round(event.x * (screen.width - 1)));
            const y = screen.y + Math.min(screen.height - 1, Math.round(event.y * (screen.height - 1)));
            return `m ${x} ${y}`;
        }
        case "button":
            return `b ${event.b} ${event.down ? "d" : "u"}`;
        case "wheel":
            return `w ${-event.dy * WHEEL_DELTA} ${event.dx * WHEEL_DELTA}`;
        case "key": {
            const [scan, extended] = SCAN_CODES[event.code]!;
            return `k ${scan} ${extended ? 1 : 0} ${event.down ? "d" : "u"}`;
        }
    }
}

/**
 * Tracks what is held down, so ending control lets go of everything: a key or
 * button the controller held when it ended must not stay pressed here.
 */
export class HeldInput {
    private readonly keys = new Set<string>();
    private readonly buttons = new Set<0 | 1 | 2>();

    note(event: ControlInput): void {
        if (event.t === "key") {
            if (event.down) this.keys.add(event.code);
            else this.keys.delete(event.code);
        } else if (event.t === "button") {
            if (event.down) this.buttons.add(event.b);
            else this.buttons.delete(event.b);
        }
    }

    /** The events that let go of everything still held, and forget it. */
    release(): ControlInput[] {
        const ups: ControlInput[] = [
            ...[...this.keys].map((code) => ({ t: "key", code, down: false }) as const),
            ...[...this.buttons].map((b) => ({ t: "button", b, down: false }) as const)
        ];
        this.keys.clear();
        this.buttons.clear();
        return ups;
    }
}

/** What the page shows on the indicator, checked: short plain text only. */
export interface ControlIndicatorText {
    /** "Ana is controlling your computer", in the page's language. */
    readonly title: string;
    readonly stop: string;
    /** The hotkey line, with `{keys}` where the keys go. */
    readonly hotkey: string;
}

/** The start request from a page, or null when it is not one. */
export function parseControlStart(raw: unknown): ControlIndicatorText | null {
    if (!raw || typeof raw !== "object") return null;
    const input = raw as Record<string, unknown>;
    const text = (value: unknown, max: number): value is string =>
        typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
    if (!text(input["title"], 200) || !text(input["stop"], 60) || !text(input["hotkey"], 120)) return null;
    return { title: input["title"].trim(), stop: input["stop"].trim(), hotkey: input["hotkey"].trim() };
}

/** Why control ended, as the page is told. */
export type ControlStopReason = "stopped" | "hotkey" | "indicator" | "share-ended" | "helper-failed";

/** The always-visible indicator, as a page with no script and nothing loaded from anywhere. */
export function indicatorHtml(text: ControlIndicatorText, hotkey: string | null): string {
    const escape = (value: string) =>
        value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
    const line = hotkey ? `<span class="k">${escape(text.hotkey.replace("{keys}", hotkey))}</span>` : "";
    return [
        "<!doctype html><html><head><meta charset=\"utf-8\">",
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'\">",
        "<style>html,body{margin:0;height:100%;overflow:hidden;font:13px system-ui,sans-serif;-webkit-user-select:none}",
        "body{display:flex;align-items:center;gap:10px;padding:0 10px;box-sizing:border-box;background:#b42318;color:#fff;-webkit-app-region:drag}",
        ".t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}",
        ".k{opacity:.85;white-space:nowrap}",
        "a{-webkit-app-region:no-drag;background:#fff;color:#b42318;border-radius:6px;padding:5px 12px;text-decoration:none;font-weight:600;white-space:nowrap}</style>",
        `</head><body><span class="t" title="${escape(text.title)}">${escape(text.title)}</span>${line}`,
        `<a href="polaris-control:stop">${escape(text.stop)}</a></body></html>`
    ].join("");
}
