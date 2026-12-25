/**
 * A press that reaches Polaris twice is run once.
 *
 * The plugin gives every press its own id (`idempotency-key`). It can send the
 * same request twice: its address failover gives up on an address that is slow
 * to answer and sends the request to the next one, while the first is still
 * being carried out here. A toggle run twice puts the light back where it was.
 * So the second arrival of an id waits for the first and answers what it
 * answered, as payment APIs treat the same header.
 *
 * Held in this process for a couple of minutes, which is longer than any
 * retry the plugin makes (its press gives up after fifteen seconds). Bounded:
 * the oldest are dropped first.
 *
 * Server-only.
 */

/** How long an id is remembered. */
export const PRESS_HELD_MS = 2 * 60_000;
/** The most ids remembered at once. */
export const PRESS_LIMIT = 10_000;

const ID = /^[A-Za-z0-9_-]{8,100}$/;

/** The id a request carries, or null when it carries none that is usable. */
export function pressId(header: string | null): string | null {
    const id = header?.trim() ?? "";
    return ID.test(id) ? id : null;
}

interface Held {
    readonly at: number;
    readonly result: Promise<unknown>;
}

const REGISTRY = Symbol.for("polaris.deck.press-once");

function held(): Map<string, Held> {
    const holder = globalThis as { [REGISTRY]?: Map<string, Held> };
    holder[REGISTRY] ??= new Map();
    return holder[REGISTRY];
}

/**
 * Run `run` for this press, or answer what its first arrival answered. `scope`
 * keeps one key's ids apart from another's. With no id, it just runs.
 */
export function pressOnce<T>(
    scope: string,
    id: string | null,
    run: () => Promise<T>,
    now: number = Date.now()
): Promise<T> {
    if (!id) return run();
    const presses = held();
    // Insertion order is age order: drop from the front until one is current.
    for (const [key, entry] of presses) {
        if (now - entry.at < PRESS_HELD_MS && presses.size < PRESS_LIMIT) break;
        presses.delete(key);
    }
    const key = `${scope} ${id}`;
    const before = presses.get(key);
    if (before) return before.result as Promise<T>;
    const result = run();
    presses.set(key, { at: now, result });
    return result;
}

/** Forget every press, for tests. */
export function forgetPresses(): void {
    held().clear();
}
