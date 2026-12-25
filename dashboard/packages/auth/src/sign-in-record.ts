/**
 * What a sign-in proved, on its way to the session it produced.
 *
 * One sign-in is several requests. better-auth creates the session while it
 * answers the credential, Polaris writes the session's own row on that session's
 * first request, and a second factor puts one or two more requests in between -
 * the code that is sent, and the code that is checked. Each of them knows one
 * piece of the answer and none of them knows all of it, so each leaves what it
 * learned on the account and the session collects it when its row is written.
 *
 * The note is deliberately per-account rather than per-session: at the moment the
 * first factor is answered there is either no session yet or one that is about to
 * be taken back, so there is nothing to key it to. What keeps that honest is that
 * it is overwritten at the start of every sign-in, cleared by the session that
 * collects it, and ignored once stale - so the worst a leftover note can do is go
 * uncollected, never label a session it did not belong to.
 *
 * Nothing here may fail a sign-in. A record that could not be written costs a
 * label on a screen; a sign-in that failed because of it costs the account.
 */

import { prisma } from "@polaris/db";
import { upsertSecurity } from "./security.js";
import {
    parseSecondFactor,
    parseSignInMethod,
    type SecondFactor,
    type SignInMethod,
    type SignInRecord
} from "@polaris/core";

/**
 * How long a note stays collectable.
 *
 * It has to outlive a second-factor challenge, whose code better-auth gives ten
 * minutes, plus the navigation that follows it. Past that the sign-in it
 * described was abandoned, and an abandoned sign-in must not name a session that
 * began some other way.
 */
const NOTE_TTL_MS = 15 * 60 * 1000;

/** The factors that mean "a code Polaris sent", whichever channel carried it. */
// A phone approval is answered through the same endpoint: the waiting browser is
// handed a one-time code the moment the phone approves, so it is kept as noted.
const SENT_CODES: ReadonlySet<SecondFactor> = new Set([
    "email-code",
    "whatsapp-code",
    "telegram-code",
    "code",
    "phone-approval"
]);

/** The one way in that somebody else has to answer for before the session
 *  exists. */
const SCANNED_CODE: SignInMethod = "qr-code";

/** The one way in an instance that requires a passkey accepts. */
const PASSKEY: SignInMethod = "passkey";

/** A session carried over from another address of this Polaris. */
const MOVED: SignInMethod = "address-handoff";

/** The ways in that name another session as the one they came from, and so the
 *  only ones an authorizer can belong to. */
const AUTHORIZED_METHODS: ReadonlySet<SignInMethod> = new Set([SCANNED_CODE, MOVED]);

/** Whatever went wrong, the sign-in itself stands. */
function swallow(what: string): (error: unknown) => void {
    return (error: unknown) => console.error(`${what}:`, error);
}

/**
 * Note a sign-in that has just been answered.
 *
 * Called at the moment the credential checks out, which for an account with the
 * challenge armed is before anyone knows whether the challenge will be raised.
 * That is why a password sign-in on such an account is noted as having skipped it
 * on a remembered browser: if a challenge does follow, answering it overwrites
 * this, and if the sign-in is abandoned the note expires uncollected. The only
 * way this survives to a session is the way it describes.
 */
export async function noteSignIn(
    userId: string,
    record: SignInRecord,
    /** The session the sign-in issued, when the request that proved it knows it. */
    sessionId: string | null = null
): Promise<void> {
    await upsertSecurity(userId, { ...proved(record), pendingSignInSessionId: sessionId }).catch(
        swallow("sign-in not recorded")
    );
}

/** The half of a note that says what was proved, freshly stamped. Deliberately
 *  silent about the authorizer: a scanned code's answer is written before the
 *  sign-in it allows, so this must leave that half alone rather than erase it. */
function proved(record: SignInRecord) {
    return {
        // Whoever writes a note without naming the session clears the last
        // one's name, so a passkey note is never left pointing at a session
        // another sign-in's note has since replaced.
        pendingSignInSessionId: null,
        pendingCarriedIp: null,
        pendingKeyVouched: false,
        pendingSignInMethod: record.method,
        pendingSignInFactor: record.secondFactor,
        pendingSignInAt: new Date()
    };
}

/**
 * Note the device that let a sign-in through, leaving what it proved as it was.
 *
 * Written when a scanned code is allowed, and collected by the session that code
 * opens - which is a different device on a later request, so it cannot be handed
 * over any other way. The label travels with the id because the session that gave
 * the answer can be signed out long before anybody reads back who gave it.
 */
export async function noteSignInAuthorizer(
    userId: string,
    authorizer: { sessionId: string; device: string }
): Promise<void> {
    await upsertSecurity(userId, {
        pendingAuthorizerId: authorizer.sessionId,
        pendingAuthorizerDevice: authorizer.device,
        pendingSignInAt: new Date()
    }).catch(swallow("sign-in authorizer not recorded"));
}

/**
 * Note what answered the second-factor challenge, leaving the first factor as it
 * was - the request that proves the second one carries nothing about the first.
 */
export async function noteSecondFactor(userId: string, factor: SecondFactor): Promise<void> {
    await upsertSecurity(userId, {
        pendingSignInFactor: factor,
        pendingSignInAt: new Date()
    }).catch(swallow("second factor not recorded"));
}

/**
 * Note that a code Polaris sent was accepted.
 *
 * Which channel carried it is settled when it goes out and is recorded there, so
 * this keeps that note and only falls back to naming the channel generically when
 * there is none - a code sent before Polaris recorded any of this.
 */
export async function noteSentCodeAnswered(userId: string): Promise<void> {
    const noted = await prisma.userSecurity
        .findUnique({ where: { userId }, select: { pendingSignInFactor: true } })
        .catch(() => null);
    const channel = parseSecondFactor(noted?.pendingSignInFactor);
    await noteSecondFactor(userId, channel && SENT_CODES.has(channel) ? channel : "code");
}

/** A sign-in as the session it opened collects it: what it proved, and the
 *  device that let it through when one had to. */
export interface CollectedSignIn extends SignInRecord {
    readonly authorizedBy: { sessionId: string; device: string } | null;
    /** Carried from the session this one replaced, which a key-signed session
     *  had let in. */
    readonly keyVouched?: boolean;
}

const NOTHING_COLLECTED: CollectedSignIn = { method: null, secondFactor: null, authorizedBy: null };

/**
 * Collect the note left by the sign-in that opened a session, and clear it.
 *
 * Cleared whether or not anything was collectable, so one note is spent by one
 * session: two browsers signing the same account in at the same moment is the
 * way this loses, and the cost of losing it is one session labeled the way the
 * other one signed in - never a session labeled as somebody else's.
 *
 * The two halves of a note are written by different requests, so the authorizer
 * is only handed over when the method says a scanned code is what it belongs to.
 * An approval whose browser never came back leaves its half behind, and the next
 * sign-in - a password on some other machine, or an account being created - would
 * otherwise collect it and read as having been let in by a device that answered
 * for something else entirely. The unpaired half is dropped rather than shown,
 * because a missing label costs a line on a screen and a wrong one sends somebody
 * hunting a device that did nothing.
 */
export async function takeSignInRecord(
    userId: string,
    sessionId: string,
    /** The address the session is collecting from. */
    ip: string | null = null
): Promise<CollectedSignIn> {
    const row = await prisma.userSecurity
        .findUnique({
            where: { userId },
            select: {
                pendingSignInMethod: true,
                pendingSignInFactor: true,
                pendingSignInAt: true,
                pendingSignInSessionId: true,
                pendingCarriedIp: true,
                pendingKeyVouched: true,
                pendingAuthorizerId: true,
                pendingAuthorizerDevice: true
            }
        })
        .catch(() => null);
    if (!row?.pendingSignInAt) return NOTHING_COLLECTED;

    await prisma.userSecurity
        .update({
            where: { userId },
            data: {
                pendingSignInMethod: null,
                pendingSignInFactor: null,
                pendingSignInAt: null,
                pendingSignInSessionId: null,
                pendingCarriedIp: null,
                pendingKeyVouched: false,
                pendingAuthorizerId: null,
                pendingAuthorizerDevice: null
            }
        })
        .catch(swallow("sign-in note not cleared"));

    if (Date.now() - row.pendingSignInAt.getTime() > NOTE_TTL_MS) return NOTHING_COLLECTED;
    const noted = parseSignInMethod(row.pendingSignInMethod);
    // A passkey is what an instance that requires one lets in, so that label is
    // only believed by the session the passkey's own request issued. The note
    // is per account, and any other session that collects it first - a password
    // sign-in somewhere else at the same moment - must not inherit the passkey.
    // A replacement session is the other one that may: the record was carried
    // to it, and it is believed on the address the replacement was asked from.
    const carried = row.pendingCarriedIp !== null && row.pendingCarriedIp === ip;
    const method =
        noted === PASSKEY && row.pendingSignInSessionId !== sessionId && !carried ? null : noted;
    const authorizerId = method && AUTHORIZED_METHODS.has(method) ? row.pendingAuthorizerId : null;
    return {
        method,
        ...(carried && row.pendingKeyVouched ? { keyVouched: true } : {}),
        secondFactor: parseSecondFactor(row.pendingSignInFactor),
        authorizedBy: authorizerId
            ? { sessionId: authorizerId, device: row.pendingAuthorizerDevice ?? "Unknown device" }
            : null
    };
}

/**
 * Hand a session's record to whatever replaces it.
 *
 * Arming or dropping an authenticator replaces the session it was done from -
 * better-auth issues a new one and deletes the old - and the replacement is the
 * same person on the same device, still signed in the way they signed in. Without
 * this it would read as a session that arrived from nowhere, on the very screen
 * that exists to say where sessions came from.
 *
 * A rotation is not a sign-in, so it answers for nobody: the authorizer half is
 * cleared rather than carried. A session that got in by scanned code hands on
 * that it did, and if an approval nobody came back for has left its half on the
 * account, this is the one write that would otherwise pair with it - the carried
 * method says "qr-code" and the replacement session would name a device that
 * answered for a sign-in which never happened. Cleared here rather than in
 * noteSignIn because the real scanned-code sign-in is noted after its answer.
 *
 * What lets a session past an instance that requires a key - a passkey, or
 * having been let in by a key-signed session - is bound to the address the
 * rotation was asked from, the same way the rotation's approval pass is, so only
 * the replacement on that device collects it. Without an address it is not
 * carried, and the replacement is asked for its key again.
 */
export async function carrySignInRecord(
    userId: string,
    record: SignInRecord & { keyVouched?: boolean },
    ip: string | null = null
): Promise<void> {
    if (!record.method && !record.secondFactor) return;
    await upsertSecurity(userId, {
        ...proved({ method: record.method, secondFactor: record.secondFactor }),
        pendingCarriedIp: ip,
        pendingKeyVouched: ip !== null && record.keyVouched === true,
        pendingAuthorizerId: null,
        pendingAuthorizerDevice: null
    }).catch(swallow("carried sign-in not recorded"));
}

/**
 * Note a session that was carried to this address from another one of this
 * Polaris (`/api/instance/handoff/redeem`).
 *
 * The move is answered by the ticket the signed-in session asked for, so the new
 * session is that same person on that same device, and it says so: the method is
 * the move, the second factor is the one the session it came from answered, and
 * the authorizer is that session - so the sessions list reads "moved from
 * <device>" instead of a sign-in nobody recorded. Written in one step, after the
 * session exists, so a move that failed leaves nothing for another sign-in to
 * collect.
 */
export async function noteMovedSignIn(
    userId: string,
    moved: { from: { sessionId: string; device: string }; secondFactor: SecondFactor | null }
): Promise<void> {
    await upsertSecurity(userId, {
        ...proved({ method: MOVED, secondFactor: moved.secondFactor }),
        pendingAuthorizerId: moved.from.sessionId,
        pendingAuthorizerDevice: moved.from.device
    }).catch(swallow("moved sign-in not recorded"));
}
