/**
 * Who is serving on a shared handheld or till, as the venue sets it:
 *
 * - none (default): the device takes orders under its own name. Fastest.
 * - tap: whoever picks it up taps their name; it stays theirs until it sits
 *   idle for the venue's timeout or someone taps Switch. Asking again after
 *   each Send is the venue's opt-in.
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

/** Whether the device gives its person up on its own: when left idle, or after a send if the venue asks. */
export function signsOutAlone(mode: StaffMode): boolean {
    return mode === "tap" || mode === "pin";
}

/** Whether the device asks who is next once an order has been sent: only when the venue opted in. */
export function asksAfterSend(mode: StaffMode, optIn: boolean): boolean {
    return optIn && signsOutAlone(mode);
}

/** How long a tap or pin device stays with its person untouched, when the venue never set it. */
export const DEFAULT_STAFF_IDLE_SECONDS = 120;
/** The bounds a venue may set; 0 turns the idle sign-out off. */
export const STAFF_IDLE_MIN_SECONDS = 15;
export const STAFF_IDLE_MAX_SECONDS = 3600;

/** A stored idle timeout read total, in seconds: null or anything unusable is the default, 0 is off. */
export function readIdleSeconds(raw: unknown): number {
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) return DEFAULT_STAFF_IDLE_SECONDS;
    if (raw === 0) return 0;
    return Math.min(STAFF_IDLE_MAX_SECONDS, Math.max(STAFF_IDLE_MIN_SECONDS, raw));
}

/** Whether a device last touched at `lastActivity` gives its person up at `now` (both in ms). */
export function idleExpired(lastActivity: number, now: number, idleSeconds: number): boolean {
    return idleSeconds > 0 && now - lastActivity >= idleSeconds * 1000;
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

/** A manager's choice of when a shared device gives its person up. */
export const staffGateInput = z.object({
    venueId: z.string().uuid(),
    idleSeconds: z.number().int().refine((n) => n === 0 || (n >= STAFF_IDLE_MIN_SECONDS && n <= STAFF_IDLE_MAX_SECONDS)),
    askAfterSend: z.boolean()
});
export type StaffGateInput = z.infer<typeof staffGateInput>;
