"use client";

/** Who dropped out of the game, and how long their seat is still theirs. */

import { useArcadeT } from "../i18n";
import { clockText } from "./player-header";
import { useEffect, useState } from "react";
import type { MatchView } from "../../lib/party/engine";
import { isCompetitive } from "../../lib/party/presence";

/** Counts down here from what the server last said. */
function Away({
    name,
    leftMs,
    standIn,
    duel
}: {
    name: string;
    leftMs: number;
    standIn: boolean;
    duel: boolean;
}) {
    const t = useArcadeT();
    const [left, setLeft] = useState(leftMs);
    useEffect(() => {
        const since = Date.now();
        const read = () => setLeft(Math.max(0, leftMs - (Date.now() - since)));
        read();
        const timer = setInterval(read, 500);
        return () => clearInterval(timer);
    }, [leftMs]);
    const time = clockText(left);
    return (
        <li className="min-w-0 break-words">
            {duel
                ? t("party.awayDuel", { name, time })
                : left > 0
                  ? t("party.away", { name, time })
                  : t("party.awayGone", { name })}
            {standIn && ` ${t("party.awayComputer")}`}
        </li>
    );
}

export function AwayNotice({ view }: { view: MatchView }) {
    const away = view.players.filter((player) => player.away && player.id !== view.you.playerId);
    if (!away.length) return null;
    const duel = isCompetitive(view.kind);
    return (
        <ul
            role="status"
            className="flex w-full min-w-0 shrink-0 flex-col gap-1 rounded-md border border-border bg-muted px-3 py-2 text-center text-sm tabular-nums"
        >
            {away.map((player) => (
                <Away key={player.id} name={player.name} duel={duel} {...player.away!} />
            ))}
        </ul>
    );
}
