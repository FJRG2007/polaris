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

/** Whether this request's Polaris Desktop claim names a device the account
 *  already has a session on, and has not blocked. */
async function knownDesktop(userId: string): Promise<boolean> {
    const key = deviceKeyFor(userId, (await requestDeviceClaim()).id);
    if (!key || (await isDeviceBlocked(userId, key))) return false;
    const seen = await prisma.sessionState.findFirst({
        where: { userId, deviceKey: key, session: { expiresAt: { gt: new Date() } } },
        select: { sessionId: true }
    });
    return seen !== null;
}

/** Whether the request comes from a device the account already trusts. False on
 *  any failure: an unanswered question never widens access. */
export async function requestFromTrustedDevice(userId: string): Promise<boolean> {
    try {
        return (await holdsRememberedPass(userId)) || (await knownDesktop(userId));
    } catch (error) {
        console.error("polaris: could not check whether the device is trusted:", error);
        return false;
    }
}
