/**
 * POST /api/desktop/sign-in: Polaris Desktop trading the one-time code its
 * browser sign-in handed back (`/oauth/desktop`) for a session of its own.
 *
 * Posted by the app's own window, never by a page: the app's load carries a
 * header no form can add and names no origin, so a page cannot sign a browser
 * into an account by posting somebody's code to it. The code is spent on the
 * first attempt (`redeemDesktopCode`), and the browser session that approved it
 * must still be signed in.
 *
 * The new session signs in the way the approving session did: it is the same
 * person finishing on this computer what they proved in the browser a moment
 * ago, so a passkey proved there meets an instance that requires one here.
 */

import { auth } from "@/lib/auth";
import { prisma } from "@polaris/db";
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/request-context";
import { rateLimit } from "@/lib/rate-limit-service";
import { requestOrigin } from "@/lib/domain-service";
import { redeemDesktopCode } from "@/lib/desktop-sign-in";
import { sessionDevice } from "@/lib/session-device";
import {
    noteSignIn,
    noteSignInAuthorizer,
    signInWithConnection,
    SSO_REQUIRED_CODE
} from "@polaris/auth";
import { parseSecondFactor, parseSignInMethod } from "@polaris/core";
import { setOwnedResponseCookie, stemmedHeaders, transportOf } from "@/lib/host-cookies";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The sealed sign-in's provider field; the session's own record is written below. */
const PROVIDER = "desktop-sign-in";
/** Sent by the desktop app with its own load (`desktopSignInLoad`). */
const APP_HEADER = "x-polaris-desktop-sign-in";
const ATTEMPTS = 20;
const WINDOW_MS = 60_000;

function landOn(origin: string, path: string): NextResponse {
    return NextResponse.redirect(new URL(path, origin), 303);
}

/** Whether a sign-in was refused because the account must use its identity provider. */
function ssoRequired(caught: unknown): boolean {
    const body = (caught as { body?: { code?: unknown } } | null)?.body;
    return body?.code === SSO_REQUIRED_CODE;
}

export async function POST(request: Request): Promise<Response> {
    const here = requestOrigin(request);
    const refused = landOn(here, "/oauth/login?desktop=1");
    const from = request.headers.get("origin");
    if (request.headers.get(APP_HEADER) !== "1" || (from !== null && from !== "null"))
        return refused;

    const ip = (await clientIp()) ?? "unknown";
    if (!(await rateLimit(`desktop-sign-in:${ip}`, ATTEMPTS, WINDOW_MS)).ok)
        return landOn(here, "/oauth/login?desktopBusy=1");

    let form: FormData;
    try {
        form = await request.formData();
    } catch {
        return refused;
    }
    const grant = await redeemDesktopCode(form.get("code"), form.get("verifier"));
    if (!grant) return refused;

    const approver = await prisma.sessionState.findFirst({
        where: {
            sessionId: grant.approvedBySessionId,
            userId: grant.userId,
            approval: "approved",
            stepUp: null,
            session: { expiresAt: { gt: new Date() } }
        },
        select: {
            signInMethod: true,
            secondFactor: true,
            userAgent: true,
            userAgentBrands: true,
            userAgentPlatform: true,
            session: { select: { userAgent: true } }
        }
    });
    if (!approver) return landOn(here, "/oauth/login?desktopSignedOut=1");
    const method = parseSignInMethod(approver.signInMethod);

    try {
        // No second-factor challenge: the browser session that approved this
        // already answered every one its account and this Polaris ask for.
        const issued = await signInWithConnection(
            auth,
            {
                userId: grant.userId,
                provider: PROVIDER,
                challenge: false,
                identityProviderProven: method === "sso"
            },
            stemmedHeaders(request.headers)
        );
        if (!issued.sessionId) return refused;
        await noteSignIn(
            grant.userId,
            { method, secondFactor: parseSecondFactor(approver.secondFactor) },
            issued.sessionId
        );
        // A scanned-code sign-in counts as a key sign-in only through the
        // session that let it in, so the approving browser is named as that.
        if (method === "qr-code") {
            await noteSignInAuthorizer(grant.userId, {
                sessionId: grant.approvedBySessionId,
                device: sessionDevice({ userAgent: approver.session.userAgent, state: approver })
            });
        }
        const response = landOn(here, "/");
        for (const cookie of issued.cookies)
            setOwnedResponseCookie(
                response,
                transportOf(request),
                cookie.name,
                cookie.value,
                cookie.options
            );
        return response;
    } catch (caught) {
        if (ssoRequired(caught)) return landOn(here, "/oauth/login?desktopSso=1");
        console.error("[desktop-sign-in] exchange failed", caught);
        return refused;
    }
}
