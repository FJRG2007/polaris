"use client";

/**
 * A hand the player arranges: drag a card to its place, or pick it and move it
 * with the buttons, which a keyboard and a TV remote reach. A card dragged up
 * is thrown.
 */

import { useArcadeT } from "../../i18n";
import { Button, cn } from "@polaris/ui";
import { useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import * as deck from "../../../lib/party/cards/spanish";
import { CARD_WIDTH, THROW_PX } from "../../kit/cards/hand";
import { SpanishFace, useSpanishName } from "../../kit/cards/spanish";

export type SortBy = "suit" | "rank";

/** The hand sorted, jokers last. */
export function sorted(cards: readonly number[], by: SortBy): number[] {
    const key = (card: number) =>
        deck.isJoker(card)
            ? 1000 + card
            : by === "suit"
              ? deck.suitOf(card) * 100 + deck.rankOf(card)
              : deck.rankOf(card) * 100 + deck.suitOf(card);
    return [...cards].sort((a, b) => key(a) - key(b));
}

/** The arrangement kept as the hand changes: what is gone leaves it and what is
 *  new joins at the end. */
export function arranged(order: readonly number[], hand: readonly number[]): number[] {
    const kept = order.filter((card) => hand.includes(card));
    return [...kept, ...hand.filter((card) => !kept.includes(card))];
}

/** `cards` with `card` moved to place `to`. */
export function moved(cards: readonly number[], card: number, to: number): number[] {
    const rest = cards.filter((each) => each !== card);
    rest.splice(Math.max(0, Math.min(rest.length, to)), 0, card);
    return rest;
}

export function ArrangedHand({
    hand,
    chosen,
    onChoose,
    onThrow
}: {
    hand: readonly number[];
    chosen: number | null;
    onChoose: (card: number | null) => void;
    /** A card dragged up and let go. */
    onThrow: (card: number) => void;
}) {
    const t = useArcadeT();
    const name = useSpanishName();
    const list = useRef<HTMLUListElement>(null);
    const [order, setOrder] = useState<readonly number[]>(() => sorted(hand, "suit"));
    const cards = arranged(order, hand);
    const start = useRef<{ x: number; y: number } | null>(null);
    const dragged = useRef(false);
    const [drag, setDrag] = useState<{ card: number; x: number; y: number } | null>(null);
    const at = chosen === null ? -1 : cards.indexOf(chosen);

    /** The place among the others whose middle is nearest to `x`. */
    const placeAt = (card: number, x: number) =>
        [...(list.current?.children ?? [])].filter((item, index) => {
            const box = item.getBoundingClientRect();
            return cards[index] !== card && box.left + box.width / 2 < x;
        }).length;
    const end = () => {
        start.current = null;
        setDrag(null);
    };

    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-1">
            <ul
                ref={list}
                aria-label={t("party.spanish.yourHand", { count: cards.length })}
                className="flex w-full min-w-0 flex-wrap items-end justify-center gap-1 pt-4"
            >
                {cards.map((card, index) => (
                    <li key={card} className="kit-deal shrink-0" style={{ width: CARD_WIDTH }}>
                        <button
                            type="button"
                            data-quiet
                            data-cursor={index === 0 ? true : undefined}
                            data-target={`card-${card}`}
                            aria-label={name(card)}
                            title={name(card)}
                            aria-pressed={chosen === card}
                            className={cn(
                                "block w-full cursor-grab rounded-lg transition-transform",
                                chosen === card && "-translate-y-3 ring-2 ring-primary"
                            )}
                            style={{
                                touchAction: "none",
                                ...(drag?.card === card
                                    ? { transform: `translate(${drag.x}px, ${drag.y}px)` }
                                    : {})
                            }}
                            onPointerDown={(event) => {
                                dragged.current = false;
                                start.current = { x: event.clientX, y: event.clientY };
                                event.currentTarget.setPointerCapture?.(event.pointerId);
                            }}
                            onPointerMove={(event) => {
                                const from = start.current;
                                if (!from) return;
                                const x = event.clientX - from.x;
                                const y = event.clientY - from.y;
                                if (Math.hypot(x, y) > 8) setDrag({ card, x, y });
                            }}
                            onPointerUp={(event) => {
                                const from = start.current;
                                const held = drag;
                                end();
                                if (!from || !held) return;
                                dragged.current = true;
                                const up = from.y - event.clientY;
                                if (up >= THROW_PX && up > Math.abs(event.clientX - from.x))
                                    return onThrow(card);
                                setOrder(moved(cards, card, placeAt(card, event.clientX)));
                            }}
                            onPointerCancel={end}
                            onClick={() => {
                                // The click that ends a drag has already moved it
                                if (dragged.current) dragged.current = false;
                                else onChoose(chosen === card ? null : card);
                            }}
                        >
                            <SpanishFace card={card} />
                        </button>
                    </li>
                ))}
            </ul>
            <div className="flex max-w-full flex-wrap items-center justify-center gap-1">
                <Button
                    variant="ghost"
                    size="sm"
                    data-action="sort-suit"
                    onClick={() => setOrder(sorted(hand, "suit"))}
                >
                    {t("party.chinchon.sortSuit")}
                </Button>
                <Button
                    variant="ghost"
                    size="sm"
                    data-action="sort-rank"
                    onClick={() => setOrder(sorted(hand, "rank"))}
                >
                    {t("party.chinchon.sortRank")}
                </Button>
                {chosen !== null &&
                    at >= 0 &&
                    ([-1, 1] as const).map((step) => {
                        const label = t(
                            step < 0 ? "party.chinchon.moveLeft" : "party.chinchon.moveRight"
                        );
                        const Icon = step < 0 ? ChevronLeft : ChevronRight;
                        return (
                            <Button
                                key={step}
                                variant="ghost"
                                size="sm"
                                aria-label={label}
                                title={label}
                                onClick={() => setOrder(moved(cards, chosen, at + step))}
                            >
                                <Icon className="h-4 w-4" aria-hidden />
                            </Button>
                        );
                    })}
            </div>
        </div>
    );
}
