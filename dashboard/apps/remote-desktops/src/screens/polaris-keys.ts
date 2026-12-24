"use client";

/**
 * Polaris's own keys over a remote session. Both clients take the keyboard for
 * the remote computer: the VNC client listens on its canvas and stops every
 * key there, so nothing above it ever hears one, and the RDP client listens on
 * the window and sends every key while it has focus. Either way Ctrl/Cmd+J
 * (Polar) and the search's keys (Alt+Space, Ctrl/Cmd+K, and whatever the
 * person moved them to) did nothing while connected.
 *
 * So, while the session screen is drawn, a capture listener on the window sees
 * a key before either client. One of Polaris's goes to Polaris instead of the
 * remote computer: the press is stopped, the session's focus let go (so the RDP
 * client stops sending), full screen left (Polar and the search draw outside
 * the session's frame), and the same press played again on the page, where the
 * shell's listeners answer it as they would anywhere else. Every other key,
 * including the shortcuts of the remote computer's own programs, is the
 * session's as before.
 *
 * The desktop app's system-wide keys (the launcher) never reach the page; its
 * keyboard hook leaves them to the system itself (`keyboard-hook.ts`, `keep`).
 */

import * as core from "@polaris/core";
import { matchShortcut } from "@polaris/ui";
import { useEffect, type RefObject } from "react";
import type { CapturedKey } from "./keyboard-capture";

/** Polar's panel, as `polar-state.tsx` opens it: Ctrl or Cmd with J, nothing else held. */
function isPolarToggle(event: KeyboardEvent): boolean {
    return (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "j"
    );
}

/** The shell's actions that answer anywhere, the session included. */
const GLOBAL_SHORTCUTS: readonly string[] = core
    .allShortcuts()
    .filter((definition) => definition.scope === "global")
    .map((definition) => definition.id);

/** The modifiers whose release the remote computer has to hear before the session lets go of the keyboard. */
const MODIFIER_CODES: ReadonlySet<string> = new Set([
    "ControlLeft",
    "ControlRight",
    "MetaLeft",
    "MetaRight",
    "AltLeft",
    "AltRight",
    "ShiftLeft",
    "ShiftRight"
]);

/**
 * Whether a press is one of Polaris's own, against the keys in force. Polar's
 * toggle counts only for an account that may use Polar, as the shell's own
 * listener does; for anybody else Ctrl/Cmd+J stays the remote computer's.
 */
export function isPolarisKey(
    event: KeyboardEvent,
    polar: boolean,
    match: typeof matchShortcut = matchShortcut
): boolean {
    if (event.isComposing) return false;
    return (polar && isPolarToggle(event)) || match(event, GLOBAL_SHORTCUTS) !== null;
}

export interface PolarisKeysOptions {
    /** Whether this account may use Polar (`usePolarAllowed`). */
    readonly polar: boolean;
    /** Sends a key to the remote computer: used to release the modifiers it already heard pressed. */
    readonly release: (key: CapturedKey) => void;
    readonly match?: typeof matchShortcut;
}

/** The same press, to play again outside the session. */
function replay(event: KeyboardEvent): KeyboardEvent {
    return new KeyboardEvent(event.type, {
        key: event.key,
        code: event.code,
        location: event.location,
        repeat: event.repeat,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        bubbles: true,
        cancelable: true
    });
}

/**
 * Keep Polaris's keys Polaris's while `frame` holds a remote session. A key is
 * the session's only when it was pressed inside the frame; anywhere else on the
 * page it is left alone.
 */
export function usePolarisKeysOverSession(
    frame: RefObject<HTMLElement | null>,
    options: PolarisKeysOptions
): void {
    const { polar, release, match = matchShortcut } = options;
    useEffect(() => {
        const replayed = new WeakSet<Event>();
        const held = new Set<string>();
        const inside = (event: KeyboardEvent, host: HTMLElement | null): host is HTMLElement =>
            !!host && event.target instanceof Node && host.contains(event.target);
        const onUp = (event: KeyboardEvent) => {
            held.delete(event.code);
        };
        const onBlur = () => held.clear();
        const onKey = (event: KeyboardEvent) => {
            const host = frame.current;
            if (replayed.has(event) || !inside(event, host)) return;
            if (!isPolarisKey(event, polar, match)) {
                if (MODIFIER_CODES.has(event.code)) held.add(event.code);
                return;
            }
            event.stopPropagation();
            event.preventDefault();
            for (const code of held) release({ code, down: false });
            held.clear();
            const focused = document.activeElement;
            if (focused instanceof HTMLElement && host.contains(focused)) focused.blur();
            if (document.fullscreenElement && host.contains(document.fullscreenElement))
                void document.exitFullscreen().catch(() => undefined);
            const again = replay(event);
            replayed.add(again);
            document.body.dispatchEvent(again);
        };
        window.addEventListener("keydown", onKey, true);
        window.addEventListener("keyup", onUp, true);
        window.addEventListener("blur", onBlur);
        return () => {
            window.removeEventListener("keydown", onKey, true);
            window.removeEventListener("keyup", onUp, true);
            window.removeEventListener("blur", onBlur);
        };
    }, [frame, polar, release, match]);
}
