"use client";

/**
 * Bluffing dice on screen: every cup, the bid to beat and your own dice. A seat
 * is only ever sent its own faces; the others show as shut cups until a bid is
 * called.
 */

import { Die } from "../../kit/dice";
import { useArcadeT } from "../../i18n";
import { BoardStatus } from "../status";
import { cn, Button } from "@polaris/ui";
import { useEffect, useState } from "react";
import type { MatchProps } from "../match-view";
import { SEAT_COLORS } from "../../kit/palette";
import * as rules from "../../../lib/party/bluff/rules";

/** What a called bid did to a cup, by the dice it changed by. */
const OUTCOMES = ["lost", "safe", "gained"] as const;

function Cup({ color }: { color: string }) {
    return (
        <svg viewBox="0 0 40 44" aria-hidden className="h-9 w-8 shrink-0">
            <path d="M8 4h24l6 34a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4Z" fill={color} />
            <path d="M6 30h28" stroke="#0f172a" strokeOpacity="0.35" strokeWidth="3" />
        </svg>
    );
}

export function BluffView(props: MatchProps) {
    const { view, send, shared } = props;
    const table = view.bluff!;
    const t = useArcadeT();
    const seat = view.players.findIndex((player) => player.id === view.you.playerId);
    const over = view.phase === "over";
    const { bid, reveal } = table;
    const mayPlay = !over && !reveal && (shared ? true : seat === table.turn);
    const low = rules.lowestFace(view.rules);
    const [count, setCount] = useState(1);
    const [face, setFace] = useState(low);
    // Each turn opens on the smallest bid that beats the last one
    useEffect(() => {
        setCount(bid ? (bid.face === 6 ? bid.count + 1 : bid.count) : 1);
        setFace(bid ? (bid.face === 6 ? low : bid.face + 1) : low);
    }, [table.ply, low]);

    const name = (each: number) => view.players[each]?.name ?? "";
    const colors = SEAT_COLORS.bluff;
    const legal = rules.outbids(bid, count, face, table.total, view.rules);
    const counted = (die: number) =>
        reveal && (die === reveal.bid.face || (view.rules.wild !== false && die === 1));
    const faceName = (value: number) => t("party.bluff.face", { value });

    return (
        <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col items-center gap-3">
            <BoardStatus
                {...props}
                seats={{
                    turn: table.turn,
                    winner: table.winners?.[0] ?? null,
                    mine: shared || seat < 0 ? null : seat,
                    seated: seat >= 0,
                    colors,
                    note: (each) => t("party.bluff.dice", { count: table.counts[each] ?? 0 })
                }}
            />
            <ul className="flex w-full max-w-3xl flex-col gap-2">
                {view.players.map((player, each) => {
                    const cup = table.dice[each];
                    const amount = table.counts[each] ?? 0;
                    return (
                        <li
                            key={player.id}
                            className={cn(
                                "flex min-w-0 flex-wrap items-center gap-2 rounded-xl border-2 bg-muted/60 px-3 py-2",
                                !over && !reveal && table.turn === each
                                    ? "border-primary"
                                    : "border-transparent"
                            )}
                        >
                            <Cup color={colors[view.colors[each] ?? each]!} />
                            <span className="w-24 min-w-0 truncate font-medium" title={player.name}>
                                {player.name}
                            </span>
                            <span
                                data-cup={each}
                                className="flex min-w-0 flex-1 flex-wrap justify-center gap-1 [&>svg]:h-11 [&>svg]:w-11"
                            >
                                {cup
                                    ? cup.map((value, die) => (
                                          <span
                                              key={die}
                                              className={cn(
                                                  "rounded-xl [&>svg]:h-11 [&>svg]:w-11",
                                                  counted(value) && "kit-pop ring-4 ring-primary"
                                              )}
                                          >
                                              <Die
                                                  value={value}
                                                  rollKey={table.round}
                                                  label={faceName(value)}
                                              />
                                          </span>
                                      ))
                                    : Array.from({ length: amount }, (_, die) => (
                                          <Die
                                              key={die}
                                              value={null}
                                              rollKey={table.round}
                                              label={t("party.bluff.hidden")}
                                          />
                                      ))}
                                {!amount && !cup?.length && (
                                    <span className="text-sm text-muted-foreground">
                                        {t("party.bluff.out")}
                                    </span>
                                )}
                            </span>
                        </li>
                    );
                })}
            </ul>
            <p className="max-w-full break-words text-center text-lg font-bold" aria-live="polite">
                {reveal
                    ? t(`party.bluff.${OUTCOMES[reveal.change + 1]!}`, {
                          name: name(reveal.seat),
                          found: reveal.found,
                          face: faceName(reveal.bid.face)
                      })
                    : bid
                      ? t("party.bluff.standing", {
                            name: name(bid.seat),
                            count: bid.count,
                            face: faceName(bid.face)
                        })
                      : t("party.bluff.open", { count: table.total })}
            </p>
            {reveal && !over && (seat >= 0 || view.you.host) && (
                <Button
                    size="lg"
                    data-cursor
                    data-action="next-round"
                    onClick={() => send({ type: "bluff", do: "next" })}
                >
                    {t("party.bluff.next")}
                </Button>
            )}
            {mayPlay && (
                <div className="flex w-full min-w-0 max-w-xl flex-col items-center gap-2">
                    <div className="flex flex-wrap items-center justify-center gap-2">
                        <Button
                            variant="outline"
                            aria-label={t("party.bluff.fewer")}
                            disabled={count <= 1}
                            onClick={() => setCount((held) => held - 1)}
                        >
                            -
                        </Button>
                        <span className="min-w-12 text-center text-2xl font-black tabular-nums">
                            {count}
                        </span>
                        <Button
                            variant="outline"
                            data-target="more"
                            aria-label={t("party.bluff.more")}
                            disabled={count >= table.total}
                            onClick={() => setCount((held) => held + 1)}
                        >
                            +
                        </Button>
                    </div>
                    <div
                        role="group"
                        aria-label={t("party.bluff.pick")}
                        className="flex max-w-full flex-wrap justify-center gap-1"
                    >
                        {Array.from({ length: 7 - low }, (_, index) => low + index).map((value) => (
                            <button
                                key={value}
                                type="button"
                                data-target={`face-${value}`}
                                aria-pressed={face === value}
                                aria-label={faceName(value)}
                                className={cn(
                                    "rounded-xl border-2 p-0.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary [&>svg]:h-11 [&>svg]:w-11",
                                    face === value ? "border-primary bg-primary/20" : "border-transparent"
                                )}
                                onClick={() => setFace(value)}
                            >
                                <Die value={value} rollKey={0} label={faceName(value)} />
                            </button>
                        ))}
                    </div>
                    <div className="flex max-w-full flex-wrap justify-center gap-2">
                        <Button
                            size="lg"
                            data-cursor
                            data-action="bid"
                            disabled={!legal}
                            onClick={() => send({ type: "bluff", do: "bid", count, face })}
                        >
                            {t("party.bluff.bid")}
                        </Button>
                        <Button
                            size="lg"
                            variant="danger"
                            data-action="liar"
                            disabled={!bid}
                            onClick={() => send({ type: "bluff", do: "liar" })}
                        >
                            {t("party.bluff.liar")}
                        </Button>
                        {view.rules.exact !== false && (
                            <Button
                                size="lg"
                                variant="outline"
                                data-action="exact"
                                disabled={!bid}
                                onClick={() => send({ type: "bluff", do: "exact" })}
                            >
                                {t("party.bluff.exact")}
                            </Button>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
