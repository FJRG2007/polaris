/**
 * The live streams a session holds open, so something that stops a session
 * being served - another device taking its seat under the in-use cap - can end
 * the ones already flowing instead of letting them run until they drop.
 *
 * A stream is checked once, when it opens; after that it feeds whatever it
 * reads for as long as the tab stays open. Ending it here is enough: the
 * browser reconnects, and the reconnect meets the session guard again, which
 * is where the refusal itself lives.
 *
 * In memory, per process, like the other live registries: a stream lives in
 * the process that serves it. Nothing is kept for a session with no stream
 * open - the controller is dropped when the last listener goes.
 */

const open = new Map<string, { controller: AbortController; holders: number }>();

/**
 * A signal that aborts when `cutOffSessions` names this session. Pass the
 * stream's own signal so the registration ends with the stream.
 */
export function sessionCutOffSignal(sessionId: string, until: AbortSignal): AbortSignal {
    let entry = open.get(sessionId);
    if (!entry || entry.controller.signal.aborted) {
        entry = { controller: new AbortController(), holders: 0 };
        open.set(sessionId, entry);
    }
    const held = entry;
    held.holders += 1;
    const release = () => {
        held.holders -= 1;
        if (held.holders <= 0 && open.get(sessionId) === held) open.delete(sessionId);
    };
    if (until.aborted) release();
    else until.addEventListener("abort", release, { once: true });
    return held.controller.signal;
}

/** End every stream these sessions hold open in this process. */
export function cutOffSessions(sessionIds: readonly string[]): void {
    for (const sessionId of sessionIds) {
        const entry = open.get(sessionId);
        if (!entry) continue;
        open.delete(sessionId);
        entry.controller.abort();
    }
}

/** How many sessions hold a stream open here; for tests. */
export function openSessionStreams(): number {
    return open.size;
}
