/**
 * Signing Polaris Desktop in through the system browser.
 *
 * The app's own window cannot always finish a sign-in: a passkey kept by the
 * browser's password manager is out of its reach, and a passkey only answers on
 * the address it was made on, which may not be the one the window is on. So the
 * app hands the sign-in to the default browser and takes back a one-time code,
 * the way a native app signs in with OAuth (RFC 8252, with PKCE from RFC 7636):
 *
 * 1. The app makes a secret verifier and keeps it; the browser is sent only its
 *    SHA-256 (the challenge) and a random state.
 * 2. The person, signed in in the browser and past every gate there, presses
 *    Continue. A code is minted, bound to the challenge, the account and the
 *    browser session that approved it, and handed back on a polaris:// link.
 * 3. The app posts the code with its verifier from its own window, which gets a
 *    session of its own. The code never carries a session, lives two minutes,
 *    and is spent by the first attempt to use it, right verifier or not.
 *
 * Only a hash of the code is stored, so a database read does not hand anybody a
 * usable code.
 */

import { prisma } from "@polaris/db";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** How long a code waits for the app to come back for it. */
export const DESKTOP_CODE_TTL_MS = 2 * 60 * 1000;

/** A base64url SHA-256: what a PKCE S256 challenge is. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
/** The app's state: random, base64url, and short. */
const STATE = /^[A-Za-z0-9_-]{16,128}$/;
/** A verifier as RFC 7636 allows it. */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
/** A code as minted here: 32 random bytes, base64url. */
const CODE = /^[A-Za-z0-9_-]{43}$/;

export function isChallenge(value: unknown): value is string {
    return typeof value === "string" && CHALLENGE.test(value);
}

export function isState(value: unknown): value is string {
    return typeof value === "string" && STATE.test(value);
}

function sha256(value: string): Buffer {
    return createHash("sha256").update(value).digest();
}

/** The S256 challenge of a verifier. */
export function challengeOf(verifier: string): string {
    return sha256(verifier).toString("base64url");
}

/** Whether a verifier answers a challenge, compared in constant time. */
export function verifierMatches(verifier: unknown, challenge: string): boolean {
    if (typeof verifier !== "string" || !VERIFIER.test(verifier)) return false;
    const given = Buffer.from(challengeOf(verifier));
    const expected = Buffer.from(challenge);
    return given.length === expected.length && timingSafeEqual(given, expected);
}

function codeHash(code: string): string {
    return sha256(code).toString("hex");
}

/**
 * Mint the code for a sign-in the person approved in the browser. Expired codes
 * are cleared on the way, so the table only ever holds a few minutes of them.
 */
export async function mintDesktopCode(input: {
    userId: string;
    sessionId: string;
    challenge: string;
    now?: number;
}): Promise<string> {
    const now = input.now ?? Date.now();
    await prisma.desktopSignInGrant
        .deleteMany({ where: { expiresAt: { lt: new Date(now) } } })
        .catch(() => undefined);
    const code = randomBytes(32).toString("base64url");
    await prisma.desktopSignInGrant.create({
        data: {
            codeHash: codeHash(code),
            challenge: input.challenge,
            userId: input.userId,
            approvedBySessionId: input.sessionId,
            expiresAt: new Date(now + DESKTOP_CODE_TTL_MS)
        }
    });
    return code;
}

/** What a spent code stood for. */
export interface DesktopGrant {
    readonly userId: string;
    readonly approvedBySessionId: string;
}

/**
 * Spend a code. The row is deleted before anything is checked, so a code is
 * good for one attempt: a second use, a late one or one with the wrong verifier
 * all find nothing, and the wrong verifier leaves nothing behind to try again.
 */
export async function redeemDesktopCode(
    code: unknown,
    verifier: unknown,
    now: number = Date.now()
): Promise<DesktopGrant | null> {
    if (typeof code !== "string" || !CODE.test(code)) return null;
    const row = await prisma.desktopSignInGrant
        .delete({ where: { codeHash: codeHash(code) } })
        .catch(() => null);
    if (!row) return null;
    if (row.expiresAt.getTime() <= now) return null;
    if (!verifierMatches(verifier, row.challenge)) return null;
    return { userId: row.userId, approvedBySessionId: row.approvedBySessionId };
}
