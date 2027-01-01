/**
 * Which run, if any, the current work is being done on behalf of - so a device
 * it moves passes its depth on to whatever that change fires.
 *
 * Async context follows every timer armed inside it. A loop that outlives the
 * command (the coordinator's next read, the engine's drain) is armed with
 * `causeContext.exit`, or every later change - a press at the wall included -
 * is read as that run's own doing: deeper each time until it is refused as a
 * loop, or ignored by the mirror that moved the device (BUG-0511).
 *
 * Server-only.
 */

import { AsyncLocalStorage } from "node:async_hooks";

export const causeContext = new AsyncLocalStorage<{
    readonly depth: number;
    /** The automation whose step moved the device, and whether that step was a
     *  mirror: a mirror never answers the change it just made. */
    readonly origin?: string;
    readonly mirror?: boolean;
}>();
