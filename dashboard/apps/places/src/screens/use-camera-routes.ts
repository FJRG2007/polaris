"use client";

/**
 * A camera's routes, kept fresh while somebody is looking at them.
 *
 * The viewer polls while it is open and reports what the player sees with each
 * poll, which is what keeps the routes measured while it matters; the settings
 * poll the same route to show each one's live state. A switch of the active
 * route is handed to `onSwitch`, so the viewer reconnects onto it straight away
 * rather than waiting for the old stream to die.
 */

import { useEffect, useRef, useState } from "react";
import type { PlacesTranslator } from "../lib/i18n";
import type { RouteStatus, RouteView } from "../lib/camera-routes";

/** How often the routes are asked while somebody looks at them. */
export const ROUTES_POLL_MS = 10_000;

/** How long the "switched" notice stays up. */
export const SWITCH_NOTICE_MS = 5_000;

/** The name a route is shown under. */
export function routeLabel(
    t: PlacesTranslator,
    route: Pick<RouteView, "id" | "kind" | "name">
): string {
    if (route.kind === "direct") return t("cameraRoutes.direct");
    if (route.kind === "server")
        return route.name
            ? t("cameraRoutes.server", { name: route.name })
            : t("cameraRoutes.serverUnnamed");
    return route.id === "cloud:tapo" ? t("cameraRoutes.cloud.tapo") : t("cameraRoutes.cloud.other");
}

/** Frames the player dropped since the last report, as a share, or null. */
function droppedSince(video: HTMLVideoElement | null, last: { dropped: number; total: number }) {
    const quality = video?.getVideoPlaybackQuality?.();
    if (!quality) return null;
    const dropped = quality.droppedVideoFrames - last.dropped;
    const total = quality.totalVideoFrames - last.total;
    last.dropped = quality.droppedVideoFrames;
    last.total = quality.totalVideoFrames;
    return total > 0 && dropped >= 0 ? Math.min(1, dropped / total) : null;
}

export function useCameraRoutes(
    cameraId: string,
    options: {
        readonly enabled: boolean;
        /** The player, whose quality is reported with each poll. */
        readonly video?: HTMLVideoElement | null;
        /** Called with the new route and when the previous answer (which still
         *  named the old one) arrived: whatever started after that is already on
         *  the new route. */
        readonly onSwitch?: (route: RouteView, since: number) => void;
    }
): { status: RouteStatus | null; failed: boolean; switchedTo: RouteView | null } {
    const [status, setStatus] = useState<RouteStatus | null>(null);
    const [failed, setFailed] = useState(false);
    const [switchedTo, setSwitchedTo] = useState<RouteView | null>(null);
    const video = useRef(options.video ?? null);
    video.current = options.video ?? null;
    const onSwitch = useRef(options.onSwitch);
    onSwitch.current = options.onSwitch;
    const { enabled } = options;

    useEffect(() => {
        if (!enabled) return;
        let stopped = false;
        let active: string | null | undefined;
        let answeredAt = 0;
        let notice: ReturnType<typeof setTimeout> | null = null;
        const frames = { dropped: 0, total: 0 };
        const url = `/api/home/cameras/${encodeURIComponent(cameraId)}/routes`;

        const report = async () => {
            const element = video.current;
            if (!element || element.readyState < 2) return;
            await fetch(url, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    droppedRatio: droppedSince(element, frames),
                    width: element.videoWidth || null,
                    height: element.videoHeight || null,
                    stalled: false
                })
            }).catch(() => undefined);
        };

        const poll = async () => {
            if (document.visibilityState === "hidden") return;
            await report();
            const response = await fetch(url, { cache: "no-store" }).catch(() => null);
            if (stopped) return;
            if (!response?.ok) {
                setFailed(true);
                return;
            }
            const next = (await response.json().catch(() => null)) as RouteStatus | null;
            if (stopped || !next) return;
            setFailed(false);
            setStatus(next);
            if (active !== undefined && next.active && next.active !== active) {
                const route = next.routes.find((one) => one.id === next.active);
                if (route) {
                    setSwitchedTo(route);
                    onSwitch.current?.(route, answeredAt);
                    if (notice) clearTimeout(notice);
                    notice = setTimeout(() => setSwitchedTo(null), SWITCH_NOTICE_MS);
                }
            }
            active = next.active;
            answeredAt = Date.now();
        };

        void poll();
        const timer = setInterval(() => void poll(), ROUTES_POLL_MS);
        return () => {
            stopped = true;
            clearInterval(timer);
            if (notice) clearTimeout(notice);
        };
    }, [cameraId, enabled]);

    return { status, failed, switchedTo };
}

/** Tell the route manager the picture stopped on the route it is on, so the
 *  reconnect that follows is sent down the next one. */
export function reportStall(cameraId: string): void {
    void fetch(`/api/home/cameras/${encodeURIComponent(cameraId)}/routes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ droppedRatio: null, width: null, height: null, stalled: true })
    }).catch(() => undefined);
}
