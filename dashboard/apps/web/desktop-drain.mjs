/**
 * Which remote desktop gateway worker takes a new connection, and when an
 * older one may stop.
 *
 * The gateway is meant to outlive the web container: a supervisor that never
 * restarts on an update keeps the listening socket and hands each connection
 * to a worker. When the gateway's code changes, a new worker starts beside the
 * old one; new sessions go to the new worker, and the old one keeps the
 * sessions it already carries until they end on their own or the drain limit
 * runs out. This file is only that policy, pure, so it can be asserted in a
 * test; nothing here starts or stops a process.
 *
 * A worker is `{ id, startedAt, readyAt, sessions }`: `readyAt` is null until
 * it said it can serve, `sessions` the live sessions it carries.
 */

import { positiveInt } from "./terminal-sessions.mjs";

/** A remote desktop is a working day, not a page view: eight hours. */
export const DEFAULT_DRAIN_LIMIT_MINUTES = 8 * 60;

/**
 * The drain limit in milliseconds. The default lives here because an existing
 * install never gets a new variable; a bad value falls back to it.
 * @param {string|undefined} minutes - `POLARIS_DESKTOP_DRAIN_MINUTES`
 */
export function drainLimitMs(minutes) {
    return positiveInt(minutes, DEFAULT_DRAIN_LIMIT_MINUTES) * 60_000;
}

/**
 * The worker new connections go to: the newest one that is ready. A worker
 * still starting never takes one, so a broken new build leaves the old worker
 * serving instead of refusing everybody.
 * @returns {string|null}
 */
export function currentWorker(workers) {
    let best = null;
    for (const w of workers) {
        if (w.readyAt == null) continue;
        if (!best || w.startedAt > best.startedAt) best = w;
    }
    return best ? best.id : null;
}

/**
 * When `worker` stopped taking new connections: the moment the first newer
 * worker became ready, or null while it is still the current one.
 */
export function supersededAt(worker, workers) {
    let at = null;
    for (const w of workers) {
        if (w.readyAt == null || w.startedAt <= worker.startedAt) continue;
        if (at == null || w.readyAt < at) at = w.readyAt;
    }
    return at;
}

/**
 * The workers that may stop now: superseded ones that carry no session, or
 * that have been draining longer than the limit. The current worker is never
 * retired, and neither is one that has not been superseded.
 * @param {Array<object>} workers
 * @param {number} now
 * @param {number} limitMs - from `drainLimitMs`
 * @returns {string[]}
 */
export function workersToRetire(workers, now, limitMs) {
    const current = currentWorker(workers);
    const out = [];
    for (const w of workers) {
        if (w.id === current) continue;
        const since = supersededAt(w, workers);
        if (since == null) continue;
        if (w.sessions <= 0 || now - since >= limitMs) out.push(w.id);
    }
    return out;
}
