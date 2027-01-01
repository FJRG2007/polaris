/**
 * Whether this computer can be used by Polar, and what is missing if not; and
 * the keys of each system. Pure: the facts are handed in.
 */

export type Permission = "screen" | "accessibility";

export type Unsupported =
    | "system"
    /** The desktop does not let an app see which window is where. */
    | "wayland"
    | "no-display"
    /** The desktop does not describe what is on screen (no AT-SPI). */
    | "no-accessibility"
    /** This copy of the app came without the macOS helper. */
    | "no-helper";

export type Support =
    | { readonly kind: "ready"; }
    | { readonly kind: "permissions"; readonly missing: readonly Permission[]; }
    | { readonly kind: "unsupported"; readonly reason: Unsupported; };

export interface SupportFacts {
    readonly platform: string;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly helper: boolean;
    readonly accessibilityBus: boolean;
    readonly screenRecording: boolean;
    readonly accessibility: boolean;
}

export function isWayland(env: SupportFacts["env"]): boolean {
    return env["XDG_SESSION_TYPE"] === "wayland" || Boolean(env["WAYLAND_DISPLAY"]);
}

export function supportOf(facts: SupportFacts): Support {
    const no = (reason: Unsupported): Support => ({ kind: "unsupported", reason });
    if (facts.platform === "win32") return { kind: "ready" };
    if (facts.platform === "linux") {
        if (isWayland(facts.env)) return no("wayland");
        if (!facts.env["DISPLAY"]) return no("no-display");
        return facts.accessibilityBus ? { kind: "ready" } : no("no-accessibility");
    }
    if (facts.platform !== "darwin") return no("system");
    if (!facts.helper) return no("no-helper");
    const missing: Permission[] = [];
    if (!facts.screenRecording) missing.push("screen");
    if (!facts.accessibility) missing.push("accessibility");
    return missing.length ? { kind: "permissions", missing } : { kind: "ready" };
}

/** The key that stops Polar from anywhere. A Mac keyboard has no End key. */
export function stopKey(platform: string): { accelerator: string; keys: string; } {
    return platform === "darwin"
        ? { accelerator: "Control+Alt+Escape", keys: "Control+Option+Esc" }
        : { accelerator: "CommandOrControl+Alt+End", keys: "Ctrl+Alt+End" };
}

/** The shortcuts offered for the bar; the first is the default. */
export function barShortcuts(platform: string): readonly string[] {
    return platform === "darwin"
        ? ["Control+Space", "Control+Alt+Space", "CommandOrControl+Shift+Space"]
        : ["Control+Alt+Space", "Control+Shift+Space", "Alt+Shift+Space"];
}

/** Those offered for sending the window in front; the first is the default. */
export const WINDOW_SHORTCUTS: readonly string[] = ["CommandOrControl+Alt+Period", "CommandOrControl+Alt+Comma", "CommandOrControl+Shift+Period"];
