/**
 * Checking an authenticator code for an account that has no session yet.
 *
 * better-auth verifies TOTP through an endpoint that resolves the account from a
 * session or from its own sign-in challenge cookie. The vault has neither: a
 * Bitwarden client posts a master password hash and a six-digit code to one
 * endpoint, over an API, with nothing else to go on.
 *
 * So the same check is done here against the same stored secret. The secret is
 * decrypted with better-auth's own function - the encryption is the library's
 * and a second implementation of it would be a second thing to keep in step -
 * and the code itself is plain RFC 6238, computed with node:crypto rather than
 * by reaching into a transitive dependency.
 *
 * The parameters below are not choices; they are what the plugin generates codes
 * with, and a mismatch means an authenticator that never works.
 */

import { prisma } from "@polaris/db";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { loadEnv } from "@polaris/config";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";

/** Seconds a code is good for. */
const PERIOD = 30;
/** Digits in a code. */
const DIGITS = 6;
/**
 * How many steps either side of now are accepted.
 *
 * One, matching the plugin: it covers a phone whose clock is a little out and a
 * person who started typing as the code turned over, and it is the smallest
 * window that does. Widening it multiplies the codes valid at any moment.
 */
const WINDOW = 1;

/** One code, for a given 30-second step. */
function hotp(secret: string, counter: number): string {
    const message = Buffer.alloc(8);
    message.writeBigUInt64BE(BigInt(counter));
    const digest = createHmac("sha1", Buffer.from(secret, "utf8")).update(message).digest();
    // Dynamic truncation, RFC 4226 section 5.4.
    const offset = digest[digest.length - 1]! & 0x0f;
    const binary =
        ((digest[offset]! & 0x7f) << 24) |
        ((digest[offset + 1]! & 0xff) << 16) |
        ((digest[offset + 2]! & 0xff) << 8) |
        (digest[offset + 3]! & 0xff);
    return (binary % 10 ** DIGITS).toString().padStart(DIGITS, "0");
}

/**
 * Whether a code matches the account's authenticator right now.
 *
 * False for every kind of no: no authenticator armed, one that was never
 * verified, a stored secret this instance cannot read, or a wrong code. The
 * caller answers all of them the same way, because telling them apart tells
 * somebody guessing which part of their guess was wrong.
 *
 * A code that matches is spent: it answers no the second time, and `onRefusal`
 * is told it was used so the caller can ask for the next one.
 *
 * This does NOT rate-limit. It is one check, and the endpoint that calls it owns
 * how many times it may be asked - counting attempts here would spread that
 * decision across two places.
 */
export async function verifyTotpForUser(
    userId: string,
    code: string,
    onRefusal?: (reason: "used") => void
): Promise<boolean> {
    const trimmed = code.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(trimmed)) return false;

    const row = await prisma.twoFactor.findFirst({
        where: { userId, verified: true },
        select: { secret: true }
    });
    if (!row) return false;

    const secret = await readSecret(row.secret);
    if (secret === null) return false;

    const step = matchingStep(secret, trimmed);
    if (step === null) return false;
    if (await claimStep(userId, step)) return true;
    onRefusal?.("used");
    return false;
}

async function readSecret(stored: string): Promise<string | null> {
    try {
        return await symmetricDecrypt({ key: loadEnv().POLARIS_AUTH_SECRET, data: stored });
    } catch {
        return null;
    }
}

/** The newest accepted time step the code belongs to, or null for a wrong code. */
function matchingStep(secret: string, code: string): number | null {
    const step = Math.floor(Date.now() / (PERIOD * 1000));
    let matched: number | null = null;
    for (let offset = -WINDOW; offset <= WINDOW; offset += 1) {
        // A counter is unsigned, and the step before the first one does not
        // exist. Only reachable with a clock set to the epoch, but it throws
        // rather than failing the check, which is the wrong shape of no.
        const counter = step + offset;
        if (counter < 0) continue;
        // Every step is checked even after one matches, so how long this takes
        // does not say which step it was - the same shape the plugin uses.
        if (hotp(secret, counter) === code) matched = counter;
    }
    return matched;
}

/**
 * Take a time step for the account, once. Only a later step than the last one
 * taken wins, in one conditional write, so two requests carrying one code - on
 * one process or several - cannot both be told yes (RFC 6238 section 5.2).
 */
async function claimStep(userId: string, step: number): Promise<boolean> {
    const { count } = await prisma.twoFactor.updateMany({
        where: { userId, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] },
        data: { lastUsedStep: step }
    });
    return count > 0;
}

/**
 * The same one-use rule for a code better-auth is about to check itself. Only a
 * code that matches takes a step, so a wrong one costs the owner nothing; "used"
 * is a right code that has already answered.
 */
export async function spendTotpStep(userId: string, code: string): Promise<"used" | "proceed"> {
    if (!/^\d{6}$/.test(code)) return "proceed";
    const row = await prisma.twoFactor.findFirst({
        where: { userId },
        select: { secret: true }
    });
    const secret = row ? await readSecret(row.secret) : null;
    if (secret === null) return "proceed";
    const step = matchingStep(secret, code);
    if (step === null) return "proceed";
    return (await claimStep(userId, step)) ? "proceed" : "used";
}

const fingerprint = (value: string) => createHash("sha256").update(value).digest();

/**
 * Spends a recovery code of an account that has no session, true once per code.
 *
 * better-auth keeps the set as a JSON list encrypted under this instance's
 * secret and strikes a code off as it is used; this does the same strike, with
 * the same encryption functions, for a caller that has no sign-in challenge
 * cookie for better-auth's own endpoint to read. The row is rewritten only if it
 * still holds what was read, so two guests entering one code at once spend it
 * once. Every kind of no is false, like the check above.
 */
export async function spendRecoveryCodeForUser(userId: string, code: string): Promise<boolean> {
    const wanted = code.replace(/\s+/g, "").toLowerCase();
    if (wanted.length < 6 || wanted.length > 24) return false;

    const row = await prisma.twoFactor.findFirst({
        where: { userId, verified: true },
        select: { id: true, backupCodes: true }
    });
    if (!row) return false;

    const key = loadEnv().POLARIS_AUTH_SECRET;
    let codes: unknown;
    try {
        codes = JSON.parse(await symmetricDecrypt({ key, data: row.backupCodes }));
    } catch {
        return false;
    }
    if (!Array.isArray(codes)) return false;

    const left: string[] = [];
    let matched = false;
    for (const one of codes) {
        if (typeof one !== "string") continue;
        const same = timingSafeEqual(fingerprint(one.toLowerCase()), fingerprint(wanted));
        if (same && !matched) matched = true;
        else left.push(one);
    }
    if (!matched) return false;

    const next = await symmetricEncrypt({ key, data: JSON.stringify(left) });
    const spent = await prisma.twoFactor.updateMany({
        where: { id: row.id, backupCodes: row.backupCodes },
        data: { backupCodes: next }
    });
    return spent.count === 1;
}
