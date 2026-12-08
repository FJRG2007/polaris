"use client";

/**
 * How this device shows Hospitality: the view (standard Polaris density or
 * basic - big targets, few words) and touch mode (bigger targets and spacing
 * for a finger). Both belong to the device, not the venue or the person, so a
 * touch PC at the bar stays in touch mode for whoever is on shift.
 *
 * One store for every screen on the page: the switch in the tab strip and the
 * one in the venue settings change the screen under them at once, and a second
 * tab follows through the storage event. Storage blocked: the choice lasts the
 * visit.
 */

import { useEffect, useSyncExternalStore } from "react";

export type HospitalityMode = "standard" | "basic";
export type TouchPref = "auto" | "on" | "off";
/** The address a linked device works on: the one it was opened from, or the venue's local network. */
export type ConnectionPref = "opened" | "lan";
/** Whether the line saying what each screen is for shows beside the tabs. */
export type HintsPref = "on" | "off";

const MODE_KEY = "hospitality:mode";
const TOUCH_KEY = "hospitality:touch";
const CONNECTION_KEY = "hospitality:connection";
const HINTS_KEY = "hospitality:hints";
const KEYS = [MODE_KEY, TOUCH_KEY, CONNECTION_KEY, HINTS_KEY];
const COARSE = "(any-pointer: coarse)";

const memory = new Map<string, string>();
const listeners = new Set<() => void>();

function read<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
    let value = memory.get(key) ?? null;
    if (value === null) {
        try {
            value = localStorage.getItem(key);
        } catch {
            value = null;
        }
    }
    return allowed.includes(value as T) ? (value as T) : fallback;
}

function write(key: string, value: string) {
    memory.set(key, value);
    try {
        localStorage.setItem(key, value);
    } catch {
        // Storage blocked: the memory copy carries the choice for this visit.
    }
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    const onStorage = (e: StorageEvent) => {
        if (e.key !== null && !KEYS.includes(e.key)) return;
        if (e.key) memory.delete(e.key);
        listener();
    };
    const media = typeof matchMedia === "function" ? matchMedia(COARSE) : null;
    window.addEventListener("storage", onStorage);
    media?.addEventListener?.("change", listener);
    return () => {
        listeners.delete(listener);
        window.removeEventListener("storage", onStorage);
        media?.removeEventListener?.("change", listener);
    };
}

const MODES = ["standard", "basic"] as const;
const TOUCHES = ["auto", "on", "off"] as const;
const CONNECTIONS = ["opened", "lan"] as const;
const HINTS = ["on", "off"] as const;

/** The view chosen on this device. */
export function useHospitalityMode(): [HospitalityMode, (mode: HospitalityMode) => void] {
    const mode = useSyncExternalStore(subscribe, () => read(MODE_KEY, MODES, "standard"), () => "standard" as const);
    return [mode, (next) => write(MODE_KEY, next)];
}

/** The touch setting chosen on this device: automatic, always or never. */
export function useTouchPref(): [TouchPref, (pref: TouchPref) => void] {
    const pref = useSyncExternalStore(subscribe, () => read(TOUCH_KEY, TOUCHES, "auto"), () => "auto" as const);
    return [pref, (next) => write(TOUCH_KEY, next)];
}

/** The address this device works on; "opened" (the address it was opened from) until somebody chooses the local network. */
export function useConnectionPref(): [ConnectionPref, (pref: ConnectionPref) => void] {
    const pref = useSyncExternalStore(subscribe, () => read(CONNECTION_KEY, CONNECTIONS, "opened"), () => "opened" as const);
    return [pref, (next) => write(CONNECTION_KEY, next)];
}

/** The screen tips on this device: shown until somebody hides them, then hidden for good (BUG-0346). */
export function useHintsPref(): [HintsPref, (pref: HintsPref) => void] {
    const pref = useSyncExternalStore(subscribe, () => read(HINTS_KEY, HINTS, "on"), () => "on" as const);
    return [pref, (next) => write(HINTS_KEY, next)];
}

/** Whether this screen reads as a touch screen: a coarse pointer, or any touch points at all (a touch PC with a mouse). */
export function detectTouch(): boolean {
    if (typeof window === "undefined") return false;
    const coarse = typeof matchMedia === "function" && matchMedia(COARSE).matches;
    return coarse || (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0);
}

/** Whether touch mode is on right now, after resolving "automatic". */
export function useTouchActive(): boolean {
    const [pref] = useTouchPref();
    const detected = useSyncExternalStore(subscribe, detectTouch, () => false);
    return pref === "on" || (pref === "auto" && detected);
}

/**
 * Whether this device is used by hand: touch mode or the basic view. For a
 * design-system control whose size is a prop a class cannot reach (a
 * segmented control): its large size by hand, its default on a desk.
 */
export function useHandSized(): boolean {
    const [mode] = useHospitalityMode();
    const touch = useTouchActive();
    return touch || mode === "basic";
}

/**
 * Puts the resolved settings on `<html>` (`data-hosp-touch`, `data-hosp-view`)
 * so every hospitality class reaches dialogs and menus drawn in portals too.
 * Removed when the hospitality page goes, so the rest of Polaris is untouched.
 */
export function useViewPrefsOnRoot() {
    const [mode] = useHospitalityMode();
    const touch = useTouchActive();
    useEffect(() => {
        const root = document.documentElement;
        root.dataset.hospTouch = touch ? "on" : "off";
        root.dataset.hospView = mode;
        return () => {
            delete root.dataset.hospTouch;
            delete root.dataset.hospView;
        };
    }, [mode, touch]);
}
