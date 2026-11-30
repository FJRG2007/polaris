/**
 * Takeaway and counter orders: the number a customer is called by, and what the
 * calling screen shows. Pure, so the board's rules are asserted in a test.
 */

import { SET_STATUS } from "./set-menus";

/** How long a called number stays on the screen when nobody marks it collected. */
export const CALLED_FOR_MS = 30 * 60_000;

/** The counter key of a venue's pickup numbers: they start again at 1 every day. */
export function pickupKey(venueId: string, at: Date): string {
    const day = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
    return `${venueId}:pickup:${day}`;
}

/** The label a numbered order carries everywhere a check is listed ("#12"). */
export function pickupLabel(no: number): string {
    return `#${no}`;
}

export interface PickupRow {
    readonly id: string;
    readonly pickupNo: number;
    readonly readyAt: Date | null;
    /** Lines the kitchen has (sent or ready); an order nothing was sent for is not being prepared. */
    readonly fired: number;
}

export interface CallingNumber {
    readonly orderId: string;
    readonly no: number;
    readonly readyAt: string | null;
}

export interface CallingBoard {
    readonly preparing: CallingNumber[];
    /** Newest call first: the one just called is the one the customer looks for. */
    readonly ready: CallingNumber[];
}

/** Splits the venue's numbered, uncollected orders into preparing and ready. */
export function callingBoard(rows: readonly PickupRow[], now: number): CallingBoard {
    const preparing = rows
        .filter((r) => r.readyAt === null && r.fired > 0)
        .sort((a, b) => a.pickupNo - b.pickupNo)
        .map((r) => ({ orderId: r.id, no: r.pickupNo, readyAt: null }));
    const ready = rows
        .filter((r) => r.readyAt !== null && now - r.readyAt.getTime() < CALLED_FOR_MS)
        .sort((a, b) => b.readyAt!.getTime() - a.readyAt!.getTime() || b.pickupNo - a.pickupNo)
        .map((r) => ({ orderId: r.id, no: r.pickupNo, readyAt: r.readyAt!.toISOString() }));
    return { preparing, ready };
}

/** Whether every line the kitchen got is ready (or already taken from the pass), so the number can be called. */
export function allFiredReady(statuses: readonly string[]): boolean {
    // A set menu's own line never goes to a station: its dishes are what is made.
    const live = statuses.filter((s) => s !== "void" && s !== SET_STATUS);
    return live.length > 0 && live.every((s) => s === "ready" || s === "served");
}
