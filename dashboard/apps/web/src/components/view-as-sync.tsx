"use client";

/**
 * Keeps every tab of this browser on the identity the session is acting as.
 *
 * Starting or ending a view of Polaris as somebody else changes the session,
 * which every tab shares, but only the tab where it happened draws again. The
 * others went on saying "Using Polaris as" an account the session had already
 * left - and anything sent from them was answered as the other identity.
 *
 * Each tab announces the identity it was drawn for (`viewKeyOf`) over a
 * `BroadcastChannel` when it mounts. A tab that hears a different one, or comes
 * back into view, asks the server which identity is real and reloads only when
 * it is not its own: the message is a hint, the session is the answer, so two
 * tabs can never send each other round in circles.
 */

import { z } from "zod";
import { useEffect } from "react";
import { currentViewKeyAction } from "@/app/(app)/view-as-actions";

const CHANNEL = "polaris.view-as";

const announcement = z.object({ key: z.string().min(1).max(200) });

export function ViewAsSync({ viewKey }: { viewKey: string }) {
    useEffect(() => {
        let stopped = false;
        let checking = false;
        async function check() {
            if (checking) return;
            checking = true;
            const real = await currentViewKeyAction().catch(() => null);
            checking = false;
            if (!stopped && real !== null && real !== viewKey) window.location.reload();
        }
        const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(CHANNEL) : null;
        if (channel) {
            channel.onmessage = (event: MessageEvent) => {
                const heard = announcement.safeParse(event.data);
                if (heard.success && heard.data.key !== viewKey) void check();
            };
            channel.postMessage({ key: viewKey });
        }
        function onVisible() {
            if (document.visibilityState === "visible") void check();
        }
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            stopped = true;
            channel?.close();
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [viewKey]);
    return null;
}
