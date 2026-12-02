/**
 * Ask the power route to start, stop, restart or redeploy a server, from a screen
 * that has already shown the change. Answers `{ error }` like the actions it
 * stands in for, so the optimistic helpers read it the same way: a refusal rolls
 * the screen back and says why.
 */

import type { PowerAction } from "../lib/games-power";

export const POWER_PATH = "/api/apps/games/power";

export async function requestPower(
    server: string,
    action: PowerAction,
    /** What to say when the answer carries no sentence of its own. */
    failure: string
): Promise<{ error?: string }> {
    try {
        const response = await fetch(POWER_PATH, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ server, action }),
            cache: "no-store"
        });
        if (response.ok) return {};
        // A 403 is the origin check, whose body is a code rather than a sentence.
        if (response.status === 403) return { error: failure };
        const data = (await response.json().catch(() => null)) as { error?: unknown } | null;
        return { error: typeof data?.error === "string" && data.error ? data.error : failure };
    } catch {
        return { error: failure };
    }
}
