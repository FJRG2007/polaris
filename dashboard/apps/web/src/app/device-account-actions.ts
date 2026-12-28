"use server";

/**
 * The accounts signed in on this browser: listing them, switching between them,
 * adding one, and signing them out one at a time or all together.
 *
 * None of these run the session guard first, on purpose. They have to work from
 * the screens the guard sends people to - a sign-in held for approval, a locked
 * session, the sign-in page itself - because "switch back to my other account" is
 * exactly what somebody stuck on one of those wants. They cannot widen anything:
 * every account they touch is one this browser already holds a signed cookie for,
 * and the account a switch lands on is guarded on its very next request like any
 * other session.
 *
 * Session tokens never reach the page. It is handed the session's id and the
 * account's name, and the token is looked up again here from the cookies.
 */

import { z } from "zod";
import { auth } from "@/lib/auth";
import { headers } from "next/headers";
import { clearOwnedCookie, setOwnedCookie, stemmedHeaders } from "@/lib/host-cookies";
import { clientIp } from "@/lib/request-context";
import { recordAudit } from "@/lib/audit-service";
import { rateLimit } from "@/lib/rate-limit-service";
import { getTranslations } from "@/lib/i18n/request";
import { noteSignedOut } from "@/lib/session-sign-out";
import { parseCookies } from "better-auth/cookies";
import {
    ENDED_COOKIE,
    ENDED_TTL_MS,
    dismissEndedSession,
    endedCookieDigests,
    endedCookieValue,
    endedDigest,
    presentedDigests,
    recordedDigests
} from "@/lib/ended-sessions";
import {
    MAX_DEVICE_ACCOUNTS,
    deviceAccountRoom,
    enrollDeviceAccount,
    listDeviceAccounts,
    presentedSessionTokens,
    signOutAllDeviceAccounts,
    signOutDeviceAccount,
    staleDeviceCookies,
    switchDeviceAccount,
    type DeviceAccount,
    type IssuedCookie
} from "@polaris/auth";

/** One account on this browser, as a page may see it. */
export interface DeviceAccountView {
    /** The session's id: what the page hands back to switch or sign out. */
    readonly id: string;
    readonly userId: string;
    readonly name: string;
    readonly email: string;
    readonly image: string | null;
    readonly active: boolean;
}

export interface DeviceAccounts {
    readonly accounts: DeviceAccountView[];
    /** How many more this browser can take. */
    readonly room: number;
    /** How many this browser can hold at once. */
    readonly max: number;
}

const sessionIdSchema = z.string().uuid();

/** Switching is cheap and harmless, but not something to do hundreds of times a
 *  minute; the ceiling is far above anybody pressing it by hand. */
const SWITCH_LIMIT = 30;
const SWITCH_WINDOW_MS = 60 * 1000;

function view(account: DeviceAccount): DeviceAccountView {
    return {
        id: account.sessionId,
        userId: account.userId,
        name: account.name,
        email: account.email,
        image: account.image,
        active: account.active
    };
}

/**
 * The request's headers with Polaris's cookies under their stems, the names
 * better-auth reads and writes. These run behind an API route
 * (`api/account/device-accounts/[op]`), which the middleware does not
 * translate: over HTTPS the browser sends `__Host-polaris.session_token...`,
 * and handed that as it came the switcher listed every account while finding
 * none of them active, and refused every switch as "no longer signed in" (the
 * plugin looks a held account up by the stem). Stemming twice changes nothing,
 * so a server action reached through the middleware gets the same headers.
 */
async function requestHeaders(): Promise<Headers> {
    return new Headers(stemmedHeaders(await headers()));
}

// Under the names this request's transport calls for (lib/host-cookies).
async function apply(issued: readonly IssuedCookie[]): Promise<void> {
    for (const cookie of issued) await setOwnedCookie(cookie.name, cookie.value, cookie.options);
}

/**
 * Clear the browser's cookies for sessions that no longer exist.
 *
 * A cookie of a session Polaris ended is the only thing that still says why it
 * ended (lib/ended-sessions), so before it goes its hash is carried over to the
 * ended cookie - otherwise the sign-in page would lose the reason the moment the
 * account switcher tidied up, which is exactly how the account used to vanish
 * from the chooser without a word.
 */
async function dropStale(request: Headers, accounts: readonly DeviceAccount[]): Promise<void> {
    const cookieHeader = request.get("cookie");
    const stale = staleDeviceCookies(
        cookieHeader,
        accounts.map((account) => account.token)
    );
    if (stale.length === 0) return;
    const sessionCookie = (await auth.$context).authCookies.sessionToken.name;
    const lost = stale.flatMap((name) => {
        const value = parseCookies(cookieHeader ?? "").get(name) ?? "";
        return presentedSessionTokens(`${name}=${value}`, sessionCookie).map(endedDigest);
    });
    const kept = await recordedDigests(lost).catch(() => []);
    if (kept.length > 0) {
        const carried = endedCookieDigests(parseCookies(cookieHeader ?? "").get(ENDED_COOKIE));
        await setOwnedCookie(ENDED_COOKIE, endedCookieValue([...kept, ...carried]), {
            path: "/",
            httpOnly: true,
            sameSite: "lax",
            maxAge: Math.floor(ENDED_TTL_MS / 1000)
        });
    }
    await expire(stale);
}

async function expire(names: readonly string[]): Promise<void> {
    for (const name of names) await clearOwnedCookie(name);
}

async function failure(): Promise<{ error: string }> {
    return { error: (await getTranslations("nav"))("account.switcher.failed") };
}

async function broken(): Promise<{ error: string }> {
    return { error: (await getTranslations("nav"))("account.switcher.error") };
}

/** The accounts this browser is signed in to, the active one first. */
export async function deviceAccountsAction(): Promise<DeviceAccounts> {
    const request = await requestHeaders();
    const accounts = await listDeviceAccounts(auth, request);
    await dropStale(request, accounts);
    return {
        accounts: accounts.map(view),
        room: deviceAccountRoom(accounts.length),
        max: MAX_DEVICE_ACCOUNTS
    };
}

/** Act as another account this browser holds. */
export async function switchAccountAction(sessionId: unknown): Promise<{ error?: string }> {
    const parsed = sessionIdSchema.safeParse(sessionId);
    if (!parsed.success) return failure();
    const throttle = await rateLimit(
        `account-switch:${(await clientIp()) ?? "unknown"}`,
        SWITCH_LIMIT,
        SWITCH_WINDOW_MS
    );
    if (!throttle.ok) return { error: (await getTranslations("nav"))("account.switcher.tooFast") };
    const switched = await switchDeviceAccount(auth, await requestHeaders(), parsed.data);
    if (!switched) return failure();
    await apply(switched.cookies);
    await recordAudit({
        actorId: switched.account.userId,
        action: "account.session.switched-to",
        targetType: "session",
        targetId: switched.account.sessionId,
        sessionId: switched.account.sessionId
    });
    return {};
}

/**
 * Get the browser ready to sign in to one more account: the active session is
 * given its own cookie so the sign-in cannot replace it, and the ceiling is
 * checked. Refused once the browser holds as many accounts as it may.
 */
export async function prepareAddAccountAction(): Promise<{ error?: string }> {
    const request = await requestHeaders();
    const accounts = await listDeviceAccounts(auth, request);
    await dropStale(request, accounts);
    if (deviceAccountRoom(accounts.length) === 0) {
        return {
            error: (await getTranslations("nav"))("account.switcher.full", {
                max: MAX_DEVICE_ACCOUNTS
            })
        };
    }
    await apply(await enrollDeviceAccount(auth, request));
    return {};
}

/**
 * Sign one account on this browser out, leaving the others signed in. Without
 * an id, the account the browser is acting as - which hands the browser to the
 * next account it holds, if there is one.
 *
 * The active session may already be gone (ended from another device, or along
 * with the rest of this device's from the sessions page). Then there is nothing
 * to end, only a cookie to clear and the next account to hand over to.
 */
export async function signOutAccountAction(sessionId: unknown = null): Promise<{ error?: string }> {
    const parsed = sessionIdSchema.nullable().safeParse(sessionId);
    if (!parsed.success) return failure();
    const request = await requestHeaders();
    const accounts = await listDeviceAccounts(auth, request);
    const target = parsed.data
        ? accounts.find((account) => account.sessionId === parsed.data)
        : accounts.find((account) => account.active);

    if (!target) {
        if (parsed.data) return failure();
        const next = accounts[0];
        const handed = next ? await switchDeviceAccount(auth, request, next.sessionId) : null;
        if (handed) await apply(handed.cookies);
        else await expire([(await auth.$context).authCookies.sessionToken.name]);
        return {};
    }

    const ended = await signOutDeviceAccount(auth, request, target.sessionId);
    if (!ended) return broken();
    await apply(ended.cookies);
    await noteSignedOut(target.userId, target.sessionId).catch(() => undefined);
    return {};
}

/** Sign every account on this browser out. */
export async function signOutAllAccountsAction(): Promise<{ error?: string }> {
    const ended = await signOutAllDeviceAccounts(auth, await requestHeaders());
    if (!ended) return broken();
    await apply(ended.cookies);
    for (const account of ended.accounts) {
        await noteSignedOut(account.userId, account.sessionId).catch(() => undefined);
    }
    return {};
}

/**
 * Take an account Polaris signed out off the sign-in page's list. Only a record
 * this browser presents the token of can be dismissed, and with it go the
 * cookies that still name that dead session.
 */
export async function dismissEndedAccountAction(sessionId: unknown): Promise<{ error?: string }> {
    const parsed = sessionIdSchema.safeParse(sessionId);
    if (!parsed.success) return failure();
    const request = await requestHeaders();
    const cookieHeader = request.get("cookie");
    const sessionCookie = (await auth.$context).authCookies.sessionToken.name;
    const presented = presentedDigests(cookieHeader, sessionCookie);
    const dismissed = await dismissEndedSession(presented.digests, parsed.data).catch(() => null);
    if (!dismissed) return failure();
    const jar = parseCookies(cookieHeader ?? "");
    const remaining = endedCookieDigests(jar.get(ENDED_COOKIE)).filter((digest) => digest !== dismissed);
    if (remaining.length > 0) {
        await setOwnedCookie(ENDED_COOKIE, endedCookieValue(remaining), {
            path: "/",
            httpOnly: true,
            sameSite: "lax",
            maxAge: Math.floor(ENDED_TTL_MS / 1000)
        });
    } else if (jar.has(ENDED_COOKIE)) {
        await expire([ENDED_COOKIE]);
    }
    // The dead session's own cookies, which name nothing any more.
    const dead = Array.from(jar.entries())
        .filter(([name, value]) =>
            presentedSessionTokens(`${name}=${value}`, sessionCookie).some((token) => endedDigest(token) === dismissed)
        )
        .map(([name]) => name);
    if (dead.length > 0) await expire(dead);
    return {};
}
