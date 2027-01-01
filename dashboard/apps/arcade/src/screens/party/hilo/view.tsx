"use client";

/** Higher or lower: what is showing, the two calls and how each is doing. */

import { Ending } from "../mini-common";
import { useArcadeT } from "../../i18n";
import { Countdown } from "../quiz-view";
import { Button, cn } from "@polaris/ui";
import type { MatchProps } from "../match-view";
import { ArrowDown, ArrowUp } from "lucide-react";
import { rankOf, type HiloView } from "../../../lib/party/hilo/game";

const SUITS = ["\u2660", "\u2665", "\u2666", "\u2663"] as const;
const FACES: Readonly<Record<number, string>> = { 11: "J", 12: "Q", 13: "K", 14: "A" };

/** What a card or number reads as. */
export function faceOf(deck: HiloView["deck"], card: number): string {
    const rank = rankOf(deck, card);
    if (deck === "numbers") return String(rank);
    return `${FACES[rank] ?? rank}${SUITS[Math.floor(card / 13)]}`;
}

export function HiloBoard({
    view,
    extra,
    send
}: Pick<MatchProps, "view" | "send"> & { extra: HiloView }) {
    const t = useArcadeT();
    const nameOf = (id: string) => view.players.find((each) => each.id === id)?.name ?? "";
    const mine = view.you.playerId === extra.turn;
    const { last, deck } = extra;
    const suit = deck === "cards" ? Math.floor(extra.card / 13) : 0;
    const over = extra.winnerIds !== null;
    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-3">
            {over ? (
                <Ending
                    view={view}
                    send={send}
                    winnerIds={extra.winnerIds!}
                    line={t("party.hilo.final")}
                />
            ) : (
                <>
                    {extra.remainingMs !== null && (
                        <Countdown
                            key={extra.calls}
                            remainingMs={extra.remainingMs}
                            seconds={extra.seconds}
                        />
                    )}
                    <p className="max-w-full truncate text-lg" aria-live="polite">
                        {mine ? t("party.yourTurn") : t("party.turnOf", { name: nameOf(extra.turn) })}
                    </p>
                </>
            )}
            <p className="text-sm text-muted-foreground">
                {t("party.hilo.round", { number: extra.round, total: extra.rounds })}
            </p>
            <div
                key={extra.calls}
                data-card
                className={cn(
                    "kit-pop flex aspect-[3/4] w-40 items-center justify-center rounded-2xl border-4 border-border bg-white text-6xl font-black shadow-xl sm:w-52 sm:text-7xl",
                    suit === 1 || suit === 2 ? "text-[#dc2626]" : "text-[#111827]"
                )}
            >
                {faceOf(deck, extra.card)}
            </div>
            <p role="status" className="min-h-[1.5rem] max-w-full break-words text-center font-medium">
                {last &&
                    (last.higher === null
                        ? t("party.hilo.late", { name: nameOf(last.by) })
                        : last.right === null
                          ? t("party.hilo.tie")
                          : last.right
                            ? t("party.hilo.right", { name: nameOf(last.by), points: last.points })
                            : t("party.hilo.wrong", { name: nameOf(last.by) }))}
            </p>
            {!over && (
                <div className="flex max-w-full flex-wrap justify-center gap-3">
                    {([true, false] as const).map((higher) => {
                        const Icon = higher ? ArrowUp : ArrowDown;
                        return (
                            <Button
                                key={String(higher)}
                                size="lg"
                                data-action={higher ? "higher" : "lower"}
                                disabled={!mine}
                                onClick={() =>
                                    void send({ type: "guess", higher, at: extra.calls })
                                }
                            >
                                <Icon className="h-5 w-5" aria-hidden />
                                {t(higher ? "party.hilo.higher" : "party.hilo.lower")}
                            </Button>
                        );
                    })}
                </div>
            )}
            <ol className="flex max-w-full flex-wrap justify-center gap-2">
                {view.players.map((player) => (
                    <li
                        key={player.id}
                        className={cn(
                            "flex min-w-0 max-w-full items-center gap-2 rounded-full border border-border bg-muted px-3 py-1",
                            !over && player.id === extra.turn && "border-primary"
                        )}
                    >
                        <span className="truncate" title={player.name}>{player.name}</span>
                        <span className="font-bold tabular-nums">{player.score}</span>
                        {(extra.streaks[player.id] ?? 0) > 1 && (
                            <span className="text-sm text-muted-foreground">
                                {t("party.hilo.streak", { count: extra.streaks[player.id]! })}
                            </span>
                        )}
                    </li>
                ))}
            </ol>
        </div>
    );
}
