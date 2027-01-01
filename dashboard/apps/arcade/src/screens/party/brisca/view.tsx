"use client";

/**
 * Brisca on screen: the trump under the stock, the trick on the table and the
 * viewer's own three cards. A screen with no seat (a TV) shows the table only.
 * Every rule stays in `lib/party/brisca`: the view says what may be pressed.
 */

import { Button } from "@polaris/ui";
import { useArcadeT } from "../../i18n";
import { BoardStatus } from "../status";
import { SEAT_COLORS } from "../../kit/palette";
import type { MatchProps } from "../match-view";
import { Hand, CARD_WIDTH } from "../../kit/cards/hand";
import { suitOf, SPANISH_SUITS } from "../../../lib/party/cards/spanish";
import { sideOf, type BriscaView as Table } from "../../../lib/party/brisca/game";
import { SpanishBack, SpanishFace, SuitMark, useSpanishName } from "../../kit/cards/spanish";

/** What is worth telling about a move, most telling first. */
const TOLD = ["scored", "sing", "swap", "trick", "play", "deal"] as const;

function CardTable({ view, send, brisca }: MatchProps & { brisca: Table }) {
    const t = useArcadeT();
    const name = useSpanishName();
    const seat = view.players.findIndex((player) => player.id === view.you.playerId);
    const who = (at: number) => view.players[at]?.name ?? "";
    const playing = view.phase === "playing";
    const { options } = brisca;
    // The trick just taken stays up until the next card is led
    const shown = brisca.trick.length ? brisca.trick : (brisca.last?.plays ?? []);
    const trumps = suitOf(brisca.trump);
    const suitName = (suit: number) =>
        t(`party.spanish.suits.${SPANISH_SUITS[suit]!}` as never);
    const told = TOLD.find((event) => brisca.events.includes(event));
    const teller = told === "trick" && brisca.last ? brisca.last.winner : brisca.actor;

    return (
        <>
            <div className="flex w-full min-w-0 flex-1 flex-wrap items-center justify-center gap-6 py-2">
                <div className="flex min-w-0 flex-col items-center gap-2">
                    <div
                        role="img"
                        aria-label={t("party.brisca.stock", {
                            count: brisca.drawSize,
                            trump: name(brisca.trump)
                        })}
                        className="relative flex items-center"
                    >
                        {brisca.drawSize > 0 ? (
                            <>
                                <div style={{ width: CARD_WIDTH }} className="relative z-10">
                                    <SpanishBack />
                                </div>
                                <div style={{ width: CARD_WIDTH }} className="-ml-8 rotate-90">
                                    <SpanishFace card={brisca.trump} />
                                </div>
                            </>
                        ) : (
                            <SuitMark suit={trumps} className="h-12 w-12" />
                        )}
                    </div>
                    <p className="flex items-center gap-1 text-sm">
                        <SuitMark suit={trumps} className="h-5 w-5" />
                        {t("party.brisca.trumps", { suit: suitName(trumps) })}
                    </p>
                    <p className="text-sm tabular-nums text-muted-foreground">
                        {t("party.brisca.left", { count: brisca.drawSize })}
                    </p>
                </div>
                <ul
                    aria-label={t("party.brisca.trick")}
                    className="flex min-h-32 min-w-0 flex-wrap items-center justify-center gap-3"
                >
                    {shown.map((play) => (
                        <li
                            key={play.card}
                            className="kit-deal flex min-w-0 flex-col items-center gap-1"
                            style={{ width: CARD_WIDTH }}
                        >
                            <span role="img" aria-label={name(play.card)} className="block w-full">
                                <SpanishFace card={play.card} />
                            </span>
                            <span className="w-full truncate text-center text-xs" title={who(play.seat)}>
                                {who(play.seat)}
                            </span>
                        </li>
                    ))}
                </ul>
            </div>

            <p role="status" className="max-w-full break-words text-center text-sm font-medium">
                {told &&
                    t(`party.brisca.events.${told}` as never, {
                        name: who(teller),
                        first: brisca.points[0],
                        second: brisca.points[1]
                    })}
            </p>

            {playing && (
                <div className="flex w-full min-w-0 flex-wrap items-center justify-center gap-2">
                    {options.swap !== null && (
                        <Button
                            variant="outline"
                            data-action="swap"
                            onClick={() => void send({ type: "card", do: "swap" })}
                        >
                            {t("party.brisca.swap")}
                        </Button>
                    )}
                    {options.sing.map((suit) => (
                        <Button
                            key={suit}
                            variant="outline"
                            data-action="sing"
                            onClick={() =>
                                void send({ type: "card", do: "sing", color: suit as 0 })
                            }
                        >
                            {t("party.brisca.sing", {
                                points: suit === trumps ? 40 : 20,
                                suit: suitName(suit)
                            })}
                        </Button>
                    ))}
                    {options.next && (
                        <Button
                            size="lg"
                            data-cursor
                            data-action="next"
                            onClick={() => void send({ type: "card", do: "next" })}
                        >
                            {t("party.brisca.next")}
                        </Button>
                    )}
                </div>
            )}

            {seat >= 0 && brisca.step === "play" && playing && (
                <Hand
                    label={t("party.spanish.yourHand", { count: brisca.hand.length })}
                    cards={brisca.hand.map((card) => ({
                        id: card,
                        label: name(card),
                        face: <SpanishFace card={card} />,
                        playable: options.playable.includes(card)
                    }))}
                    onPlay={(card) => void send({ type: "card", do: "play", card })}
                />
            )}
        </>
    );
}

export function BriscaView(props: MatchProps) {
    const t = useArcadeT();
    const { view, shared } = props;
    const { brisca } = view;
    if (!brisca) return null;
    const index = view.players.findIndex((player) => player.id === view.you.playerId);
    const mine = shared || index < 0 ? null : index;
    const pairs = view.players.length > 2;
    const best = view.rules.deals === "three";
    const side = typeof brisca.winner === "number" ? brisca.winner : null;
    // A pair wins together: its own member sees it as theirs
    const winner =
        side === null
            ? brisca.winner
            : mine !== null && sideOf(mine) === side
              ? mine
              : side;
    return (
        <div className="flex w-full min-w-0 flex-1 flex-col items-center gap-2">
            <BoardStatus
                {...props}
                seats={{
                    turn: brisca.turn,
                    winner,
                    mine,
                    seated: index >= 0,
                    colors: SEAT_COLORS.brisca,
                    line:
                        pairs && side !== null && view.players[side]
                            ? t("party.brisca.pairWins", {
                                  first: view.players[side]!.name,
                                  second: view.players[side + 2]?.name ?? ""
                              })
                            : undefined,
                    note: (seat) => {
                        const points = t("party.brisca.points", {
                            count: brisca.points[sideOf(seat)]
                        });
                        return best
                            ? `${points} · ${t("party.brisca.deals", { count: brisca.deals[sideOf(seat)] })}`
                            : points;
                    }
                }}
            />
            <CardTable {...props} brisca={brisca} />
        </div>
    );
}
