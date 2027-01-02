/**
 * A request to a session's preview, which uses its machine: it is resumed if it
 * was paused, and noted as in use so it does not pause while it is browsed.
 */

import { touchMachine, wakeMachine } from "./pause";

/** A page asks for many files at once; the machine is asked about once. */
const CHECK_MS = 2_000;
const TOUCH_MS = 60_000;
const MOST = 2_000;
const seen = new Map<string, { checked: number; touched: number }>();

export async function wakeForVisit(sessionId: string, now = Date.now()): Promise<void> {
    const last = seen.get(sessionId);
    if (last && now - last.checked < CHECK_MS) return;
    const touched = last && now - last.touched < TOUCH_MS ? last.touched : now;
    if (seen.size >= MOST) seen.delete(seen.keys().next().value!);
    seen.set(sessionId, { checked: now, touched });
    await wakeMachine(sessionId);
    if (touched === now) await touchMachine(sessionId, new Date(now));
}
