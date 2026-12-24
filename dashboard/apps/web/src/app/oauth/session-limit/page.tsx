/**
 * Over the signed-in cap (/oauth/session-limit). The sign-in worked, and the
 * account already holds as many sessions as it may: the person picks one to end,
 * and this one takes its place. Nothing is ended for them, so whoever owns the
 * account is never signed out of a device by somebody else's sign-in.
 *
 * Asks the guard itself whether the cap is still the one thing holding this
 * session (lib/session-seat-gate), so it never disagrees with the gate.
 */

import { redirect } from "next/navigation";
import { SessionLimitView } from "./session-limit-view";
import { SESSION_LIMIT_PATH } from "@/lib/session-limits";
import { returnTarget } from "@/lib/safe-redirect";
import { heldAt, limitsOf, signedInSessions } from "@/lib/session-seat-gate";

export const dynamic = "force-dynamic";

export default async function SessionLimitPage({
    searchParams
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const back = returnTarget((await searchParams).redirect);
    const gate = await heldAt(SESSION_LIMIT_PATH, true, back);
    if (!gate.held) redirect(gate.redirect);
    const [limits, sessions] = await Promise.all([
        limitsOf(gate.session),
        signedInSessions(gate.session.id, gate.session.sessionId)
    ]);
    return <SessionLimitView cap={limits.maxSignedIn ?? sessions.length} sessions={sessions} />;
}
