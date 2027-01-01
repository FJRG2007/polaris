/**
 * A check whose address stopped answering is left alone for a while: every
 * call would otherwise wait its whole timeout to learn the same thing. What
 * then happens to the calls is the check's own choice for a failure.
 */

const AFTER_FAILURES = 5;
const PAUSE_MS = 60_000;

const states = new Map<string, { failures: number; until: number }>();

/** Whether the address is to be asked now. After a pause, one call tries. */
export function mayAsk(key: string, now = Date.now()): boolean {
    const state = states.get(key);
    if (!state || state.failures < AFTER_FAILURES) return true;
    if (now < state.until) return false;
    state.until = now + PAUSE_MS;
    return true;
}

export function noteAnswer(key: string, ok: boolean, now = Date.now()): void {
    if (ok) {
        states.delete(key);
        return;
    }
    states.set(key, { failures: (states.get(key)?.failures ?? 0) + 1, until: now + PAUSE_MS });
}

export function forgetBreakers(): void {
    states.clear();
}
