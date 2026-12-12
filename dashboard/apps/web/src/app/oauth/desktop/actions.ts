"use server";

/** The Continue of the desktop sign-in page: mint the code and name the link
 *  that hands it to the app. */

import { requireUser } from "@/lib/session";
import { rateLimit } from "@/lib/rate-limit-service";
import { currentOrigin } from "@/lib/mcp/oauth/origin";
import { isChallenge, isState, mintDesktopCode } from "@/lib/desktop-sign-in";

const MINTS = 10;
const WINDOW_MS = 10 * 60_000;

export async function approveDesktopSignInAction(
    challenge: unknown,
    state: unknown
): Promise<{ link: string } | { error: "invalid" | "tooMany" }> {
    // Every gate again: the page was drawn a moment ago, the session may not be
    // what it was.
    const user = await requireUser();
    if (user.viewingAs || !isChallenge(challenge) || !isState(state)) return { error: "invalid" };
    if (!(await rateLimit(`desktop-sign-in-mint:${user.id}`, MINTS, WINDOW_MS)).ok)
        // i18n-ignore - a key the view translates, not words
        return { error: "tooMany" };
    const code = await mintDesktopCode({ userId: user.id, sessionId: user.sessionId, challenge });
    const link = new URL("polaris://signin");
    link.searchParams.set("server", await currentOrigin());
    link.searchParams.set("code", code);
    link.searchParams.set("state", state);
    return { link: link.toString() };
}
