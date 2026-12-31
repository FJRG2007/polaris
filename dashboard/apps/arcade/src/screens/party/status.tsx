"use client";

/** Whose turn it is, or how a board game ended, with the running score. */

import { useArcadeT } from "../i18n";
import { Button, cn } from "@polaris/ui";
import { Confetti } from "../kit/celebrate";
import { SEAT_COLORS } from "../kit/palette";
import { ColorPick } from "../kit/party/color-pick";
import type { MatchProps } from "./match-view";
import { PlayerHeader } from "../kit/player-header";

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
}

export function BoardStatus({
    view,
    send,
    shared,
    coach,
    seats
}: MatchProps & { seats?: Seats }) {
    const t = useArcadeT();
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
    return (
        <div className="flex w-full min-w-0 shrink-0 flex-col items-center gap-2 text-center">
            <PlayerHeader
                players={view.players}
                turn={over ? null : turn}
                colors={colors}
                note={seats?.note}
                clock={view.clock}
            />
            <p
                key={line}
                className={cn(
                    "max-w-full break-words font-bold",
                    over ? "kit-pop text-3xl sm:text-4xl" : "kit-slide text-xl",
                    lost && "text-muted-foreground"
                )}
                aria-live="polite"
            >
                {line}
            </p>
            {over && winner !== "draw" && winner !== null && !lost && <Confetti />}
            {over && !coach && (you.host || seated) && (
                <Button
                    size="lg"
                    className="kit-rise"
                    data-cursor
                    onClick={() => send({ type: "rematch" })}
                >
                    {t("party.again")}
                </Button>
            )}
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
