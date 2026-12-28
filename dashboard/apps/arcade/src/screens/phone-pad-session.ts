/**
 * How the phone controller's session survives: which pad this tab holds, so a
 * reload joins it again, and how long to wait before each try at coming back.
 */

/** The waits before each try at taking a lost pad back; past the last it gives up. */
export const RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000, 15_000] as const;

/** The wait before try `attempt` (0 is the first), or null when there are no more. */
export function reconnectDelay(attempt: number): number | null {
    return RECONNECT_DELAYS_MS[attempt] ?? null;
}

const KEY = "polaris.arcade.pad";

export function rememberPad(id: string | null): void {
    try {
        if (id) window.sessionStorage.setItem(KEY, id);
        else window.sessionStorage.removeItem(KEY);
    } catch {
        // No storage (private mode): a reload asks for the game again
    }
}

export function rememberedPad(): string | null {
    try {
        const id = window.sessionStorage.getItem(KEY);
        return id && /^[0-9a-f]{32}$/.test(id) ? id : null;
    } catch {
        return null;
    }
}
