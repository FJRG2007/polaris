"use client";

/**
 * The resolved display preferences, handed down from the layout so every client
 * screen writes dates, clocks, temperatures and money the same way without each
 * one fetching them. Outside a provider the built-in defaults apply, so a
 * component rendered on its own still formats rather than crashing.
 */

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
    createDisplayFormat,
    detectRegion,
    effectiveRegion,
    DISPLAY_DEFAULTS,
    type DisplayFormat,
    type DisplayPreferences
} from "@polaris/core";

const DisplayPreferencesContext = createContext<DisplayPreferences>(DISPLAY_DEFAULTS);

export function DisplayFormatProvider({
    preferences,
    children
}: {
    preferences: DisplayPreferences;
    children: ReactNode;
}) {
    return (
        <DisplayPreferencesContext.Provider value={preferences}>{children}</DisplayPreferencesContext.Provider>
    );
}

/** The raw choices, for the rare screen that branches on one (a chart axis, an
 *  input's expected order) rather than formatting a value. */
export function useDisplayPreferences(): DisplayPreferences {
    return useContext(DisplayPreferencesContext);
}

/** The formatters bound to the current preferences. */
export function useDisplayFormat(): DisplayFormat {
    const preferences = useDisplayPreferences();
    return useMemo(() => createDisplayFormat(preferences), [preferences]);
}

/** Where this browser says it is, from its own language list and clock - the
 *  same signals the server reads from the request, see `detectRegion`. */
export function browserRegion(language: string): string {
    let timeZone: string | null = null;
    try {
        timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? null;
    } catch {
        timeZone = null;
    }
    return detectRegion({ languages: navigator.languages, timeZone, language });
}

/**
 * The region "automatic" means for the person at this screen, for a control
 * that has to name it ("Automatic (Spain)").
 *
 * Starts from the region the server rendered with, so the first paint matches
 * what hydrates, then asks the browser itself once mounted. The two only differ
 * on an account whose browser has never reported its zone.
 */
export function useDetectedRegion(): string {
    const { region, language } = useDisplayPreferences();
    // Outside a provider this is still `auto`; the language decides until mounted.
    const [detected, setDetected] = useState(() => effectiveRegion(region, { language }));
    useEffect(() => {
        setDetected(browserRegion(language));
    }, [language]);
    return detected;
}
