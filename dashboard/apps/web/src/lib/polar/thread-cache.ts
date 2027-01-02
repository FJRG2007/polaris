/**
 * The Code threads this tab has already read, so a session opened again draws
 * at once and the fresh read replaces it. Memory only: nothing of a transcript
 * is written to the device.
 */

const KEPT_MOST = 12;
const kept = new Map<string, unknown>();

export function keptThread<T>(sessionId: string): T | undefined {
    return kept.get(sessionId) as T | undefined;
}

/** Keeps the latest read, dropping the one read longest ago. A thread that is
 *  gone is forgotten. */
export function keepThread(sessionId: string, thread: unknown): void {
    kept.delete(sessionId);
    if (!thread) return;
    kept.set(sessionId, thread);
    if (kept.size > KEPT_MOST) kept.delete(kept.keys().next().value as string);
}

export function forgetThreads(): void {
    kept.clear();
}
