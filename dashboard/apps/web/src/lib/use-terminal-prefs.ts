"use client";

import * as prefs from "@/lib/terminal-prefs";
import { useCallback, useEffect, useState } from "react";

function readStored(): prefs.TerminalPrefs {
    try {
        return prefs.parseTerminalPrefs(window.localStorage.getItem(prefs.TERMINAL_PREFS_KEY));
    } catch {
        return prefs.DEFAULT_TERMINAL_PREFS;
    }
}

/** This browser's terminal settings, the same in every terminal on the page. */
export function useTerminalPrefs(): {
    prefs: prefs.TerminalPrefs;
    change: (patch: Partial<prefs.TerminalPrefs>) => void;
} {
    const [current, setCurrent] = useState<prefs.TerminalPrefs>(prefs.DEFAULT_TERMINAL_PREFS);
    useEffect(() => {
        const update = () => setCurrent(readStored());
        update();
        window.addEventListener(prefs.TERMINAL_PREFS_EVENT, update);
        return () => window.removeEventListener(prefs.TERMINAL_PREFS_EVENT, update);
    }, []);
    const change = useCallback((patch: Partial<prefs.TerminalPrefs>) => {
        const next = { ...readStored(), ...patch };
        setCurrent(next);
        try {
            window.localStorage.setItem(prefs.TERMINAL_PREFS_KEY, JSON.stringify(next));
            window.dispatchEvent(new Event(prefs.TERMINAL_PREFS_EVENT));
        } catch {
            // Private window or blocked storage: it holds for this terminal only.
        }
    }, []);
    return { prefs: current, change };
}
