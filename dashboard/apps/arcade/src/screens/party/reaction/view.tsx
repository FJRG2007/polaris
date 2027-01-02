"use client";

/**
 * Spark on screen: one big pad. The screen starts its own timer when the server
 * arms a signal and times the press against what it has drawn. A finger counts
 * on touching, not on lifting; Space, Enter, a remote and a gamepad work too.
 */

import { cn } from "@polaris/ui";
import { useArcadeT } from "../../i18n";
import { playSound } from "../../kit/audio";
import type { MatchProps } from "../match-view";
import { PuzzleStatus } from "../puzzle/chrome";
import { useEffect, useRef, useState } from "react";
import {
    FOUL,
    MIN_MS,
    WINDOW_MS,
    averageOf,
    bestOf
} from "../../../lib/party/reaction/rules";

/** When this screen drew the signal now armed; null while it has not. */
function useSignal(armed: number, goInMs: number | null): number | null {
    const [shownAt, setShownAt] = useState<number | null>(null);
    const wait = useRef(goInMs);
    wait.current = goInMs;
    const waiting = goInMs !== null;
    useEffect(() => {
        setShownAt(null);
        if (!waiting) return;
        // Once a signal: a later view only says the same moment again
        const timer = setTimeout(
            () => {
                setShownAt(performance.now());
                playSound("check");
            },
            Math.max(0, wait.current ?? 0)
        );
        return () => clearTimeout(timer);
    }, [armed, waiting]);
    return shownAt;
}

export function ReactionView(props: MatchProps) {
    const { view, send, coach, shared } = props;
    const table = view.reaction!;
    const t = useArcadeT();
    const seat = view.players.findIndex((player) => player.id === view.you.playerId);
    const over = view.phase === "over";
    const row = table.results[table.round]!;
    const mine = seat >= 0 ? row[seat] : null;
    const myTurn = table.mode === "together" || table.turn === seat;
    const pressable = !over && seat >= 0 && myTurn && mine === null;
    const armable = pressable && table.mode === "turns" && table.goInMs === null;
    const shownAt = useSignal(table.armed, table.goInMs);
    const go = pressable && shownAt !== null && table.goInMs !== null;
    const sent = useRef("");

    const press = () => {
        if (!pressable) return;
        if (armable) return void send({ type: "arm" });
        if (table.goInMs === null) return;
        const signal = `${table.armed}.${seat}`;
        if (sent.current === signal) return;
        sent.current = signal;
        let ms = shownAt === null ? null : Math.round(performance.now() - shownAt);
        // A tutorial is not a race: a quick hand is not a foul there
        if (coach) ms = Math.max(MIN_MS, ms ?? MIN_MS);
        void send({
            type: "tap",
            round: table.round,
            ms: ms === null || ms < MIN_MS ? null : Math.min(WINDOW_MS, ms)
        });
    };

    // The last press of anybody here, for a turn that has already moved on
    const previous = table.last && table.last.event !== "armed" ? table.last : null;
    const previousMs = previous
        ? (table.results
              .map((each) => each[previous.seat])
              .filter((each) => each !== null)
              .at(-1) ?? null)
        : null;
    const reading = (ms: number | null) =>
        ms === null
            ? ""
            : ms === FOUL
              ? t("party.reaction.early")
              : ms < 0
                ? t("party.reaction.missed")
                : t("party.reaction.ms", { ms });
    const face = over
        ? t("party.reaction.results")
        : armable
          ? t("party.reaction.start")
          : go
            ? t("party.reaction.go")
            : pressable
              ? t("party.reaction.wait")
              : !myTurn
                ? t("party.reaction.watch", { name: view.players[table.turn]?.name ?? "" })
                : mine !== null && mine !== undefined
                  ? reading(mine)
                  : t("party.reaction.pressed");
    const solo = view.players.length === 1;

    return (
        <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col items-center gap-3">
            <PuzzleStatus
                {...props}
                turn={table.mode === "turns" ? table.turn : -1}
                winners={table.winners}
                line={
                    solo
                        ? t("party.reaction.round", {
                              round: table.round + 1,
                              total: table.rounds
                          })
                        : undefined
                }
            />
            {!solo && !over && (
                <p className="text-sm text-muted-foreground">
                    {t("party.reaction.round", { round: table.round + 1, total: table.rounds })}
                </p>
            )}
            {!over && (
                <button
                    type="button"
                    data-target="pad"
                    data-cursor
                    data-signal={go ? "go" : "wait"}
                    aria-label={`${t("party.reaction.pad")}: ${face}`}
                    aria-disabled={!pressable}
                    className={cn(
                        "flex min-h-[14rem] w-full max-w-2xl flex-1 touch-none select-none flex-col items-center justify-center gap-2 rounded-2xl border-4 p-4 text-center focus-visible:outline focus-visible:outline-4 focus-visible:outline-primary",
                        go
                            ? "border-success bg-success text-white"
                            : pressable && !armable
                              ? "border-danger bg-danger/20"
                              : "border-border bg-muted"
                    )}
                    onPointerDown={(event) => {
                        if (event.button === 0) press();
                    }}
                    // A pointer already pressed on the way down; keys and pads click
                    onClick={(event) => {
                        if (event.detail === 0) press();
                    }}
                    onKeyDown={(event) => {
                        if (event.key !== " " && event.key !== "Enter") return;
                        event.preventDefault();
                        if (!event.repeat) press();
                    }}
                    onKeyUp={(event) => {
                        if (event.key === " ") event.preventDefault();
                    }}
                >
                    <span className="max-w-full break-words text-3xl font-black sm:text-5xl">
                        {face}
                    </span>
                    {(shared || solo) && previousMs !== null && (
                        <span key={table.last!.seq} className="kit-pop text-xl tabular-nums">
                            {reading(previousMs)}
                        </span>
                    )}
                </button>
            )}
            <ul className="flex w-full max-w-2xl min-w-0 flex-col gap-2">
                {view.players.map((player, index) => {
                    const best = bestOf(table.results, index);
                    const average = averageOf(table.results, index);
                    return (
                        <li
                            key={player.id}
                            className="flex min-w-0 flex-col gap-1 rounded-lg border border-border p-2 text-sm"
                        >
                            <p className="flex min-w-0 flex-wrap justify-between gap-x-3">
                                <span className="min-w-0 truncate font-medium" title={player.name}>
                                    {solo
                                        ? player.name
                                        : t("party.reaction.points", {
                                              name: player.name,
                                              count: table.points[index] ?? 0
                                          })}
                                </span>
                                <span className="tabular-nums text-muted-foreground">
                                    {average !== null &&
                                        t("party.reaction.average", { ms: average })}
                                    {best !== null && ` - ${t("party.reaction.best", { ms: best })}`}
                                </span>
                            </p>
                            <ol className="grid grid-cols-5 gap-1 text-center text-xs tabular-nums">
                                {table.results.map((each, round) => (
                                    <li
                                        key={round}
                                        className="min-w-0 break-words rounded bg-muted px-1 py-1"
                                    >
                                        {reading(each[index] ?? null) || "-"}
                                    </li>
                                ))}
                            </ol>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}
