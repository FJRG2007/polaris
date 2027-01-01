"use client";

/**
 * The browser side of Hospitality's live channel, and the screen density flag.
 *
 * One EventSource per screen on the venue's own server: when anything of the
 * venue changes, `reload` runs (after a short settle), so a table opened on a
 * handheld appears on the bar's tablet within a second, with no internet. A
 * hidden tab keeps the signal and spends it when it is shown again.
 */

import { useEffect, useRef } from "react";

/** Whether a frame names something this screen draws: `only` its topics, or anything but the customer screen, the device list and the time clock. */
export function framesFor(data: unknown, only?: readonly string[]): boolean {
    let topics: unknown;
    try {
        topics = (JSON.parse(String(data)) as { topics?: unknown }).topics;
    } catch {
        return true;
    }
    if (!Array.isArray(topics) || topics.length === 0) return true;
    return topics.some((topic) => (only ? only.includes(String(topic)) : topic !== "display" && topic !== "devices" && topic !== "clock"));
}

/** How long after the live channel is refused before asking again. */
const RECONNECT_MS = 3_000;

export function useHospitalityLive(venueId: string | null, reload: () => void, only?: readonly string[]): void {
    const latest = useRef(reload);
    latest.current = reload;
    const topics = only?.join(",");
    useEffect(() => {
        if (typeof EventSource === "undefined") return;
        let banked = false;
        const wanted = topics ? topics.split(",") : undefined;
        const changed = () => {
            if (document.visibilityState === "hidden") banked = true;
            else latest.current();
        };
        let source: EventSource;
        let again: ReturnType<typeof setTimeout> | undefined;
        /** The channel dropped: whatever changed meanwhile was never said. */
        let missed = false;
        const open = () => {
            source = new EventSource(`/api/hospitality/stream${venueId ? `?venue=${encodeURIComponent(venueId)}` : ""}`);
            source.onmessage = (event: MessageEvent) => {
                // A till moving the amount on the customer screen is not a reason for every other screen to read again.
                if (framesFor(event.data, wanted)) changed();
            };
            source.onopen = () => {
                if (missed) changed();
                missed = false;
            };
            source.onerror = () => {
                missed = true;
                // A server answering an error (restarting under an update) closes it for good: open another.
                if (source.readyState !== EventSource.CLOSED) return;
                clearTimeout(again);
                again = setTimeout(open, RECONNECT_MS);
            };
        };
        open();
        const onVisible = () => {
            if (document.visibilityState === "visible" && banked) {
                banked = false;
                latest.current();
            }
        };
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            clearTimeout(again);
            source.close();
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [venueId, topics]);
}

/**
 * Standard (the Polaris look) or basic (big targets, few words) - remembered on
 * this device, shared by every screen on the page (`view-prefs`).
 */
export { useHospitalityMode, type HospitalityMode } from "./view-prefs";
