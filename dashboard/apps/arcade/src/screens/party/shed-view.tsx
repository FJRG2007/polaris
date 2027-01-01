"use client";

/**
 * Prism Rush on screen: the players round the table, the two piles, what may be
 * done and the viewer's own hand. A screen with no seat (a TV) shows the table
 * only.
 * Every rule stays in `lib/party/shed`: the view says what may be pressed.
 */

import { useArcadeT } from "../i18n";
import { Button } from "@polaris/ui";
import { BoardStatus } from "./status";
import { Hand } from "../kit/cards/hand";
import { useEffect, useState } from "react";
import { SEAT_COLORS } from "../kit/palette";
import type { MatchProps } from "./match-view";
import { SeatPlate, TableSeats, type TableSeat } from "../kit/cards/seats";
import { RotateCcw, RotateCw } from "lucide-react";
import { DiscardPile, DrawPile } from "../kit/cards/piles";
import { COLORS, DECK, type CardColor } from "../../lib/party/shed/cards";
import type { ShedView as Table, ShedEvent } from "../../lib/party/shed/game";
import { CARD_COLORS, COLOR_NAMES, CardBack, CardFace, ColorMark } from "./shed/card-face";

/** What is worth telling about a move, most telling first. */
const TOLD: readonly ShedEvent[] = [
    "round",
    "catch",
    "bluff",
    "honest",
    "swap",
    "rotate",
    "penalty",
    "call",
    "jump",
    "skip",
    "reverse",
    "pass",
    "draw",
    "reshuffle",
    "play",
    "deal"
];

function useCardName() {
    const t = useArcadeT();
    return (card: number) => {
        const { color, face } = DECK[card]!;
        const what = /^\d$/.test(face) ? face : t(`party.shed.faces.${face}` as never);
        return color === null
            ? what
            : t("party.shed.card", {
                  face: what,
                  color: t(`party.shed.colors.${COLOR_NAMES[color]}` as never)
              });
    };
}

/** A card waiting for the rest of its move: a color, or whose hand a seven takes. */
interface Asking {
    readonly card: number;
    readonly color?: CardColor;
    readonly needs: "color" | "target";
}

function CardTable({ view, send, shed }: MatchProps & { shed: Table }) {
    const t = useArcadeT();
    const name = useCardName();
    const [asking, setAsking] = useState<Asking | null>(null);
    useEffect(() => setAsking(null), [shed.ply]);
    const seat = view.players.findIndex((player) => player.id === view.you.playerId);
    const { options } = shed;
    const who = (at: number | null) => (at === null ? "" : (view.players[at]?.name ?? ""));
    const playing = view.phase === "playing";

    const play = (card: number, color?: CardColor, target?: number) => {
        const { face, color: own } = DECK[card]!;
        if (own === null && color === undefined) return setAsking({ card, needs: "color" });
        const takes =
            view.rules.sevenZero === true && face === "7" && shed.hand.length > 1;
        if (takes && target === undefined) return setAsking({ card, color, needs: "target" });
        setAsking(null);
        void send({
            type: "card",
            do: "play",
            card,
            ...(color === undefined ? {} : { color }),
            ...(target === undefined ? {} : { target })
        });
    };
    const act = (what: "draw" | "pass" | "take" | "challenge" | "call" | "catch" | "next") =>
        void send({ type: "card", do: what });

    const told = TOLD.find((event) => shed.events.includes(event));
    const Turn = shed.direction === 1 ? RotateCw : RotateCcw;
    const color = t(`party.shed.colors.${COLOR_NAMES[shed.color]}` as never);
    const top = shed.pile.at(-1)!;
    const owed = playing ? shed.pending : null;
    const owedLine =
        owed &&
        (options.take
            ? t(
                  options.challenge
                      ? "party.shed.owedChallenge"
                      : options.playable.length
                        ? "party.shed.owedStack"
                        : "party.shed.owedTake",
                  { count: owed.count }
              )
            : t("party.shed.owedOther", { name: who(shed.turn), count: owed.count }));

    const plate = (at: number): TableSeat => {
        const player = view.players[at]!;
        const cards = shed.counts[at] ?? 0;
        return {
            id: player.id,
            name: player.name,
            color: SEAT_COLORS.shed[view.colors[at] ?? at]!,
            cards,
            countLabel: t("party.shed.cards", { count: cards }),
            turn: playing && shed.turn === at,
            note:
                view.rules.scoring === "match"
                    ? t("party.shed.points", { count: shed.points[at] ?? 0 })
                    : undefined,
            flag:
                shed.exposed === at
                    ? t("party.shed.uncalled")
                    : cards === 1 && shed.called[at]
                      ? t("party.shed.call")
                      : undefined
        };
    };
    // In the order play goes from the viewer, or from the first seat
    const others = view.players
        .map((_, step) => (Math.max(seat, 0) + step) % view.players.length)
        .filter((at) => at !== seat);

    return (
        <>
            <TableSeats
                seats={others.map(plate)}
                back={<CardBack />}
                label={t("party.shed.players")}
            >
                {owed && (
                    <p key={owed.count} role="alert" className="kit-pop w-full text-center">
                        <span
                            className={`inline-block max-w-full break-words rounded-full bg-primary px-4 py-1.5 text-lg font-bold text-primary-foreground ${options.take ? "kit-shake" : ""}`}
                        >
                            {owedLine}
                        </span>
                    </p>
                )}
                <DrawPile
                    back={<CardBack />}
                    count={shed.drawSize}
                    label={
                        options.take
                            ? t("party.shed.take", { count: shed.pending!.count })
                            : t("party.shed.drawPile", { count: shed.drawSize })
                    }
                    enabled={playing && (options.draw || options.take)}
                    highlight={playing && options.take}
                    // Pressing the pile while cards are owed is taking them
                    onDraw={() => act(options.take ? "take" : "draw")}
                />
                <DiscardPile
                    cards={shed.pile.map((card) => ({ id: card, face: <CardFace card={card} /> }))}
                    label={t("party.shed.top", { card: name(top) })}
                />
                <div className="flex min-w-0 flex-col items-center gap-1 text-sm">
                    <span
                        className="flex h-10 w-10 items-center justify-center rounded-full text-white"
                        style={{ background: CARD_COLORS[shed.color] }}
                    >
                        <ColorMark color={shed.color} className="h-6 w-6" />
                    </span>
                    <span>{t("party.shed.colorNow", { color })}</span>
                    <Turn
                        className={`h-6 w-6 text-muted-foreground motion-safe:animate-[spin_6s_linear_infinite] ${shed.direction === 1 ? "" : "[animation-direction:reverse]"}`}
                        aria-label={t(
                            shed.direction === 1
                                ? "party.shed.clockwise"
                                : "party.shed.counterclockwise"
                        )}
                        role="img"
                    />
                </div>
            </TableSeats>

            <p role="status" className="max-w-full break-words text-center text-sm font-medium">
                {told &&
                    t(`party.shed.events.${told}` as never, {
                        name: who(told === "round" ? shed.roundWinner : shed.actor),
                        target: who(shed.target)
                    })}
            </p>

            {playing && (
                <div className="flex w-full min-w-0 flex-wrap items-center justify-center gap-2">
                    {options.call && (
                        <Button size="lg" data-action="call" onClick={() => act("call")}>
                            {t("party.shed.call")}
                        </Button>
                    )}
                    {options.catch && (
                        <Button size="lg" data-action="catch" onClick={() => act("catch")}>
                            {t("party.shed.catch", { name: who(shed.exposed) })}
                        </Button>
                    )}
                    {options.take && (
                        <Button variant="outline" data-action="take" onClick={() => act("take")}>
                            {t("party.shed.take", { count: shed.pending!.count })}
                        </Button>
                    )}
                    {options.challenge && (
                        <Button variant="outline" onClick={() => act("challenge")}>
                            {t("party.shed.challenge")}
                        </Button>
                    )}
                    {options.pass && (
                        <Button variant="outline" onClick={() => act("pass")}>
                            {t("party.shed.pass")}
                        </Button>
                    )}
                    {options.next && (
                        <Button size="lg" data-cursor onClick={() => act("next")}>
                            {t("party.shed.nextRound")}
                        </Button>
                    )}
                </div>
            )}

            {asking && (
                <div
                    role="group"
                    aria-label={t(
                        asking.needs === "color" ? "party.shed.pickColor" : "party.shed.pickPlayer"
                    )}
                    className="kit-pop flex max-w-full flex-wrap items-center justify-center gap-2 rounded-xl border border-border bg-background p-3"
                >
                    <p className="w-full text-center text-sm">
                        {t(
                            asking.needs === "color"
                                ? "party.shed.pickColor"
                                : "party.shed.pickPlayer"
                        )}
                    </p>
                    {asking.needs === "color"
                        ? COLORS.map((each) => (
                              <Button
                                  key={each}
                                  variant="outline"
                                  data-color={each}
                                  onClick={() => play(asking.card, each)}
                              >
                                  <span style={{ color: CARD_COLORS[each] }}>
                                      <ColorMark color={each} className="h-4 w-4" />
                                  </span>
                                  {t(`party.shed.colors.${COLOR_NAMES[each]}` as never)}
                              </Button>
                          ))
                        : view.players.map((player, at) =>
                              at === seat ? null : (
                                  <Button
                                      key={player.id}
                                      variant="outline"
                                      className="max-w-full"
                                      onClick={() => play(asking.card, asking.color, at)}
                                  >
                                      <span className="truncate" title={player.name}>{player.name}</span>
                                  </Button>
                              )
                          )}
                    <Button variant="ghost" data-back onClick={() => setAsking(null)}>
                        {t("party.shed.cancel")}
                    </Button>
                </div>
            )}

            {seat >= 0 && (
                <div className="w-40 max-w-full">
                    <SeatPlate seat={plate(seat)} />
                </div>
            )}

            {seat >= 0 && shed.step !== "scored" && playing && (
                <Hand
                    label={t("party.shed.yourHand", { count: shed.hand.length })}
                    cards={shed.hand.map((card) => ({
                        id: card,
                        label: name(card),
                        face: <CardFace card={card} />,
                        playable: options.playable.includes(card),
                        chosen: asking?.card === card
                    }))}
                    onPlay={(card) => play(card)}
                />
            )}
        </>
    );
}

export function ShedView(props: MatchProps) {
    const t = useArcadeT();
    const { view, shared } = props;
    const { shed } = view;
    if (!shed) return null;
    const index = view.players.findIndex((player) => player.id === view.you.playerId);
    return (
        <div className="flex w-full min-w-0 flex-1 flex-col items-center gap-2">
            <BoardStatus
                {...props}
                seats={{
                    turn: shed.turn,
                    winner: shed.winner,
                    mine: shared || index < 0 ? null : index,
                    seated: index >= 0,
                    colors: SEAT_COLORS.shed,
                    around: true
                }}
            />
            <CardTable {...props} shed={shed} />
        </div>
    );
}
