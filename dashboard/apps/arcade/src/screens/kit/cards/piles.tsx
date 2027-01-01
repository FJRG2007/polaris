"use client";

/** The two piles of a card table: the one to draw from, face down, and the one
 *  played onto. */

import { cn } from "@polaris/ui";
import { CARD_WIDTH } from "./hand";

export function DrawPile({
    back,
    count,
    label,
    enabled,
    highlight,
    onDraw
}: {
    back: React.ReactNode;
    count: number;
    label: string;
    enabled: boolean;
    /** Cards are waiting to be taken from it. */
    highlight?: boolean;
    onDraw: () => void;
}) {
    return (
        <button
            type="button"
            data-quiet
            data-action="draw"
            data-cursor={enabled ? true : undefined}
            aria-label={label}
            title={label}
            aria-disabled={!enabled}
            onClick={() => {
                if (enabled) onDraw();
            }}
            className={cn(
                "relative shrink-0 rounded-lg",
                enabled ? "kit-lift cursor-pointer" : "brightness-75",
                highlight && "ring-4 ring-primary ring-offset-2 ring-offset-background"
            )}
            style={{ width: CARD_WIDTH, boxShadow: "3px 3px 0 #0b1020, 6px 6px 0 #1e293b" }}
        >
            {back}
            <span
                aria-hidden
                className="absolute -bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-background px-2 text-xs font-semibold tabular-nums"
            >
                {count}
            </span>
        </button>
    );
}

/** How far off square each card under the top one lies. */
const SCATTER = [-14, 9, -5, 0];

export function DiscardPile({
    cards,
    label
}: {
    /** The top one last. */
    cards: readonly { id: number; face: React.ReactNode }[];
    label: string;
}) {
    return (
        <div
            role="img"
            aria-label={label}
            className="relative aspect-[5/7] shrink-0"
            style={{ width: CARD_WIDTH }}
        >
            {cards.map((card, index) => {
                const top = index === cards.length - 1;
                return (
                    <div
                        key={card.id}
                        className={cn("absolute inset-0", top && "kit-pop")}
                        style={{ rotate: `${SCATTER[SCATTER.length - cards.length + index]}deg` }}
                    >
                        {card.face}
                    </div>
                );
            })}
        </div>
    );
}
