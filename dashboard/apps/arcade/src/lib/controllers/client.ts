"use client";

/**
 * The reader's controller settings in the browser: the last known ones at once
 * (so a remap applies offline and before the server answers), then the account's.
 * A save shows at once and goes back if the server refuses it.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_SETTINGS, sanitizeSettings, type ControllerSettings } from "./input";

const CACHE_KEY = "polaris.arcade.controllers";
const URL_PATH = "/api/arcade/controllers";

function readCache(): ControllerSettings | null {
    try {
        const stored = window.localStorage.getItem(CACHE_KEY);
        return stored ? sanitizeSettings(JSON.parse(stored)) : null;
    } catch {
        return null;
    }
}

function writeCache(settings: ControllerSettings): void {
    try {
        window.localStorage.setItem(CACHE_KEY, JSON.stringify(settings));
    } catch {
        // No storage (private mode): the server's copy still applies
    }
}

export function useControllerSettings(): {
    settings: ControllerSettings;
    /** Resolves false when it could not be saved (and was put back). */
    save: (next: ControllerSettings) => Promise<boolean>;
} {
    const [settings, setSettings] = useState<ControllerSettings>(DEFAULT_SETTINGS);
    const current = useRef(settings);
    const saved = useRef(settings);
    const edited = useRef(false);
    const queue = useRef<Promise<unknown>>(Promise.resolve());

    const show = useCallback((next: ControllerSettings) => {
        current.current = next;
        setSettings(next);
        writeCache(next);
    }, []);

    useEffect(() => {
        let live = true;
        const cached = readCache();
        if (cached) {
            saved.current = cached;
            show(cached);
        }
        const load = async () => {
            const response = await fetch(URL_PATH, { cache: "no-store" });
            if (!response.ok) return;
            const body = (await response.json()) as { settings?: unknown };
            if (!live || edited.current) return;
            saved.current = sanitizeSettings(body.settings);
            show(saved.current);
        };
        // Offline: the cached settings stay
        void load().catch(() => undefined);
        return () => {
            live = false;
        };
    }, [show]);

    const save = useCallback(
        (next: ControllerSettings) => {
            edited.current = true;
            show(next);
            // One write at a time, so the last change is the one that stays
            const done = queue.current.then(async () => {
                const ok = await fetch(URL_PATH, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(next)
                })
                    .then((response) => response.ok)
                    .catch(() => false);
                if (ok) saved.current = next;
                else if (current.current === next) show(saved.current);
                return ok;
            });
            queue.current = done;
            return done;
        },
        [show]
    );

    return { settings, save };
}
