"use client";

/** When the soundtrack plays: the mute choice, the player's pauses and the browser's say. */

import type { Section } from "./sequence";
import { createSoundtrack, type Soundtrack } from "./soundtrack";
import { useCallback, useEffect, useRef, useState } from "react";

export const MUTED_KEY = "polaris.year-recap.muted";

function storedMute(): boolean {
    try {
        return window.localStorage.getItem(MUTED_KEY) === "1";
    } catch {
        return false;
    }
}

export function useSoundtrack(section: Section, slideId: string, paused: boolean) {
    const engine = useRef<Soundtrack | null>(null);
    const [muted, setMuted] = useState(false);
    const [blocked, setBlocked] = useState(false);
    const [ready, setReady] = useState(false);
    const [hidden, setHidden] = useState(false);
    const wanted = ready && !muted && !paused && !hidden;

    useEffect(() => {
        setMuted(storedMute());
        const made: Soundtrack | null = createSoundtrack(() => {
            if (made?.running()) setBlocked(false);
        });
        engine.current = made;
        setReady(true);
        const visibility = (): void => setHidden(document.visibilityState === "hidden");
        document.addEventListener("visibilitychange", visibility);
        return () => {
            document.removeEventListener("visibilitychange", visibility);
            made?.close();
            engine.current = null;
        };
    }, []);

    useEffect(() => {
        const sound = engine.current;
        if (!sound) return;
        if (!wanted) return sound.suspend();
        sound.resume();
        // A resume the browser allowed is running by now; a refused one waits for a press.
        const check = window.setTimeout(() => setBlocked(!sound.running()), 300);
        return () => window.clearTimeout(check);
    }, [wanted]);

    // The first press anywhere on the story lets a blocked soundtrack start.
    useEffect(() => {
        if (!blocked || muted) return;
        const unlock = (event: Event): void => {
            if (event.target instanceof Element && event.target.closest("[data-sound-toggle]"))
                return;
            engine.current?.resume();
        };
        window.addEventListener("pointerup", unlock, true);
        window.addEventListener("keydown", unlock, true);
        return () => {
            window.removeEventListener("pointerup", unlock, true);
            window.removeEventListener("keydown", unlock, true);
        };
    }, [blocked, muted]);

    useEffect(() => engine.current?.setSection(section), [section, ready]);
    useEffect(() => engine.current?.dip(), [slideId]);

    const toggle = useCallback(() => {
        // Blocked looks muted, so pressing it asks for sound rather than muting.
        const value = blocked ? false : !muted;
        setMuted(value);
        if (!value) engine.current?.resume();
        try {
            window.localStorage.setItem(MUTED_KEY, value ? "1" : "0");
        } catch {
            // Private mode: the choice lasts as long as the story.
        }
    }, [blocked, muted]);

    const duck = useCallback((on: boolean) => engine.current?.duck(on), []);

    return { muted, blocked, toggle, duck };
}
