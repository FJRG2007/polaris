/**
 * When a downloaded update may restart the app on its own: only while nobody
 * is looking at it and nothing on it would be lost. Pure, for the tests;
 * `index.ts` reads each signal and asks once a minute.
 *
 * A page that never reports a draft counts as having none, so the page side
 * (`reportBusy` on the bridge) is what keeps unsaved work safe.
 */

export const IDLE_APPLY_MS = 10 * 60_000;

export interface IdleApplyState {
    readonly now: number;
    /** When a window was last visible or focused. */
    readonly lastActiveAt: number;
    readonly idleMs?: number;
    /** A downloaded update is waiting for its restart. */
    readonly ready: boolean;
    readonly call: boolean;
    readonly sharing: boolean;
    readonly remoteDesktop: boolean;
    readonly pushing: boolean;
    /** A page reported an upload or an unsaved draft. */
    readonly pageBusy: boolean;
}

export function safeToApply(state: IdleApplyState): boolean {
    const { now, lastActiveAt, idleMs = IDLE_APPLY_MS } = state;
    if (!state.ready) return false;
    if (state.call || state.sharing || state.remoteDesktop || state.pushing || state.pageBusy) return false;
    return now - lastActiveAt >= idleMs;
}
