"use client";

/**
 * This computer joins Polar Code by itself: Polaris open in the desktop app,
 * signed in, pairs the app's runner without anybody pressing anything. The
 * server opens the same one-use code the manual pairing used and the page
 * hands it straight to the app (`bridge.pair`), so every desktop version that
 * could pair before pairs here, and the credential still goes only from
 * Polaris to the runner. An account that may not start sessions, a computer
 * its owner turned off, or a browser without the app gets nothing.
 *
 * Draws nothing; mounted once in the app layout.
 */

import { useEffect } from "react";
import { adoptComputerAction, autoPairAction } from "./computer-actions";
import { desktopBridge, type DesktopComputer, type DesktopComputerState } from "@/lib/desktop-bridge";

/** Where the app's window keeps its key for this Polaris. */
const KEY_STORAGE = "polaris.computer.deviceKey";
/** Where the runner id whose key was already noted is kept. */
const ADOPTED_STORAGE = "polaris.computer.adopted";
/** Fewest milliseconds between two tries; the pairing route allows ten per
 *  address in ten minutes. */
export const RETRY_MS = 5 * 60_000;
/** Raised to try at once, after a computer was turned back on here. */
export const AUTO_PAIR_EVENT = "polaris:computer-auto-pair";
/** Raised with how the last try ended when it did not pair, for the screen that shows it. */
export const AUTO_PAIR_FAILED_EVENT = "polaris:computer-auto-pair-failed";

export type AutoPairFailure = Extract<Awaited<ReturnType<DesktopComputer["pair"]>>, { ok: false }>["reason"];
/** How a try ended when it did not pair: a failure, or turned off by its owner. */
export type AutoPairOutcome = AutoPairFailure | "off";

/** The key this window keeps for the computer, made the first time. */
export function computerDeviceKey(storage: Pick<Storage, "getItem" | "setItem"> = localStorage): string {
    const held = storage.getItem(KEY_STORAGE);
    if (held && /^[A-Za-z0-9_-]{16,64}$/.test(held)) return held;
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    const made = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    storage.setItem(KEY_STORAGE, made);
    return made;
}

/**
 * One look at the app's runner: pair it when it is not, note the key of one
 * paired before keys were kept. Returns the failure to show, if any. Exported
 * for the tests.
 */
export async function autoPairOnce(
    computer: Pick<DesktopComputer, "pair">,
    state: DesktopComputerState | null,
    deps: {
        readonly key: () => string;
        readonly storage: Pick<Storage, "getItem" | "setItem">;
        readonly open: typeof autoPairAction;
        readonly adopt: typeof adoptComputerAction;
    }
): Promise<AutoPairOutcome | null> {
    if (!state) return null;
    if (state.paired) {
        if (state.runnerId && deps.storage.getItem(ADOPTED_STORAGE) !== state.runnerId) {
            await deps.adopt(state.runnerId, deps.key());
            deps.storage.setItem(ADOPTED_STORAGE, state.runnerId);
        }
        return null;
    }
    const opened = await deps.open(deps.key());
    if (!opened) return null;
    if ("off" in opened) return "off";
    const answer = await computer.pair(opened.code);
    return answer.ok ? null : answer.reason;
}

/** How the last try in this window ended, for a screen opened after it. */
let lastOutcome: AutoPairOutcome | null = null;

export function lastAutoPairOutcome(): AutoPairOutcome | null {
    return lastOutcome;
}

export function ComputerAutoPair() {
    useEffect(() => {
        const computer = desktopBridge()?.computer;
        if (!computer) return;
        let busy = false;
        let lastTry = 0;
        let stopped = false;
        const look = (state: DesktopComputerState | null, now = false) => {
            if (busy || stopped || !state) return;
            if (!state.paired && !now && Date.now() - lastTry < RETRY_MS) return;
            busy = true;
            if (!state.paired) lastTry = Date.now();
            const deps = { key: () => computerDeviceKey(), storage: localStorage, open: autoPairAction, adopt: adoptComputerAction };
            void autoPairOnce(computer, state, deps)
                .then((failure) => {
                    lastOutcome = failure;
                    if (failure) window.dispatchEvent(new CustomEvent(AUTO_PAIR_FAILED_EVENT, { detail: failure }));
                    // Neither keeping the sign-in safely nor a window the app
                    // refuses is something a retry fixes.
                    if (failure === "storage" || failure === "refused") stopped = true;
                })
                .catch(() => undefined)
                .finally(() => {
                    busy = false;
                });
        };
        const read = (now = false) => void computer.state().then((state) => look(state, now), () => undefined);
        read(true);
        const stop = computer.onState((state) => look(state));
        const timer = setInterval(() => read(), RETRY_MS);
        const onAsk = () => read(true);
        window.addEventListener(AUTO_PAIR_EVENT, onAsk);
        return () => {
            stop();
            clearInterval(timer);
            window.removeEventListener(AUTO_PAIR_EVENT, onAsk);
        };
    }, []);
    return null;
}
