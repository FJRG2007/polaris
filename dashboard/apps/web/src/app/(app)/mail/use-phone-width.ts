"use client";

/**
 * Whether the screen is the width of a phone (640px or less), which is where the
 * Mail reader changes shape. Read after mount rather than during render, so the
 * server's HTML and the browser's first paint agree; a message body is only ever
 * fetched by the browser, so nothing visible waits on it.
 */

import { useEffect, useState } from "react";

export const PHONE_QUERY = "(max-width: 640px)";

export function usePhoneWidth(): boolean {
    const [phone, setPhone] = useState(
        () => typeof window !== "undefined" && window.matchMedia?.(PHONE_QUERY).matches === true
    );
    useEffect(() => {
        if (typeof window.matchMedia !== "function") return;
        const query = window.matchMedia(PHONE_QUERY);
        const sync = () => setPhone(query.matches);
        sync();
        query.addEventListener("change", sync);
        return () => query.removeEventListener("change", sync);
    }, []);
    return phone;
}
