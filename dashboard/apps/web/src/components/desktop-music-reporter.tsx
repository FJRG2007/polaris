"use client";

/**
 * Passes the song the Spotify app on this computer is playing on to Polaris,
 * for somebody who never linked their Spotify account.
 *
 * Only inside the desktop app, and inside it only in the main window - the app
 * tells that window alone, so two windows never report twice. The app says when
 * a song starts, when it stops or pauses, and once a minute while it plays;
 * every one of those is sent on as it is, and the server decides what shows -
 * a linked account, when there is one, outranks it.
 *
 * Nothing is drawn.
 */

import { useEffect } from "react";
import type { DesktopTrack } from "@/lib/desktop-bridge";
import { useDesktopBridge } from "@/components/desktop-app";

const ENDPOINT = "/api/activity/music";

/** Send one report. A failure is dropped, a server older than this feature
 *  answering 404 included: the next heartbeat is a minute away. */
function report(track: DesktopTrack | null): void {
    void fetch(ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ track })
    }).catch(() => undefined);
}

export function DesktopMusicReporter() {
    const bridge = useDesktopBridge();

    useEffect(() => {
        if (!bridge?.onMusicActivity || !bridge.musicActivity) return;
        let live = true;
        const stop = bridge.onMusicActivity(report);
        // What is playing already: a page that loaded mid-song has otherwise
        // nothing to say until the next heartbeat.
        void bridge
            .musicActivity()
            .then(({ track, reporter }) => {
                if (live && reporter) report(track);
            })
            .catch(() => undefined);
        return () => {
            live = false;
            stop();
        };
    }, [bridge]);

    return null;
}
