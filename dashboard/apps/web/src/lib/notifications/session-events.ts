/**
 * Telling somebody their account was signed in to, or signed out of.
 *
 * The two halves of the same question - who is holding this account right now -
 * so they are worded and routed from one place rather than at each of the eight
 * or so points a session can begin or end.
 *
 * A sign-in alert is the one that catches a stolen password, and it only does so
 * if it says where from: a line naming the browser, the address and the country
 * is the difference between an alert somebody can act on and one they dismiss.
 * Sessions ending are reported by the batch that ended them, not one alert per
 * row - signing eleven devices out is one decision and reads as one.
 */

import { notify } from "./dispatch";
import { wordsFor } from "./notice-words";

/** Every one of these points at the screen where sessions can be ended. */
const SESSIONS_HREF = "/account/sessions";

/**
 * The one notice a session's device has on the bell (BUG-0313): its sign-in
 * opens it, and what the device does next - joining the sealed chats, being
 * handed the end-to-end key - rewrites that same notice instead of raising
 * another, so one new device reads as one alert.
 */
export function deviceNoticeKey(sessionId: string): string {
    return `session-device:${sessionId}`;
}

/**
 * Raise the alert for a session that has just become usable. Called where a
 * sign-in completes, and where one waiting for approval is let in - never for a
 * session still sitting at the approval screen, which has its own alert and is
 * not yet holding anything.
 */
export async function notifySessionOpened(input: {
    userId: string;
    origin: string;
    sessionId?: string;
}): Promise<void> {
    const t = await wordsFor(input.userId, "notices");
    await notify({
        userId: input.userId,
        event: "account.session.opened",
        title: t("session.opened"),
        body: input.origin,
        href: SESSIONS_HREF,
        ...(input.sessionId ? { condition: deviceNoticeKey(input.sessionId) } : {})
    });
}

/**
 * A sign-in from a device the account has never used, under a new-device rule.
 * Takes the place of the ordinary "signed in" alert rather than adding to it: one
 * alert per sign-in, and this one says the part worth reading. `held` is a
 * sign-in still waiting on something (approval, a second step, a passkey);
 * `refused` is one the rule turned away.
 */
export async function notifyNewDevice(input: {
    userId: string;
    origin: string;
    sessionId: string;
    outcome: "signed-in" | "held" | "refused";
}): Promise<void> {
    const t = await wordsFor(input.userId, "notices");
    await notify({
        userId: input.userId,
        event: "account.session.opened",
        title: t(
            input.outcome === "held"
                ? "session.newDeviceHeld"
                : input.outcome === "refused"
                  ? "session.newDeviceRefused"
                  : "session.newDevice"
        ),
        body: input.origin,
        href: SESSIONS_HREF,
        actionRequired: input.outcome !== "signed-in",
        condition: deviceNoticeKey(input.sessionId)
    });
}

/**
 * Raise the alert for sessions that have just ended, however many and whatever
 * ended them. `reason` says which, in the recipient's terms: they are reading it
 * to find out whether it was them.
 */
export async function notifySessionsClosed(input: {
    userId: string;
    count: number;
    reason: string;
}): Promise<void> {
    if (input.count <= 0) return;
    const t = await wordsFor(input.userId, "notices");
    await notify({
        userId: input.userId,
        event: "account.session.closed",
        title: t("session.closed", { count: input.count }),
        body: input.reason,
        href: SESSIONS_HREF
    });
}
