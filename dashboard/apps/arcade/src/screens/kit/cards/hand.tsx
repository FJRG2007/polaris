"use client";

/**
 * A hand of cards, fanned and overlapping, scrolling sideways when it outgrows
 * the screen. A card is a button, so a keyboard, a gamepad and a TV remote walk
 * along it; a tap, or a drag upwards, plays it. What is on a card is the
 * game's: this only holds and hands them out.
 */

import { cn } from "@polaris/ui";
import { useRef, useState } from "react";

/** How far up a card is dragged to count as played. */
export const THROW_PX = 48;

export interface HandCard {
    readonly id: number;
    /** What a screen reader says it is. */
    readonly label: string;
    readonly face: React.ReactNode;
    readonly playable: boolean;
    /** Picked, and waiting for the rest of its move. */
    readonly chosen?: boolean;
}

/** The width of one card, shared by the hand and the piles. */
export const CARD_WIDTH = "clamp(3.5rem, 15vw, 5.5rem)";

/** The wait between two cards arriving together, and the most of them. */
const DEAL_STEP_MS = 90;
const DEAL_STEPS = 8;

/** When each card flies in: those that arrive together follow one another, and
 *  a card keeps its wait, so drawing the screen again does not restart it. */
function useArrivals(cards: readonly HandCard[]) {
    const waits = useRef(new Map<number, number>());
    const held = new Set(cards.map((card) => card.id));
    for (const id of waits.current.keys()) if (!held.has(id)) waits.current.delete(id);
    let next = 0;
    for (const { id } of cards)
        if (!waits.current.has(id))
            waits.current.set(id, Math.min(next++, DEAL_STEPS) * DEAL_STEP_MS);
    return waits.current;
}

/** How much of a card the next one covers: more, the more there are. */
const cover = (count: number) => (count <= 7 ? 0.25 : count <= 12 ? 0.45 : 0.6);

function Card({
    card,
    style,
    cursor,
    onPlay
}: {
    card: HandCard;
    style: React.CSSProperties;
    cursor: boolean;
    onPlay: (id: number) => void;
}) {
    const start = useRef<number | null>(null);
    const thrown = useRef(false);
    const [lift, setLift] = useState(0);
    const drop = () => {
        start.current = null;
        setLift(0);
    };
    return (
        <li className="kit-deal relative shrink-0 first:!ml-0 focus-within:z-10 hover:z-10" style={style}>
            <button
                type="button"
                data-quiet
                data-cursor={cursor ? true : undefined}
                data-target={`card-${card.id}`}
                aria-label={card.label}
                title={card.label}
                aria-disabled={!card.playable}
                aria-pressed={card.chosen}
                className={cn(
                    "block w-full rounded-lg transition-transform",
                    card.playable ? "-translate-y-2 cursor-pointer hover:-translate-y-4" : "brightness-75"
                )}
                // Sideways still scrolls the hand; upwards is the card's
                style={{ touchAction: "pan-x", ...(lift ? { transform: `translateY(${-lift}px)` } : {}) }}
                onPointerDown={(event) => {
                    thrown.current = false;
                    if (!card.playable) return;
                    start.current = event.clientY;
                    event.currentTarget.setPointerCapture?.(event.pointerId);
                }}
                onPointerMove={(event) => {
                    if (start.current !== null) setLift(Math.max(0, start.current - event.clientY));
                }}
                onPointerUp={(event) => {
                    const far = start.current !== null && start.current - event.clientY >= THROW_PX;
                    drop();
                    if (!far) return;
                    thrown.current = true;
                    onPlay(card.id);
                }}
                onPointerCancel={drop}
                onClick={() => {
                    // The click that ends a drag has already played it
                    if (thrown.current) thrown.current = false;
                    else if (card.playable) onPlay(card.id);
                }}
            >
                {card.face}
            </button>
        </li>
    );
}

export function Hand({
    cards,
    label,
    onPlay
}: {
    cards: readonly HandCard[];
    label: string;
    onPlay: (id: number) => void;
}) {
    const arrivals = useArrivals(cards);
    const middle = (cards.length - 1) / 2;
    const tilt = Math.min(4, 30 / Math.max(1, cards.length));
    const first = cards.findIndex((card) => card.playable);
    return (
        <div className="w-full min-w-0 max-w-full overflow-x-auto overscroll-x-contain">
            <ul aria-label={label} className="mx-auto flex w-max items-end px-6 pb-4 pt-6">
                {cards.map((card, index) => (
                    <Card
                        key={card.id}
                        card={card}
                        cursor={index === first}
                        onPlay={onPlay}
                        style={{
                            width: CARD_WIDTH,
                            animationDelay: `${arrivals.get(card.id)}ms`,
                            marginLeft: `calc(${CARD_WIDTH} * -${cover(cards.length)})`,
                            rotate: `${(index - middle) * tilt}deg`,
                            translate: `0 ${Math.abs(index - middle) * tilt * 0.6}px`
                        }}
                    />
                ))}
            </ul>
        </div>
    );
}
