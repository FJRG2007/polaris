"use client";

/**
 * A party game played in a call: the match the whole call sits in, asked of
 * the call (`partySeat`), drawn in the call's game panel instead of a page in
 * a frame. Leaving the match, or its end, is leaving the game in the call.
 */

import { useArcadeT } from "../i18n";
import { KitStyles } from "../kit/styles";
import { ACCENTS } from "../kit/palette";
import { RemoteMatch } from "./remote-match";
import { useEffect, useRef, useState } from "react";
import type { PartyKind } from "../../lib/party/schema";
import type { AppHostTypes } from "@polaris/app-host";

type CallActivityHost = AppHostTypes["CallActivityHost"];
type Seat = { code: string; token: string };
type State = "asking" | "full" | "busy" | "old" | Seat;

export function CallMatch({ kind, host }: { kind: PartyKind; host?: CallActivityHost }) {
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
        let live = true;
        setState("asking");
        asking()
            .then((seat) => {
                if (!live) return;
                if (!seat) setState("busy");
                else if ("refused" in seat) setState(seat.refused);
                else setState(seat);
            })
            .catch(() => live && setState("busy"));
        return () => {
            live = false;
        };
    }, [offered, attempt]);

    return (
        <div
            className="kit-root flex h-full min-h-0 flex-col overflow-y-auto bg-background p-3"
            style={{ backgroundImage: `radial-gradient(circle at 50% 0%, ${ACCENTS[kind]}33, transparent 70%)` }}
        >
            <KitStyles />
            {typeof state === "object" ? (
                <RemoteMatch
                    key={`${state.code}:${state.token}`}
                    code={state.code}
                    token={state.token}
                    onClosed={() => host?.controls?.leaveGame()}
                />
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
