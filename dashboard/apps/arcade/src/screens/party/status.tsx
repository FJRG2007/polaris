"use client";

/** Whose turn it is, or how a board game ended, with the running score. */

import { useArcadeT } from "../i18n";
import { Button, cn } from "@polaris/ui";
import { Confetti } from "../kit/celebrate";
import { SEAT_COLORS } from "../kit/palette";
import { ColorPick } from "../kit/party/color-pick";
import type { MatchProps } from "./match-view";
import { PlayerHeader } from "../kit/player-header";
import { useState } from "react";
import { GameOverBanner, type GameOutcome } from "../kit/game-over-banner";

/** For games with more than two seats, which the view's own fields cannot say. */
export interface Seats {
    readonly turn: number;
    readonly winner: number | "draw" | null;
    readonly mine: number | null;
    /** Whether this viewer plays at all, so may ask for another game. */
    readonly seated: boolean;
    readonly colors: readonly string[];
    /** A line under a seat's name, such as how many cards it holds. */
    readonly note?: (seat: number) => string;
    /** Said in place of whose turn it is or who won. */
    readonly line?: string;
    /** The board seats the players itself, so no row of names here. */
    readonly around?: boolean;
}

export function BoardStatus({
    view,
    send,
    shared,
    coach,
    seats
}: MatchProps & { seats?: Seats }) {
    const t = useArcadeT();
    // One line per ending, kept for as long as the ending is shown
    const [pick] = useState(() => Math.floor(Math.random() * 3));
    const { you } = view;
    const winner = seats ? seats.winner : view.winner;
    const turn = seats ? seats.turn : view.turn;
    const mine = seats ? seats.mine : shared ? null : you.seat;
    const seated = seats ? seats.seated : you.seat !== null;
    const name = (seat: number) => view.players[seat]?.name ?? "";
    const told =
        view.phase === "over"
            ? view.timedOut && winner !== "draw" && winner !== null
                ? mine !== null && mine !== winner
                    ? t("party.youTimeUp")
                    : t("party.timeUp", { name: name(winner === 0 ? 1 : 0) })
                : winner === "draw"
                  ? t("party.draw")
                  : winner === null
                    ? ""
                    : winner === mine
                      ? t("party.youWin")
                      : t("party.wins", { name: name(winner) })
            : mine === turn
              ? t("party.yourTurn")
              : t("party.turnOf", { name: name(turn) });
    const line = seats?.line ?? told;
    const over = view.phase === "over";
    // Lost only where one side is looking: a shared screen celebrates the winner
    const lost = over && winner !== "draw" && winner !== null && mine !== null && winner !== mine;
    // The game's colors, given to the seats as the round handed them out
    const palette =
        seats?.colors ??
        (view.kind === "quiz" || view.kind === "trivia" ? [] : SEAT_COLORS[view.kind]);
    const colors = view.players.map((_, seat) => palette[view.colors[seat] ?? seat]!);
    const held = view.players.find((player) => player.id === you.playerId);
    const champion = over && typeof winner === "number" ? winner : null;
    const outcome: GameOutcome =
        champion === null ? "draw" : mine === null ? "winner" : lost ? "lost" : "won";
    const winnerName = champion === null ? "" : name(champion);
    const lines: Record<GameOutcome, readonly string[]> = {
        won: [t("party.over.won1"), t("party.over.won2"), t("party.over.won3")],
        lost: [t("party.over.lost1"), t("party.over.lost2"), t("party.over.lost3")],
        winner: [
            t("party.over.winner1", { name: winnerName }),
            t("party.over.winner2", { name: winnerName }),
            t("party.over.winner3", { name: winnerName })
        ],
        draw: [t("party.over.draw1"), t("party.over.draw2"), t("party.over.draw3")]
    };
    const rematch = over && !coach && (you.host || seated) && (
        <Button size="lg" className="kit-rise" data-cursor onClick={() => send({ type: "rematch" })}>
            {t("party.again")}
        </Button>
    );
    return (
        <div className="flex w-full min-w-0 shrink-0 flex-col items-center gap-2 text-center">
            {!seats?.around && (
                <PlayerHeader
                    players={view.players}
                    turn={over ? null : turn}
                    colors={colors}
                    note={seats?.note}
                    clock={view.clock}
                />
            )}
            {over && line ? (
                <GameOverBanner
                    outcome={outcome}
                    title={line}
                    line={lines[outcome][pick]}
                    winner={champion === null ? undefined : winnerName}
                    color={champion === null ? undefined : colors[champion]}
                    account={champion === null ? undefined : view.players[champion]?.account}
                >
                    {rematch}
                </GameOverBanner>
            ) : (
                <>
                    <p key={line} className="kit-slide max-w-full break-words text-xl font-bold" aria-live="polite">
                        {line}
                    </p>
                    {rematch}
                </>
            )}
            {champion !== null && !lost && <Confetti />}
            {over && !coach && !shared && held && (
                <ColorPick
                    kind={view.kind}
                    value={held.color ?? null}
                    taken={view.players.flatMap((player) =>
                        player.id !== held.id && player.color !== undefined ? [player.color] : []
                    )}
                    onChange={(color) => void send({ type: "color", color })}
                />
            )}
        </div>
    );
}
