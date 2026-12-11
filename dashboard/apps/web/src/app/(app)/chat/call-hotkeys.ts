"use client";

/**
 * The two keys every voice application has: F9 mutes, F10 deafens - by
 * default; they are the shared table's `chat.toggleMic` and `chat.toggleDeafen`,
 * so somebody can move them in Keyboard shortcuts.
 *
 * Bound by whatever holds the call, not by the screen that draws it. They used
 * to be bound by the room, so they worked while the room was on screen and did
 * nothing anywhere else - while the bar that follows the call across Polaris
 * said "Deafen (F10)" on its button. Pressing it from another page did nothing,
 * which is what "deafen only works sometimes" was.
 *
 * Exactly one binding per call, which is why it lives there and nowhere else:
 * two listeners for the same key would each toggle, and a press would undo
 * itself.
 *
 * Taken from the browser rather than left to it - F10 opens a menu bar in some
 * of them, and a shortcut that sometimes opens a menu instead of muting you is
 * worse than no shortcut. Function keys type nothing, so this is safe over a
 * composer somebody is writing in.
 */

import * as core from "@polaris/core";
import { shortcutBindings } from "@polaris/ui";
import { useEffect, useRef } from "react";
import { keyboardIsBusy } from "@/lib/keyboard";
import { desktopBridge } from "@/lib/desktop-bridge";

/** Which control a key press is for, or null for any other key - against the
 *  keys in force, or the defaults when none are given. Pure, so the rule can
 *  be asserted without a keyboard. A held key repeating is not another press. */
export function callHotkey(
    event: {
        readonly key: string;
        readonly code?: string;
        readonly ctrlKey: boolean;
        readonly metaKey: boolean;
        readonly altKey: boolean;
        readonly shiftKey?: boolean;
        readonly repeat: boolean;
        /** Mid-composition in an input method, or a dead key waiting for its
         *  letter - typing, never a shortcut. */
        readonly isComposing?: boolean;
        /** AltGr held. Windows reports it as Ctrl+Alt, so on a Spanish keyboard
         *  typing "@" (AltGr+2) or "[" reads as a Ctrl+Alt chord. */
        readonly altGraph?: boolean;
    },
    bindings: ReadonlyMap<string, readonly string[]> = core.resolveShortcuts()
): "mic" | "deafen" | null {
    if (event.repeat) return null;
    // Text being typed is never a mute: a dead key or an input method's
    // composition, and an AltGr character, all arrive looking like a press.
    if (event.isComposing || event.altGraph || TYPING_KEYS.has(event.key)) return null;
    // Read field by field: a DOM event's keys are getters, which a spread drops.
    const press = {
        key: event.key,
        code: event.code,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey ?? false
    };
    const id = core.shortcutMatching(bindings, press, [
        "chat.toggleMic",
        "chat.toggleDeafen"
    ]);
    if (id === "chat.toggleMic") return "mic";
    if (id === "chat.toggleDeafen") return "deafen";
    return null;
}

/** Keys that are part of typing a character rather than a key of their own. */
const TYPING_KEYS = new Set(["Dead", "Process", "Unidentified", "Compose"]);

export function useCallHotkeys(
    call: { readonly toggleMic: () => void; readonly toggleDeafen: () => void },
    active: boolean
): void {
    // The latest controls, so the listener is added once per call rather than
    // on every render of the provider.
    const controls = useRef(call);
    controls.current = call;

    useEffect(() => {
        if (!active) return;
        const press = (which: "mic" | "deafen") => {
            if (which === "mic") controls.current.toggleMic();
            else controls.current.toggleDeafen();
        };
        // In the desktop app the system holds the keys, so they work with
        // another program in front, as in any voice app. A control it held is
        // not also heard here: the system gives the press to it alone, and two
        // listeners would each toggle.
        const desktop = desktopBridge();
        const global = { mic: false, deafen: false };
        let stopHearing: (() => void) | null = null;
        let ended = false;
        if (desktop?.setCallHotkeys && desktop.onCallHotkey) {
            const bindings = shortcutBindings();
            stopHearing = desktop.onCallHotkey(press);
            void desktop
                .setCallHotkeys({
                    mic: core.keysOf(bindings, "chat.toggleMic"),
                    deafen: core.keysOf(bindings, "chat.toggleDeafen")
                })
                .then((held) => {
                    if (ended) return;
                    global.mic = held.mic;
                    global.deafen = held.deafen;
                })
                .catch(() => undefined);
        }
        const onKey = (event: KeyboardEvent) => {
            const which = callHotkey(
                {
                    key: event.key,
                    code: event.code,
                    ctrlKey: event.ctrlKey,
                    metaKey: event.metaKey,
                    altKey: event.altKey,
                    shiftKey: event.shiftKey,
                    repeat: event.repeat,
                    isComposing: event.isComposing,
                    altGraph: event.getModifierState?.("AltGraph") === true
                },
                shortcutBindings()
            );
            if (!which) return;
            // A key moved onto something that types (a letter, a digit) is
            // left to the field somebody is typing in, like push to talk.
            if (typesText(event) && keyboardIsBusy(event)) return;
            event.preventDefault();
            if (global[which]) return;
            press(which);
        };
        window.addEventListener("keydown", onKey);
        return () => {
            ended = true;
            window.removeEventListener("keydown", onKey);
            stopHearing?.();
            void desktop?.setCallHotkeys?.(null).catch(() => undefined);
        };
    }, [active]);
}

/** Whether a press puts a character into a field: one printable key, with no
 *  Ctrl or Cmd held. */
function typesText(event: KeyboardEvent): boolean {
    return [...event.key].length === 1 && !event.ctrlKey && !event.metaKey;
}
