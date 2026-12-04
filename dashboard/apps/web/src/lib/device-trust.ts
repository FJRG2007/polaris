/**
 * Whether the request being served comes from a device this account already
 * trusts - the second half of an access rule's "allow on a VPN, on a trusted
 * device". Asked only when such a rule exists.
 *
 * Only proof the server can check counts, never a client's word about itself:
 *
 * - A remembered-browser pass (the "trust this device" choice at two-step
 *   verification): its cookie carries an HMAC under this instance's secret, and
 *   the pass behind it must still be live for this account.
 * - A Polaris Desktop key this account already holds a session for: the claim
 *   is the desktop's own 256-bit machine id, hashed with the account, so it is
 *   only matched by the installation that holds that id. A key the account
 *   blocked is never trusted.
 * - The Polaris phone app's own key: a session the app proved by signing a
 *   challenge with the key its phone's keystore holds (`/api/mobile/session-device`),
 *   while that key is still registered to this account. A header or a
 *   user-agent saying "Polaris Mobile" proves nothing and is never read here.
 *
 * Server-only. Reads the request's own cookies and headers, so it must never be
 * called while judging some other session (the out-of-band re-check).
 */

import { prisma } from "@polaris/db";
import { cookies } from "next/headers";
import { TRUST_DEVICE_COOKIE_NAMES, currentTrustedDevice } from "@polaris/auth";
import { deviceKeyFor, isDeviceBlocked, requestDeviceClaim } from "@/lib/device-sessions/device-key";

/** Whether this browser holds a live remembered-device pass for the account. */
async function holdsRememberedPass(userId: string): Promise<boolean> {
    let held: string | undefined;
    try {
        const jar = await cookies();
        held = TRUST_DEVICE_COOKIE_NAMES.map((name) => jar.get(name)?.value).find(Boolean);
    } catch {
        return false;
    }
    const identifier = currentTrustedDevice(held, userId);
    if (!identifier) return false;
    const pass = await prisma.verification.findFirst({
        where: { identifier, value: userId, expiresAt: { gt: new Date() } },
        select: { id: true }
    });
    return pass !== null;
}

/** The session serving the request, as the session guard knew it before this
 *  request changed anything: `recordedDeviceKey` is the desktop key the session
 *  had on record, read before this request's own claim was written over it. */
export interface TrustSession {
    readonly sessionId: string;
    readonly recordedDeviceKey?: string | null;
}

/**
 * Whether this request's Polaris Desktop claim names a device the account
 * already knows, and has not blocked.
 *
 * With the session's record from before this request, "already" is meant: the
 * claim must be the one this session had on record, or one another live session
 * of the account holds. The guard writes a new claim onto the session before it
 * judges the rules, so counting this session's row as it now stands would let a
 * stolen cookie sent with any made-up claim vouch for itself.
 */
async function knownDesktop(userId: string, session?: TrustSession): Promise<boolean> {
    const key = deviceKeyFor(userId, (await requestDeviceClaim()).id);
    if (!key || (await isDeviceBlocked(userId, key))) return false;
    const strict = session !== undefined && session.recordedDeviceKey !== undefined;
    if (strict && session.recordedDeviceKey === key) return true;
    const seen = await prisma.sessionState.findFirst({
        where: {
            userId,
            deviceKey: key,
            session: { expiresAt: { gt: new Date() } },
            ...(strict ? { sessionId: { not: session.sessionId } } : {})
        },
        select: { sessionId: true }
    });
    return seen !== null;
}

/** Whether this session was proven by the phone app's key, and that key still
 *  belongs to the account. */
async function provenPhone(userId: string, sessionId: string): Promise<boolean> {
    const state = await prisma.sessionState.findUnique({
        where: { sessionId },
        select: { userId: true, mobileKeyId: true }
    });
    if (!state?.mobileKeyId || state.userId !== userId) return false;
    const key = await prisma.mobileDeviceKey.findUnique({ where: { id: state.mobileKeyId }, select: { userId: true } });
    return key?.userId === userId;
}

/**
 * Whether the request comes from a device the account already trusts. False on
 * any failure: an unanswered question never widens access. `session` is the
 * session serving this request, when the caller knows it; without it the phone
 * app's proof cannot be read.
 *
 * The phone's proof can only ever have been recorded by an earlier request the
 * session guard let through: the request that records it passes the guard first.
 */
export async function requestFromTrustedDevice(userId: string, session?: TrustSession): Promise<boolean> {
    try {
        return (
            (await holdsRememberedPass(userId)) ||
            (await knownDesktop(userId, session)) ||
            (session !== undefined && (await provenPhone(userId, session.sessionId)))
        );
    } catch (error) {
        console.error("polaris: could not check whether the device is trusted:", error);
        return false;
    }
}
