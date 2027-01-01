"use client";

/** "Your turn", said where it cannot be missed: a banner, a sound and the tab's
 *  title, which is put back once the turn is over. */

import { useArcadeT } from "../i18n";
import { playSound } from "./audio";
import { useEffect, useState } from "react";
import type { MatchView } from "../../lib/party/engine";

const SHOWN_MS = 1800;

/** The seat the game waits on, or null where nobody plays by turns. */
export function seatToMove(view: MatchView): number | null {
    if (view.phase !== "playing") return null;
    if (view.race) return view.race.turn;
    const table = view.shed ?? view.brisca ?? view.chinchon;
    if (table) return table.step === "scored" ? null : table.turn;
    if (view.dominoes) return view.dominoes.step === "scored" ? null : view.dominoes.turn;
    if (view.memory) return view.rules.mode === "turns" ? view.memory.turn : null;
    if (view.mines) return view.rules.mode === "battle" ? view.mines.turn : null;
    if (view.reaction) return view.rules.mode === "turns" ? view.reaction.turn : null;
    const board =
        view.position !== null ||
        view.pool !== null ||
        view.chess !== null ||
        view.kind === "three" ||
        view.kind === "four" ||
        view.kind === "sea";
    return board ? view.turn : null;
}

export function TurnNotice({ view }: { view: MatchView }) {
    const t = useArcadeT();
    const seat = view.players.findIndex((player) => player.id === view.you.playerId);
    const mine = view.players.length > 1 && seat >= 0 && seatToMove(view) === seat;
    const [shown, setShown] = useState(false);
    const told = t("party.yourTurnNow");
    useEffect(() => {
        if (!mine) return;
        const before = document.title;
        document.title = `\u25cf ${told}`;
        playSound("turn");
        setShown(true);
        const timer = setTimeout(() => setShown(false), SHOWN_MS);
        return () => {
            clearTimeout(timer);
            document.title = before;
            setShown(false);
        };
    }, [mine, told]);
    if (!shown) return null;
    return (
        // Over the board and never in the way of it
        <div className="pointer-events-none fixed inset-x-0 top-1/4 z-50 flex justify-center px-4">
            <p
                role="status"
                data-turn-notice
                className="kit-pop max-w-full break-words rounded-2xl bg-primary px-8 py-4 text-center text-3xl font-black text-primary-foreground shadow-2xl motion-reduce:animate-none sm:text-5xl"
            >
                {told}
            </p>
        </div>
    );
}
