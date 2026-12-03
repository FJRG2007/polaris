/**
 * The other half of `lib/instance-handoff`: a tab that moved here from another
 * address of this Polaris posts the ticket it was given there, and gets a session
 * cookie for this address in exchange, then lands on the page it was on.
 *
 * Refused - always as a plain redirect to the sign-in page, saying nothing about
 * why - when the ticket is not one this instance minted for this address, is out
 * of date or already used, or the session that asked for it has ended. A form
 * posted from a page that is not one of this Polaris's own addresses is refused
 * too, so another site cannot sign a visitor into somebody else's account here.
 * So is a ticket presented by another browser than the one whose session asked
 * for it: a ticket carries a session across addresses, never across devices.
 *
 * The session this creates is the same person on the same browser, so it is
 * recorded as a move from that session and marked as a continuation
 * (`lib/handoff-continuation`), which keeps the session guard from announcing it
 * as a new sign-in.
 */

import { prisma } from "@polaris/db";
import { auth } from "@/lib/auth";
import { NextResponse } from "next/server";
import { setOwnedResponseCookie, stemmedHeaders, transportOf } from "@/lib/host-cookies";
import {
    describeDevice,
    originUserAgent,
    originUserAgentBrands,
    originUserAgentPlatform,
    parseSecondFactor
} from "@polaris/core";
import { noteMovedSignIn, signInWithConnection } from "@polaris/auth";
import { requestOrigin } from "@/lib/domain-service";
import { ensureInstanceIdentity, instanceAddresses } from "@/lib/instance-identity";
import { markContinuation } from "@/lib/handoff-continuation";
import { handoffKey, landingPath, readTicket, sameBrowser, TICKET_MAX } from "@/lib/instance-handoff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The sealed sign-in's provider field; the session's own record is written by
 *  `recordMove`, since a move is not a linked account. */
const PROVIDER = "instance-handoff";
/** Sent by the desktop app with its own signed-in move (`signedInLoad`). */
const APP_HEADER = "x-polaris-handoff";

function landOn(origin: string, path: string): NextResponse {
    return NextResponse.redirect(new URL(path, origin), 303);
}

/** Consume the nonce once, atomically: the unique key makes a second use fail. */
async function consume(nonce: string, expiresAt: number): Promise<boolean> {
    try {
        await prisma.rateLimitCounter.create({
            data: { key: `handoff:${nonce}`, count: 1, windowStart: new Date(), expiresAt: new Date(expiresAt) }
        });
        return true;
    } catch {
        return false;
    }
}

/** What the session that asked for the ticket is: its browser and how it signed in. */
interface Asker {
    readonly secondFactor: string | null;
    readonly userAgent: string | null;
    readonly userAgentBrands: string | null;
    readonly userAgentPlatform: string | null;
    readonly deviceName: string | null;
}

/** The asking session's own row; null when it has none, undefined when it could
 *  not be read - which is refused, since the browser could then not be compared. */
async function readAsker(sessionId: string): Promise<Asker | null | undefined> {
    return prisma.sessionState
        .findUnique({
            where: { sessionId },
            select: {
                secondFactor: true,
                userAgent: true,
                userAgentBrands: true,
                userAgentPlatform: true,
                deviceName: true
            }
        })
        .catch(() => undefined);
}

/**
 * Write down where the new session came from: the session that asked for the
 * ticket, as the device it is, and the second factor it answered. Without this
 * the move reads as "Sign-in not recorded" on Account > Sessions - a session out
 * of nowhere, on the screen people open when they think somebody else is in.
 */
async function recordMove(userId: string, fromSessionId: string, from: Asker | null): Promise<void> {
    const kind = describeDevice(from?.userAgent, from?.userAgentBrands, from?.userAgentPlatform);
    await noteMovedSignIn(userId, {
        from: { sessionId: fromSessionId, device: from?.deviceName ? `${kind} - ${from.deviceName}` : kind },
        secondFactor: parseSecondFactor(from?.secondFactor)
    });
}

export async function POST(request: Request): Promise<Response> {
    const here = requestOrigin(request);
    let form: FormData;
    try {
        form = await request.formData();
    } catch {
        return landOn(here, "/oauth/login");
    }
    const target = landingPath(form.get("to"));
    const ticket = form.get("ticket");
    if (typeof ticket !== "string" || ticket.length > TICKET_MAX) return landOn(here, "/oauth/login");

    const addresses = await instanceAddresses();
    // A form from a page names that page's origin, which must be this Polaris. The
    // desktop app's own load names none (or "null"), and says so with a header no
    // web page can add to a form post, so a sandboxed frame cannot pass for it.
    const from = request.headers.get("origin");
    const fromApp = request.headers.get(APP_HEADER) === "1" && (from === null || from === "null");
    if (!fromApp && (from === null || !addresses.includes(from))) return landOn(here, "/oauth/login");

    const identity = await ensureInstanceIdentity();
    if (!identity) return landOn(here, "/oauth/login");
    const grant = readTicket(handoffKey(identity.privateKey), ticket, here);
    if (!grant) return landOn(here, "/oauth/login");

    const asker = await prisma.session.findUnique({
        where: { id: grant.sessionId },
        select: { userId: true, expiresAt: true }
    });
    if (!asker || asker.userId !== grant.userId || asker.expiresAt.getTime() <= Date.now()) {
        return landOn(here, "/oauth/login");
    }
    if (!(await consume(grant.nonce, grant.expiresAt))) return landOn(here, "/oauth/login");
    // Spent before the browser is compared, so a ticket tried from the wrong
    // device is dead for every device after it.
    const askerState = await readAsker(grant.sessionId);
    const presented = {
        userAgent: originUserAgent(request.headers) ?? null,
        userAgentBrands: originUserAgentBrands(request.headers) ?? null,
        userAgentPlatform: originUserAgentPlatform(request.headers) ?? null
    };
    if (askerState === undefined || !sameBrowser(askerState, presented)) return landOn(here, "/oauth/login");

    try {
        // No second-factor challenge: the session that asked already passed it.
        const issued = await signInWithConnection(
            auth,
            { userId: grant.userId, provider: PROVIDER, challenge: false },
            stemmedHeaders(request.headers)
        );
        // A record that could not be written costs a label; it never costs the move.
        await recordMove(grant.userId, grant.sessionId, askerState).catch((error: unknown) =>
            console.error("[instance-handoff] move not recorded", error)
        );
        if (issued.sessionId) await markContinuation(issued.sessionId);
        const response = landOn(here, target);
        for (const cookie of issued.cookies)
            setOwnedResponseCookie(response, transportOf(request), cookie.name, cookie.value, cookie.options);
        return response;
    } catch (caught) {
        console.error("[instance-handoff] redeem failed", caught);
        return landOn(here, "/oauth/login");
    }
}
