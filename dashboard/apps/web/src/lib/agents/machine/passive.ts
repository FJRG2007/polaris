/**
 * Whether the work running now is a screen reading on a timer, which is not
 * using a machine: a paused one is left asleep rather than resumed to answer it.
 */

import { AsyncLocalStorage } from "node:async_hooks";

const passive = new AsyncLocalStorage<true>();

export function passively<T>(work: () => T): T {
    return passive.run(true, work);
}

export function isPassive(): boolean {
    return passive.getStore() === true;
}

/** Thrown to a timed read that would have needed a paused machine. */
export class MachinePaused extends Error {
    constructor() {
        super("That session's machine is paused.");
        this.name = "MachinePaused";
    }
}
