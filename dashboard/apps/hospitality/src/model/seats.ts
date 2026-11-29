/**
 * Splitting a check by seat ("cuentas por comensal"): the guests that have
 * something on the check, and the lines that are one guest's. Shared lines
 * (seat 0) belong to no guest and are paid on their own or added by hand.
 * The amounts come from `itemsDue`, so every seat paid plus the shared lines
 * adds up to the check to the cent.
 */

export interface SeatLine {
    readonly id: string;
    readonly seat: number;
}

/** The seats with at least one line, lowest first; 0 (shared) is never one. */
export function seatsOn(lines: readonly SeatLine[]): number[] {
    return [...new Set(lines.map((l) => l.seat).filter((s) => s > 0))].sort((a, b) => a - b);
}

/** The ids of one seat's lines. */
export function seatLineIds(lines: readonly SeatLine[], seat: number): string[] {
    return lines.filter((l) => l.seat === seat).map((l) => l.id);
}

/** Whether every line of the seat is chosen, so its chip shows pressed. */
export function seatChosen(lines: readonly SeatLine[], seat: number, chosen: ReadonlySet<string>): boolean {
    const ids = seatLineIds(lines, seat);
    return ids.length > 0 && ids.every((id) => chosen.has(id));
}

/** A tap on a seat's chip: the seat's lines become the choice, or come off it when they all were chosen. */
export function toggleSeat(lines: readonly SeatLine[], seat: number, chosen: ReadonlySet<string>): Set<string> {
    const ids = seatLineIds(lines, seat);
    const next = new Set(chosen);
    if (seatChosen(lines, seat, chosen)) for (const id of ids) next.delete(id);
    else for (const id of ids) next.add(id);
    return next;
}
