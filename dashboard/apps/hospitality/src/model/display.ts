/**
 * The customer-facing screen beside a till: what it shows is decided here, from
 * the check the till is charging and the time, so the screen and the tests
 * agree. Numbered screens let a venue with two tills give each its own.
 */

import { z } from "zod";

const id = z.string().uuid();

/** Screens a venue may number; "off" on a till is the absence of one. */
export const DISPLAY_SCREENS = [1, 2, 3, 4] as const;
const screen = z.number().int().min(1).max(DISPLAY_SCREENS.length);

/** The till is asking for `amount` of this check now (it changes with a split or a tip). */
export const displayShowInput = z.object({ venueId: id, screen, orderId: id, amount: z.number().int().min(0).max(100_000_000) });
/** The till closed its pay dialog on this check; a check that was paid keeps its thank-you. */
export const displayClearInput = z.object({ venueId: id, screen, orderId: id });
/** The screen's load: the signed-in person's venue, or the device's. */
export const displayReadInput = z.object({ venueId: id.nullable(), screen });

/** How long the thank-you, the change and the receipt QR stay up after the check is paid. */
export const THANKS_MS = 3 * 60_000;

export type DisplayState = "idle" | "paying" | "paid";

/** What a screen shows for the check on it: being paid, just paid, or nothing. */
export function displayState(order: { status: string; closedAt: Date | null } | null, now = Date.now()): DisplayState {
    if (!order) return "idle";
    if (order.status === "open" || order.status === "billed") return "paying";
    if (order.status === "paid" && order.closedAt && now - order.closedAt.getTime() < THANKS_MS) return "paid";
    return "idle";
}

export interface DisplayLine {
    readonly quantity: number;
    readonly name: string;
    readonly total: number;
}

export type DisplayView =
    | { readonly state: "idle"; readonly venueName: string }
    | {
          readonly state: "paying";
          readonly venueName: string;
          readonly currency: string;
          readonly lines: readonly DisplayLine[];
          readonly total: number;
          readonly paid: number;
          /** What the till is charging now: the rest, a share, or items, with any tip. */
          readonly amount: number;
      }
    | {
          readonly state: "paid";
          readonly venueName: string;
          readonly currency: string;
          /** Paid in all, tips included. */
          readonly total: number;
          readonly change: number;
          /** The receipt's address for the QR, null when it could not be made. */
          readonly link: string | null;
          /** When the thank-you leaves, so the screen goes back to idle on its own. */
          readonly until: string;
      };

/** The till's screen number, as kept on the device: a number, or null for none. */
export function readScreen(kept: string | null): number | null {
    if (kept === "off") return null;
    const n = Number(kept ?? "1");
    return (DISPLAY_SCREENS as readonly number[]).includes(n) ? n : 1;
}
