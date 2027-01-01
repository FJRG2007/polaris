"use client";

/**
 * A party or live game played in a call: the match or room the whole call sits
 * in, asked of the call (`partySeat`), drawn in the call's game panel instead
 * of a page in a frame. Leaving the match, or its end, is leaving the game in the call.
 */

import { useArcadeT } from "../i18n";
import { KitStyles } from "../kit/styles";
import { ACCENTS } from "../kit/palette";
import { LivePlay } from "../live/play";
import { RemoteMatch } from "./remote-match";
import { remoteSession } from "../live/session";
import type { LiveKind } from "../../lib/live/types";
import { useEffect, useMemo, useRef, useState } from "react";
import type { PartyKind } from "../../lib/party/schema";
import type { AppHostTypes } from "@polaris/app-host";

type CallActivityHost = AppHostTypes["CallActivityHost"];
type Seat = { code: string; token: string };
type State = "asking" | "full" | "busy" | "old" | Seat;

/** The live room's game, on the session of this seat. */
function CallRoomPlay({
    kind,
    seat,
    host
}: {
    kind: LiveKind;
    seat: Seat;
    host?: CallActivityHost;
}) {
    const session = useMemo(() => remoteSession(seat.code, seat.token), [seat.code, seat.token]);
    return (
        <LivePlay
            kind={kind}
            session={session}
            fill
            onLeave={() => host?.controls?.leaveGame()}
        />
    );
}

export function CallMatch({
    kind,
    live,
    host
}: {
    /** The party game, or */
    kind?: PartyKind;
    /** the live one. */
    live?: LiveKind;
    host?: CallActivityHost;
}) {
    const t = useArcadeT();
    const [state, setState] = useState<State>(host?.partySeat ? "asking" : "old");
    const [attempt, setAttempt] = useState(0);
    // The call hands a new host whenever a player moves: asked once per try,
    // not once per host
    const ask = useRef(host?.partySeat);
    ask.current = host?.partySeat;
    const offered = Boolean(host?.partySeat);

    useEffect(() => {
        const asking = ask.current;
        if (!asking) return;
        let current = true;
        setState("asking");
        asking()
            .then((seat) => {
                if (!current) return;
                if (!seat) setState("busy");
                else if ("refused" in seat) setState(seat.refused);
                else setState(seat);
            })
            .catch(() => current && setState("busy"));
        return () => {
            current = false;
        };
    }, [offered, attempt]);

    // The panel is what a board is sized against, not the window: its height caps
    // the boards that measure in container units, and the width of the rest. A
    // pool table is wide and low, so it takes the panel's whole width.
    return (
        <div
            className="kit-root flex h-full min-h-0 flex-col overflow-y-auto bg-background p-3"
            style={{
                containerType: "size",
                backgroundImage: kind
                    ? `radial-gradient(circle at 50% 0%, ${ACCENTS[kind]}33, transparent 70%)`
                    : undefined
            }}
        >
            <KitStyles />
            {typeof state === "object" && live ? (
                <CallRoomPlay
                    key={`${state.code}:${state.token}`}
                    kind={live}
                    seat={state}
                    host={host}
                />
            ) : typeof state === "object" ? (
                <div
                    className="mx-auto flex w-full min-w-0 flex-1 flex-col"
                    style={kind === "pool" ? undefined : { maxWidth: "max(20rem, 90cqh)" }}
                >
                    <RemoteMatch
                        key={`${state.code}:${state.token}`}
                        code={state.code}
                        token={state.token}
                        onClosed={() => host?.controls?.leaveGame()}
                        stacked
                    />
                </div>
            ) : (
                <div className="m-auto flex max-w-sm flex-col items-center gap-3 text-center">
                    <p role="status" className="text-sm text-muted-foreground">
                        {t(`party.call.${state}`)}
                    </p>
                    {state === "busy" && (
                        <button
                            type="button"
                            className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
                            onClick={() => setAttempt((count) => count + 1)}
                        >
                            {t("party.call.retry")}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}
