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
        const data = (await response.json().catch(() => null)) as {
            ok?: unknown;
            error?: unknown;
        } | null;
        // Only the route's own yes is a yes: a sign-in page answered after a
        // redirect is a 200 too, and the screen must not settle on it.
        if (response.ok) return data?.ok === true ? {} : { error: failure };
        // A 403 is the origin check, whose body is a code rather than a sentence.
        if (response.status === 403) return { error: failure };
        return { error: typeof data?.error === "string" && data.error ? data.error : failure };
    } catch {
        return { error: failure };
    }
}
