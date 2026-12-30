"use client";

/** What both puzzle games show around their board: who plays and whose turn it
 *  is, the time, the best so far and how it ended. */

import { useArcadeT } from "../../i18n";
import { BoardStatus } from "../status";
import { useEffect, useState } from "react";
import type { MatchProps } from "../match-view";
import { SEAT_PALETTE } from "../../kit/palette";
import { clockText } from "../../kit/player-header";

/** Counts up here from what the server last said. */
export function useElapsed(elapsedMs: number, running: boolean): number {
    const [shown, setShown] = useState(elapsedMs);
    useEffect(() => {
        const since = Date.now();
        const read = () => setShown(elapsedMs + (running ? Date.now() - since : 0));
        read();
        if (!running) return;
        const timer = setInterval(read, 250);
        return () => clearInterval(timer);
    }, [elapsedMs, running]);
    return shown;
}

/** The best this browser has done alone at `key`, lower being better; a new
 *  `score` is kept when it beats it. */
export function useBest(key: string, score: number | null): number | null {
    const [best, setBest] = useState<number | null>(null);
    useEffect(() => {
        const name = `polaris.arcade.best.${key}`;
        try {
            const held = Number(window.localStorage.getItem(name)) || null;
            const next = score !== null && (held === null || score < held) ? score : held;
            if (next !== null && next !== held) window.localStorage.setItem(name, String(next));
            setBest(next);
        } catch {
            // No storage (private mode): no best is kept
            setBest(null);
        }
    }, [key, score]);
    return best;
}

export const timeText = (ms: number): string => clockText(Math.floor(ms / 1000) * 1000);

export function PuzzleStatus({
    turn,
    winners,
    line,
    ...props
}: MatchProps & {
    /** The seat to move, or -1 where everybody plays at once. */
    turn: number;
    winners: readonly number[] | null;
    /** Said in place of whose turn it is or who won. */
    line?: string;
}) {
    const t = useArcadeT();
    const { view, shared } = props;
    const seat = view.players.findIndex((player) => player.id === view.you.playerId);
    const mine = shared || seat < 0 ? null : seat;
    const winner =
        winners === null ? null : winners.length === 1 ? winners[0]! : ("draw" as const);
    const together =
        line ?? (turn < 0 && view.phase !== "over" ? t("party.puzzle.allPlay") : undefined);
    return (
        <BoardStatus
            {...props}
            seats={{
                turn,
                winner,
                mine,
                seated: seat >= 0,
                colors: SEAT_PALETTE,
                line: together
            }}
        />
    );
}
