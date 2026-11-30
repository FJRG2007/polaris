"use client";

/**
 * What a screen left on a wall does besides drawing: a chime when something
 * new arrives (a ticket in the kitchen, a call on the pickup board, a message
 * at a station), and keeping the display awake while it is shown.
 */

import { useEffect, useState } from "react";

/** A short two-note chime made in the browser: no sound file to ship or to fail to load. `notes` higher for a message. */
export function chime(notes: readonly number[] = [880, 1320]): void {
    try {
        const audio = new AudioContext();
        notes.forEach((frequency, i) => {
            const tone = audio.createOscillator();
            const gain = audio.createGain();
            const at = audio.currentTime + i * 0.25;
            tone.frequency.value = frequency;
            gain.gain.setValueAtTime(0.2, at);
            gain.gain.exponentialRampToValueAtTime(0.001, at + 0.4);
            tone.connect(gain).connect(audio.destination);
            tone.start(at);
            tone.stop(at + 0.45);
        });
        setTimeout(() => void audio.close(), 1_000 + notes.length * 250);
    } catch {
        // No audio here (blocked until a first tap, or none at all): the screen still shows it.
    }
}

/** The notes of a message, so a cook tells it from a new ticket without looking. */
export const MESSAGE_NOTES = [1320, 990, 1320] as const;

/**
 * Whether this screen chimes, remembered on the device: a kitchen tablet
 * keeps its sound on whoever picks it up. On by default, as Square's and
 * Toast's kitchen displays are.
 */
export function useSoundOn(key: string): [boolean, (on: boolean) => void] {
    const [on, setOn] = useState(true);
    useEffect(() => {
        try {
            if (localStorage.getItem(`hospitality:sound:${key}`) === "off") setOn(false);
        } catch {
            // Storage blocked: on, as by default.
        }
    }, [key]);
    return [
        on,
        (next) => {
            setOn(next);
            try {
                localStorage.setItem(`hospitality:sound:${key}`, next ? "on" : "off");
            } catch {
                // Storage blocked: the choice lasts this visit.
            }
            // Turning it on is a tap, which is what lets a browser play sound at all: say so with the chime.
            if (next) chime();
        }
    ];
}

/**
 * Keep the display on while this screen is shown (Screen Wake Lock API). The
 * browser lets go of the lock whenever the page is hidden, so it is taken
 * again when the page is shown. Where the API is missing nothing happens.
 */
export function useWakeLock(): void {
    useEffect(() => {
        const nav = navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<{ release(): Promise<void> }> } };
        if (!nav.wakeLock) return;
        let lock: { release(): Promise<void> } | null = null;
        let gone = false;
        const take = () => {
            if (document.visibilityState !== "visible") return;
            nav.wakeLock!.request("screen")
                .then((held) => (gone ? void held.release() : (lock = held)))
                .catch(() => undefined);
        };
        take();
        document.addEventListener("visibilitychange", take);
        return () => {
            gone = true;
            document.removeEventListener("visibilitychange", take);
            void lock?.release().catch(() => undefined);
        };
    }, []);
}
