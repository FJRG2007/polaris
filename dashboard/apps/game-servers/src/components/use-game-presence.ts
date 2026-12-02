"use client";

/**
 * Who is playing, live, on whatever screen is asking.
 *
 * The server keeps one reading per audience and pushes it when it changes (see
 * `games-presence`); this is the browser half. Every tab on the device shares one
 * connection, so a dashboard open in three places costs the servers exactly what
 * one costs.
 *
 * A screen that also polls for other things keeps doing so - metrics, the roster,
 * the port advice all change slowly and none of them belong here. Presence is the
 * one thing on those screens that moves by itself, and it is the one thing that
 * should not wait for a poll to come round.
 *
 * Each reading carries when it was taken, so a screen holding a second source can
 * tell which of the two is older instead of letting the last writer win.
 */

import { z } from "zod";
import { useEffect, useState } from "react";
import type { ServerPresence } from "../lib/games-service";
import { hostUi } from "@polaris/app-host/client";

const { subscribeSharedStream } = hostUi.sharedStream;
const { useSessionScope } = hostUi.sessionScope;

const STREAM_PATH = "/api/apps/games/stream";

/**
 * How long a hidden tab keeps following before it lets go. Every reading is a
 * command in each server's container, taken for as long as anybody is connected,
 * so a dashboard left in a background tab all day kept the servers answering all
 * day. Long enough that switching tabs for a moment does not reconnect; the
 * last reading stays on screen meanwhile, and coming back resumes at once.
 */
const HIDDEN_GRACE_MS = 30_000;

/** Whether this tab is being looked at, allowing `HIDDEN_GRACE_MS` before no. */
function useWatching(): boolean {
    const [watching, setWatching] = useState(true);
    useEffect(() => {
        let timer: number | undefined;
        const update = (): void => {
            if (document.visibilityState !== "hidden") {
                window.clearTimeout(timer);
                timer = undefined;
                setWatching(true);
            } else if (timer === undefined) {
                timer = window.setTimeout(() => {
                    timer = undefined;
                    setWatching(false);
                }, HIDDEN_GRACE_MS);
            }
        };
        update();
        document.addEventListener("visibilitychange", update);
        return () => {
            window.clearTimeout(timer);
            document.removeEventListener("visibilitychange", update);
        };
    }, []);
    return watching;
}

/**
 * Frames arrive from our own server, but also over a channel shared with tabs
 * that may still be running a previous build of this app - so they are checked
 * rather than trusted.
 */
const readingSchema = z.object({
    at: z.number(),
    servers: z.array(
        z.object({
            id: z.string(),
            answering: z.boolean(),
            containerRunning: z.boolean().nullable(),
            online: z.number(),
            max: z.number(),
            players: z.array(
                z.object({
                    name: z.string(),
                    id: z.string().nullable(),
                    // When the visit they are on began. Optional for the same reason
                    // as the crash loop below: a frame from a build before it.
                    since: z.string().datetime({ offset: true }).nullable().optional()
                })
            ),
            message: z.string().nullable(),
            // Optional rather than required, because a frame is dropped whole when
            // it fails this - and a tab left open across the deploy that added
            // this would otherwise stop showing presence altogether.
            crashLoop: z
                .object({
                    restarts: z.number(),
                    cause: z.string().nullable(),
                    advice: z.string().nullable()
                })
                .nullable()
                .default(null)
        })
    )
});

export interface GamePresence {
    /** By installed-app id. Empty until the first frame arrives. */
    readonly servers: ReadonlyMap<string, ServerPresence>;
    /** When the server took the reading, and 0 while there has not been one. */
    readonly at: number;
}

const NOTHING: GamePresence = { servers: new Map(), at: 0 };

/**
 * Follow who is playing.
 *
 * Followed only while the tab is on screen (see `HIDDEN_GRACE_MS`); a hidden
 * one keeps showing the last reading.
 *
 * Pass the servers this screen is about - one for a server's own page - so the
 * watcher behind it only reads those. Omit it on a screen showing all of them.
 */
export function useGamePresence(servers?: readonly string[]): GamePresence {
    const scope = useSessionScope();
    // A stable key for an array prop, so a screen that rebuilds the list on every
    // render does not reopen the connection each time.
    const only = servers ? [...servers].sort().join(",") : "";
    const [presence, setPresence] = useState<GamePresence>(NOTHING);
    const watching = useWatching();

    useEffect(() => {
        if (!watching) return;
        const path = only
            ? `${STREAM_PATH}?${new URLSearchParams({ server: only }).toString()}`
            : STREAM_PATH;
        return subscribeSharedStream(path, scope, ({ data }) => {
            let parsed: unknown;
            try {
                parsed = JSON.parse(data);
            } catch {
                return;
            }
            const reading = readingSchema.safeParse(parsed);
            if (!reading.success) return;
            setPresence({
                at: reading.data.at,
                servers: new Map(reading.data.servers.map((server) => [server.id, server]))
            });
        });
    }, [only, scope, watching]);

    return presence;
}
