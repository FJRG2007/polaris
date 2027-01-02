"use client";

/**
 * Reading and changing always-on agents from the screen. One change event
 * keeps the list and the open pages in step; a working agent is read again
 * every few seconds, else twice a minute while the window is on screen.
 */

import { useCallback, useEffect, useRef, useState } from "react";

const CHANGED = "polar:always-on-changed";
const BUSY_EVERY_MS = 5_000;
const IDLE_EVERY_MS = 30_000;
export const ALWAYS_ON_URL = "/api/polar/always-on";

export const announceChange = () => window.dispatchEvent(new Event(CHANGED));

export async function request<T = unknown>(
    url: string,
    method: "GET" | "POST" | "PATCH" | "DELETE" = "GET",
    body?: unknown
): Promise<{ data: T | null; error: string | null }> {
    try {
        const response = await fetch(url, {
            method,
            ...(body === undefined
                ? {}
                : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
        });
        const json = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
        if (!response.ok) return { data: null, error: json?.error ?? "failed" };
        return { data: json, error: null };
    } catch {
        return { data: null, error: "offline" };
    }
}

export function useLive<T>(url: string, busy: (data: T) => boolean) {
    const [data, setData] = useState<T | null>(null);
    const [error, setError] = useState<string | null>(null);
    const latest = useRef(url);
    latest.current = url;
    const reload = useCallback(async () => {
        const result = await request<T>(url);
        if (latest.current !== url) return;
        // What is on screen stays when a later read fails.
        if (result.data) setData(result.data);
        setError(result.error);
    }, [url]);
    const fast = data ? busy(data) : false;
    useEffect(() => {
        void reload();
        const again = () => {
            if (document.visibilityState === "visible") void reload();
        };
        const timer = window.setInterval(again, fast ? BUSY_EVERY_MS : IDLE_EVERY_MS);
        window.addEventListener(CHANGED, again);
        document.addEventListener("visibilitychange", again);
        return () => {
            window.clearInterval(timer);
            window.removeEventListener(CHANGED, again);
            document.removeEventListener("visibilitychange", again);
        };
    }, [reload, fast]);
    return { data, error, reload };
}
