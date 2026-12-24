import { priorityTurns, type TurnPriority } from "../turns";
import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";

/**
 * One exchange with a server's RCON at a time.
 *
 * The game answers every RCON connection out of one shared buffer: it is emptied
 * before a command runs and read after it, on the connection's own thread, so two
 * commands in flight at once can each come back with the other's answer. Polaris
 * talks to a server from several places at the same moment - the side panel, the
 * players list, an event - and a ground check that read "Test passed" meant for
 * somebody else's command, or a position that was another entity's, turned every
 * place an event looked at into one it could not use. So every command Polaris
 * sends to a server waits for the one before it.
 *
 * Waiting is not first come, first served. Whatever runs inside `inBackground` -
 * every scheduled job, and the loops those jobs start - queues behind anything a
 * person or the assistant asked for, so a bag read opened while a seasonal pass
 * is probing dozens of sites waits for the one turn that is running, not for the
 * whole pass (BUG-0355). Background work is never starved: it gets a turn after
 * a few interactive ones in a row.
 */
const priority = new AsyncLocalStorage<TurnPriority>();

/** Two minutes: far past any one command's own bound (fifteen seconds, thirty for
 *  a batch), so it only ever ends a turn whose work is not coming back. */
const turns = priorityTurns(2 * 60_000);

/** Waits for this server's RCON, at the priority of whoever is asking: interactive
 *  unless the caller is running inside `inBackground`. */
export function inRconTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
    // A turn is started from whichever turn finished before it; bound here, the
    // work and the timers it sets keep the caller's own priority, not that one's.
    return turns(key, AsyncResource.bind(work), priority.getStore() ?? "interactive");
}

/** Runs `work` so that every RCON turn it takes, directly or from a timer it
 *  starts, waits behind interactive ones. */
export function inBackground<T>(work: () => Promise<T>): Promise<T> {
    return priority.run("background", work);
}
