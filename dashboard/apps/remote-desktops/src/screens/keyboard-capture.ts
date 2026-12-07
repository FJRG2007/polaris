"use client";

/**
 * Keyboard capture on the session screen, the way Remote Desktop Connection
 * does it: the Windows key, Alt+Tab and the other shortcuts the system would
 * act on itself go to the remote computer while the session is in front.
 *
 * - In the Polaris desktop app on Windows, the app's keyboard hook takes them
 *   and hands them here (`window.polarisDesktop.keyboardCapture`); Ctrl+Alt+Home
 *   gives them back.
 * - In a browser, only `navigator.keyboard.lock` can, and only in full screen
 *   (Chromium browsers); holding Esc leaves full screen and the lock with it.
 * - Anywhere else the system keeps them, and the on-screen keyboard sends them.
 */

import { useEffect, useState } from "react";

export interface CapturedKey {
    readonly code: string;
    readonly down: boolean;
}

interface DesktopKeyboardCapture {
    set(on: boolean): Promise<boolean>;
    onKey(listener: (key: CapturedKey) => void): () => void;
    onRelease(listener: () => void): () => void;
}

interface KeyboardLock {
    lock(codes?: string[]): Promise<void>;
    unlock(): void;
}

export type CaptureMode = "desktop" | "browser" | "none";
export type CaptureStatus = "off" | "unsupported" | "needsFullscreen" | "active" | "released";

export interface CaptureEnvironment {
    readonly desktop: boolean;
    readonly keyboardLock: boolean;
}

/** Which capture this page can have. */
export function captureMode(environment: CaptureEnvironment): CaptureMode {
    if (environment.desktop) return "desktop";
    return environment.keyboardLock ? "browser" : "none";
}

/** What the toolbar says about capture, from what is wanted and what happened. */
export function captureStatus(input: { wanted: boolean; live: boolean; mode: CaptureMode; desktopOn: boolean | null; fullscreen: boolean; released: boolean }): CaptureStatus {
    if (!input.wanted || !input.live) return "off";
    if (input.released) return "released";
    if (input.mode === "desktop") return input.desktopOn === false ? (input.fullscreen ? "active" : "unsupported") : "active";
    if (input.mode === "browser") return input.fullscreen ? "active" : "needsFullscreen";
    return "unsupported";
}

/** The keys a browser lock asks for: the ones the system would otherwise keep. */
export const LOCKED_CODES = ["MetaLeft", "MetaRight", "Tab", "Escape", "AltLeft", "AltRight", "F4", "PrintScreen", "Space", "KeyW", "KeyN", "KeyT"];

const NAMED: Readonly<Record<string, readonly [key: string, keysym: number]>> = {
    MetaLeft: ["Meta", 0xffeb], MetaRight: ["Meta", 0xffec], ControlLeft: ["Control", 0xffe3], ControlRight: ["Control", 0xffe4],
    AltLeft: ["Alt", 0xffe9], AltRight: ["Alt", 0xffea], ShiftLeft: ["Shift", 0xffe1], ShiftRight: ["Shift", 0xffe2],
    Tab: ["Tab", 0xff09], Escape: ["Escape", 0xff1b], Enter: ["Enter", 0xff0d], Backspace: ["Backspace", 0xff08], Space: [" ", 0x20],
    Delete: ["Delete", 0xffff], Insert: ["Insert", 0xff63], Home: ["Home", 0xff50], End: ["End", 0xff57], PageUp: ["PageUp", 0xff55],
    PageDown: ["PageDown", 0xff56], ArrowLeft: ["ArrowLeft", 0xff51], ArrowUp: ["ArrowUp", 0xff52], ArrowRight: ["ArrowRight", 0xff53],
    ArrowDown: ["ArrowDown", 0xff54], PrintScreen: ["PrintScreen", 0xff61], Pause: ["Pause", 0xff13], ContextMenu: ["ContextMenu", 0xff67],
    CapsLock: ["CapsLock", 0xffe5], NumLock: ["NumLock", 0xff7f], ScrollLock: ["ScrollLock", 0xff14]
};

/** `KeyboardEvent.code` as the `key` a page would see and the X11 keysym VNC sends; null for a code this does not know. */
export function keyFor(code: string): { key: string; keysym: number } | null {
    const named = NAMED[code];
    if (named) return { key: named[0], keysym: named[1] };
    const fn = /^F([1-9]|1[0-2])$/.exec(code);
    if (fn) return { key: code, keysym: 0xffbd + Number(fn[1]) };
    const letter = /^Key([A-Z])$/.exec(code);
    if (letter) return { key: letter[1].toLowerCase(), keysym: letter[1].toLowerCase().charCodeAt(0) };
    const digit = /^Digit([0-9])$/.exec(code);
    if (digit) return { key: digit[1], keysym: digit[1].charCodeAt(0) };
    return null;
}

/** A combination pressed in order and released in reverse, as key events. */
export function chordEvents(codes: readonly string[]): CapturedKey[] {
    return [...codes.map((code) => ({ code, down: true })), ...[...codes].reverse().map((code) => ({ code, down: false }))];
}

function desktopBridge(): DesktopKeyboardCapture | null {
    if (typeof window === "undefined") return null;
    const bridge = (window as unknown as { polarisDesktop?: { keyboardCapture?: DesktopKeyboardCapture } }).polarisDesktop?.keyboardCapture;
    return bridge && typeof bridge.set === "function" ? bridge : null;
}

function keyboardLock(): KeyboardLock | null {
    if (typeof navigator === "undefined") return null;
    const lock = (navigator as unknown as { keyboard?: KeyboardLock }).keyboard;
    return lock && typeof lock.lock === "function" ? lock : null;
}

/**
 * Capture for one session: on while `wanted` and the session is live, keys the
 * desktop hook took passed to `send`. `released` is Ctrl+Alt+Home (or a lost
 * hook); `resume` takes the keyboard again.
 */
export function useKeyboardCapture(input: { wanted: boolean; live: boolean; fullscreen: boolean; send: (key: CapturedKey) => void }) {
    const { wanted, live, fullscreen, send } = input;
    const [mode] = useState<CaptureMode>(() => captureMode({ desktop: desktopBridge() !== null, keyboardLock: keyboardLock() !== null }));
    const [desktopOn, setDesktopOn] = useState<boolean | null>(null);
    const [released, setReleased] = useState(false);
    const active = wanted && live && !released;

    useEffect(() => {
        const bridge = desktopBridge();
        if (mode !== "desktop" || !bridge || !active) return;
        let gone = false;
        const offKey = bridge.onKey((key) => send(key));
        const offRelease = bridge.onRelease(() => setReleased(true));
        void bridge.set(true).then((on) => !gone && setDesktopOn(on), () => !gone && setDesktopOn(false));
        return () => {
            gone = true;
            offKey();
            offRelease();
            void bridge.set(false).catch(() => undefined);
        };
    }, [mode, active, send]);

    // Off Windows the desktop app has no hook; the browser lock still works in full screen.
    const browserLock = mode === "browser" || (mode === "desktop" && desktopOn === false);
    useEffect(() => {
        const lock = keyboardLock();
        if (!browserLock || !lock || !active || !fullscreen) return;
        void lock.lock(LOCKED_CODES).catch(() => undefined);
        return () => lock.unlock();
    }, [browserLock, active, fullscreen]);

    useEffect(() => {
        if (!live) setReleased(false);
    }, [live]);

    return {
        mode,
        status: captureStatus({ wanted, live, mode, desktopOn, fullscreen, released }),
        resume: () => setReleased(false)
    };
}
