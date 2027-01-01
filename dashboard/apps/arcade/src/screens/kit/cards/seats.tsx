"use client";

/**
 * The other players round a card table, each one's cards face down. The viewer
 * sits at the bottom, so `seats` come in the order play goes after them: up the
 * left side, along the top and down the right. On a phone they are one row over
 * the table.
 */

import { cn } from "@polaris/ui";
import { Avatar } from "../player-header";

export interface TableSeat {
    readonly id: string;
    readonly name: string;
    readonly color: string;
    readonly cards: number;
    /** What a screen reader says the count is. */
    readonly countLabel: string;
    readonly turn: boolean;
    /** Such as the points so far. */
    readonly note?: string;
    /** Something to notice, such as being down to one card. */
    readonly flag?: string;
}

/** The most backs a fan shows: the number says the rest. */
const FAN = 8;

const ARC = "contents sm:flex sm:min-w-0 sm:items-center sm:justify-center sm:gap-2";

/** How many of `count` seats go up each side and along the top. */
export function seatArcs(count: number): { side: number; top: number } {
    const side = count < 2 ? 0 : count < 6 ? 1 : count < 10 ? 2 : 3;
    return { side, top: count - side * 2 };
}

export function SeatPlate({ seat, back }: { seat: TableSeat; back?: React.ReactNode }) {
    const shown = Math.min(FAN, seat.cards);
    return (
        <div
            aria-current={seat.turn ? "true" : undefined}
            className={cn(
                "flex w-full min-w-0 flex-col items-center gap-1 rounded-xl border-2 bg-muted px-2 py-1.5 text-center transition-transform duration-300",
                seat.turn ? "scale-105 border-primary" : "border-transparent"
            )}
        >
            <div className="flex w-full min-w-0 items-center justify-center gap-1.5">
                <Avatar name={seat.name} color={seat.color} className="h-7 w-7 text-sm" />
                <span className="min-w-0 truncate text-sm font-medium" title={seat.name}>
                    {seat.name}
                </span>
            </div>
            <div className="flex items-center justify-center gap-1.5">
                {back && (
                    <span aria-hidden className="flex h-9 items-center pl-3">
                        {Array.from({ length: shown }, (_, index) => (
                            <span
                                key={index}
                                data-back-card
                                className="kit-deal -ml-3 block w-5"
                                style={{ rotate: `${(index - (shown - 1) / 2) * 6}deg` }}
                            >
                                {back}
                            </span>
                        ))}
                    </span>
                )}
                <span
                    key={seat.cards}
                    aria-hidden
                    className="kit-pop shrink-0 rounded-full bg-foreground px-2 text-sm font-bold tabular-nums text-background"
                >
                    {seat.cards}
                </span>
                <span className="sr-only">{seat.countLabel}</span>
            </div>
            {seat.note && (
                <span className="w-full truncate text-xs text-muted-foreground" title={seat.note}>
                    {seat.note}
                </span>
            )}
            {seat.flag && (
                <span className="kit-pop max-w-full break-words rounded-full bg-primary px-2 text-xs font-semibold text-primary-foreground">
                    {seat.flag}
                </span>
            )}
        </div>
    );
}

export function TableSeats({
    seats,
    back,
    label,
    children
}: {
    seats: readonly TableSeat[];
    back: React.ReactNode;
    label: string;
    /** What lies in the middle of the table. */
    children: React.ReactNode;
}) {
    const { side, top } = seatArcs(seats.length);
    const arcs = [
        {
            at: "left",
            of: seats.slice(0, side),
            className: "sm:col-start-1 sm:row-span-2 sm:row-start-1 sm:flex-col-reverse"
        },
        {
            at: "top",
            of: seats.slice(side, side + top),
            className: "sm:col-start-2 sm:row-start-1 sm:flex-wrap"
        },
        {
            at: "right",
            of: seats.slice(side + top),
            className: "sm:col-start-3 sm:row-span-2 sm:row-start-1 sm:flex-col"
        }
    ];
    return (
        <div className="flex w-full min-w-0 max-w-5xl flex-col items-center gap-3 px-2 sm:grid sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)_minmax(0,9rem)]">
            <div
                role="group"
                aria-label={label}
                className="flex w-full min-w-0 flex-wrap items-stretch justify-center gap-2 sm:contents"
            >
                {arcs.map(
                    (arc) =>
                        arc.of.length > 0 && (
                            <ul key={arc.at} data-arc={arc.at} className={cn(ARC, arc.className)}>
                                {arc.of.map((seat) => (
                                    <li key={seat.id} className="w-28 min-w-0 sm:w-36 sm:max-w-full">
                                        <SeatPlate seat={seat} back={back} />
                                    </li>
                                ))}
                            </ul>
                        )
                )}
            </div>
            <div className="flex w-full min-w-0 flex-wrap items-center justify-center gap-6 rounded-3xl border border-border bg-muted/40 px-3 py-5 sm:col-start-2 sm:row-start-2">
                {children}
            </div>
        </div>
    );
}
