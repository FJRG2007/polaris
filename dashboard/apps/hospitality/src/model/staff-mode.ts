/**
 * Who is serving on a shared handheld or till, as the venue sets it:
 *
 * - none (default): the device takes orders under its own name. Fastest.
 * - tap: whoever picks it up taps their name; after each Send it asks again.
 * - pin: the same, and the person types their PIN.
 * - shift: a person signs in once (with their PIN when they have one) and the
 *   device stays theirs until they sign out or someone else takes over.
 *
 * Pure: the device screen and the server read the same rules.
 */

import { z } from "zod";

export const STAFF_MODES = ["none", "tap", "pin", "shift"] as const;
export type StaffMode = (typeof STAFF_MODES)[number];

/** A stored mode read total: anything unknown is the default. */
export function readStaffMode(raw: unknown): StaffMode {
    return (STAFF_MODES as readonly unknown[]).includes(raw) ? (raw as StaffMode) : "none";
}

/** Whether taking over the device asks this person for their PIN. */
export function asksPin(mode: StaffMode, hasPin: boolean): boolean {
    return mode === "pin" || (mode === "shift" && hasPin);
}

/** Whether the device asks who is next once an order has been sent. */
export function asksAfterSend(mode: StaffMode): boolean {
    return mode === "tap" || mode === "pin";
}

/** Whether the service screen waits for someone to say who they are. */
export function asksWho(mode: StaffMode): boolean {
    return mode !== "none";
}

/** Fired by the order screen once a round has reached the server, nothing left queued. */
export const ORDER_SENT_EVENT = "hospitality:order-sent";

export const takeOverInput = z.object({
    staffId: z.string().uuid(),
    pin: z.string().trim().regex(/^\d{4,8}$/).optional()
});
export type TakeOverInput = z.infer<typeof takeOverInput>;
