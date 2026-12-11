"use client";

/**
 * Whether the explorer lists the "Encrypted" location: only while this
 * account's encryption is on (or turning on), so nobody else sees a location
 * that would only tell them it is off.
 *
 * The last answer is kept for this tab's session, so the sidebar draws the
 * location at once on the next visit and the route is asked in the background.
 * It is one bit about the account, never a name.
 */

import { useEffect, useState } from "react";
import { driveState } from "@/lib/drive/e2ee/key-client";

const KEY = "polaris.drive.encrypted-location";

function remembered(): boolean {
    try {
        return sessionStorage.getItem(KEY) === "1";
    } catch {
        return false;
    }
}

export function useEncryptedLocation(): boolean {
    const [on, setOn] = useState(false);
    useEffect(() => {
        let gone = false;
        setOn(remembered());
        void driveState()
            .catch(() => null)
            .then((state) => {
                if (gone) return;
                const next =
                    state !== null &&
                    state.served !== "off" &&
                    (state.state === "on" || state.state === "migrating");
                setOn(next);
                try {
                    if (next) sessionStorage.setItem(KEY, "1");
                    else sessionStorage.removeItem(KEY);
                } catch {
                    // Storage refused: the location still shows once the answer is in.
                }
            });
        return () => {
            gone = true;
        };
    }, []);
    return on;
}
