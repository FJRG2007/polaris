"use client";

/**
 * Chinchon on screen: the stock, the top discard, the viewer's own hand and,
 * once somebody closes, every hand laid down. A screen with no seat (a TV)
 * shows the table only. Every rule stays in `lib/party/chinchon`.
 */

import { ArrangedHand } from "./hand";
import { useArcadeT } from "../../i18n";
import { BoardStatus } from "../status";
import { Button, cn } from "@polaris/ui";
import { useEffect, useState } from "react";
import { SEAT_COLORS } from "../../kit/palette";
import type { MatchProps } from "../match-view";
import { DrawPile } from "../../kit/cards/piles";
import { CARD_WIDTH } from "../../kit/cards/hand";
import type { ChinchonView as Table } from "../../../lib/party/chinchon/game";
import { SpanishBack, SpanishFace, useSpanishName } from "../../kit/cards/spanish";

/** What is worth telling about a move, most telling first. */
const TOLD = [
    "chinchon",
    "clean",
    "out",
    "close",
    "reshuffle",
    "take",
    "draw",
    "play",
    "deal"
] as const;

function Laid({ view, chinchon }: MatchProps & { chinchon: Table }) {
    const name = useSpanishName();
    const cards = (held: readonly number[], loose: boolean) => (
        <span className={cn("flex gap-0.5", loose && "opacity-60")}>
            {held.map((card) => (
                <span key={card} role="img" aria-label={name(card)} className="block w-9">
                    <SpanishFace card={card} />
                </span>
            ))}
        </span>
    );
    return (
        <ul className="flex w-full min-w-0 flex-col items-center gap-2">
            {chinchon.shown!.map((shown) => (
                <li
                    key={shown.seat}
                    className="kit-rise flex max-w-full flex-wrap items-center justify-center gap-3"
                >
                    <span className="max-w-32 truncate text-sm font-medium">
                        {view.players[shown.seat]?.name}
                    </span>
                    {shown.melds.map((meld) => (
                        <span key={meld[0]}>{cards(meld, false)}</span>
                    ))}
                    {shown.loose.length > 0 && cards(shown.loose, true)}
                    <span className="text-sm font-semibold tabular-nums">
                        {shown.added > 0 ? `+${shown.added}` : shown.added}
                    </span>
                </li>
            ))}
        </ul>
    );
}

function CardTable(props: MatchProps & { chinchon: Table }) {
    const { view, send, chinchon } = props;
    const t = useArcadeT();
    const name = useSpanishName();
    const [chosen, setChosen] = useState<number | null>(null);
    useEffect(() => setChosen(null), [chinchon.ply]);
    const seat = view.players.findIndex((player) => player.id === view.you.playerId);
    const playing = view.phase === "playing";
    const { options, top } = chinchon;
    const told = TOLD.find((event) => chinchon.events.includes(event));
    const act = (what: "draw" | "take" | "next") => void send({ type: "card", do: what });
    const throwCard = (card: number, what: "play" | "close") =>
        void send({ type: "card", do: what, card });

    return (
        <>
            <div className="flex w-full min-w-0 flex-1 flex-wrap items-center justify-center gap-6 py-2">
                <DrawPile
                    back={<SpanishBack />}
                    count={chinchon.drawSize}
                    label={t("party.chinchon.drawPile", { count: chinchon.drawSize })}
                    enabled={playing && options.draw}
                    onDraw={() => act("draw")}
                />
                <button
                    type="button"
                    data-quiet
                    data-action="take"
                    aria-label={
                        top === null
                            ? t("party.chinchon.noDiscard")
                            : t("party.chinchon.top", { card: name(top) })
                    }
                    aria-disabled={!(playing && options.take)}
                    onClick={() => {
                        if (playing && options.take) act("take");
                    }}
                    className={cn(
                        "relative aspect-[5/7] shrink-0 rounded-lg",
                        playing && options.take ? "kit-lift cursor-pointer" : "brightness-90"
                    )}
                    style={{ width: CARD_WIDTH }}
                >
                    {top !== null && (
                        <span key={top} className="kit-pop block">
                            <SpanishFace card={top} />
                        </span>
                    )}
                </button>
            </div>

            <p role="status" className="max-w-full break-words text-center text-sm font-medium">
                {told &&
                    t(`party.chinchon.events.${told}` as never, {
                        name: view.players[chinchon.actor]?.name ?? ""
                    })}
            </p>

            {chinchon.shown && <Laid {...props} />}

            {playing && (
                <div className="flex w-full min-w-0 flex-wrap items-center justify-center gap-2">
                    {chosen !== null && options.discard.includes(chosen) && (
                        <Button
                            variant="outline"
                            data-action="discard"
                            onClick={() => throwCard(chosen, "play")}
                        >
                            {t("party.chinchon.discard")}
                        </Button>
                    )}
                    {chosen !== null && options.close.includes(chosen) && (
                        <Button data-action="close" onClick={() => throwCard(chosen, "close")}>
                            {t("party.chinchon.close")}
                        </Button>
                    )}
                    {options.next && (
                        <Button size="lg" data-cursor data-action="next" onClick={() => act("next")}>
                            {t("party.chinchon.next")}
                        </Button>
                    )}
                </div>
            )}

            {seat >= 0 && chinchon.step !== "scored" && playing && chinchon.hand.length > 0 && (
                <ArrangedHand
                    hand={chinchon.hand}
                    chosen={chosen}
                    onChoose={setChosen}
                    onThrow={(card) => {
                        if (options.discard.includes(card)) throwCard(card, "play");
                    }}
                />
            )}
        </>
    );
}

export function ChinchonView(props: MatchProps) {
    const t = useArcadeT();
    const { view, shared } = props;
    const { chinchon } = view;
    if (!chinchon) return null;
    const index = view.players.findIndex((player) => player.id === view.you.playerId);
    return (
        <div className="flex w-full min-w-0 flex-1 flex-col items-center gap-2">
            <BoardStatus
                {...props}
                seats={{
                    turn: chinchon.turn,
                    winner: chinchon.winner,
                    mine: shared || index < 0 ? null : index,
                    seated: index >= 0,
                    colors: SEAT_COLORS.chinchon,
                    note: (seat) => {
                        const points = t("party.chinchon.points", {
                            count: chinchon.scores[seat] ?? 0
                        });
                        return chinchon.out[seat]
                            ? `${points} · ${t("party.chinchon.out")}`
                            : points;
                    }
                }}
            />
            <CardTable {...props} chinchon={chinchon} />
        </div>
    );
}
