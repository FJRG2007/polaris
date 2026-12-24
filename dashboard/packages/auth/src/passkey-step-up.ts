/**
 * A passkey assertion as the fresh second step for an open session.
 *
 * The sign-in ceremony belongs to better-auth and ends in a new session, which
 * is the wrong outcome here: the session already exists, and what is being
 * asked is whether the person in front of it still holds one of the account's
 * keys. So the challenge lives on its own, the way a step-up code does:
 *
 * - **Bound to the session and the purpose.** It is stored under both, so an
 *   assertion made for one act, or on another device's session, finds a
 *   different challenge (or none) and fails the signature check.
 * - **Single use.** The row is deleted before the assertion is checked, and only
 *   the request that deleted it may go on, so two requests racing with one
 *   assertion cannot both pass.
 * - **Short-lived.** Two minutes, past the browser's own one-minute prompt.
 *
 * The challenge is 32 random bytes. The signature algorithm is whatever the
 * authenticator registered with - WebAuthn's standard set, which Polaris does
 * not choose - and is checked by the same library better-auth's ceremony uses.
 *
 * A disabled passkey is refused, with one exception the issuer has to ask for:
 * turning a passkey back on may be proved by that very key, since it still
 * exists and can still show it is in the owner's hand.
 */

import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { randomBytes } from "node:crypto";
import {
    verifyAuthenticationResponse,
    type AuthenticationResponseJSON,
    type AuthenticatorTransportFuture
} from "@simplewebauthn/server";
import { passkeyRelyingPartyId, type PasskeyAssertion } from "@polaris/core";

/** How long an issued challenge may be answered. */
export const PASSKEY_STEP_UP_TTL_MS = 2 * 60 * 1000;

/** How long the browser's prompt stays open, in WebAuthn's own option. */
const PROMPT_TIMEOUT_MS = 60 * 1000;

/** Credentials offered in one challenge. Far past what anybody registers. */
const CANDIDATES = 20;

/** Who is asking and for what: the session and the act the challenge is bound to. */
export interface PasskeyStepUpScope {
    readonly userId: string;
    readonly sessionId: string;
    readonly purpose: string;
}

/** The relying party this request's address is, and the origins its client data
 *  may report. Resolved by the caller from trusted hosts only. */
export interface PasskeyCeremony {
    readonly rpID: string;
    readonly origins: readonly string[];
    /** Every relying party a passkey may answer under on this address, preferred
     *  first: the main host's when this host is one of its related origins and
     *  the browser can use that, then the address's own, which is what passkeys
     *  made here before keep working under. Absent, `rpID` alone. */
    readonly rpIDs?: readonly string[];
}

/** The relying parties a ceremony accepts, preferred first. */
function relyingParties(ceremony: Pick<PasskeyCeremony, "rpID" | "rpIDs">): readonly string[] {
    return ceremony.rpIDs?.length ? ceremony.rpIDs : [ceremony.rpID];
}

/** The options handed to `navigator.credentials.get`, in WebAuthn's JSON form. */
export interface PasskeyRequestOptions {
    readonly challenge: string;
    readonly rpId: string;
    readonly timeout: number;
    readonly userVerification: "preferred";
    readonly allowCredentials: { id: string; transports: string[] }[];
}

/** Why an assertion was not accepted. `ok` carries the passkey that proved it. */
export type PasskeyStepUpOutcome =
    | { ok: true; passkeyId: string }
    | {
          ok: false;
          reason: "no-challenge" | "expired" | "unknown" | "disabled" | "elsewhere" | "failed";
      };

/** What is stored for one outstanding challenge. */
interface Pending {
    challenge: string;
    userId: string;
    rpID: string;
    /** Credential ids the challenge was issued for; only these may answer. */
    allow: string[];
    /** The one passkey that may answer while disabled, when the issuer asked. */
    allowDisabled: string | null;
}

function keyFor(scope: PasskeyStepUpScope): string {
    return `passkey-step-up:${scope.sessionId}:${scope.purpose}`;
}

/** Rows that predate the address column were all issued under the app URL. */
function rpOf(stored: string | null): string | null {
    return stored ?? passkeyRelyingPartyId(loadEnv().POLARIS_APP_URL);
}

function transportsOf(stored: string | null): string[] {
    return (stored ?? "")
        .split(",")
        .map((transport) => transport.trim())
        .filter(Boolean);
}

function readPending(value: string): Pending | null {
    try {
        const parsed = JSON.parse(value) as Partial<Pending>;
        if (
            typeof parsed.challenge !== "string" ||
            typeof parsed.userId !== "string" ||
            typeof parsed.rpID !== "string" ||
            !Array.isArray(parsed.allow)
        )
            return null;
        return {
            challenge: parsed.challenge,
            userId: parsed.userId,
            rpID: parsed.rpID,
            allow: parsed.allow.filter((id): id is string => typeof id === "string"),
            allowDisabled: typeof parsed.allowDisabled === "string" ? parsed.allowDisabled : null
        };
    } catch {
        return null;
    }
}

/**
 * The account's enabled passkeys that work on this address, for deciding
 * whether a passkey is a way this account can confirm here at all.
 */
export async function passkeysUsableHere(
    userId: string,
    rpID: string | readonly string[]
): Promise<number> {
    const accepted: readonly string[] = typeof rpID === "string" ? [rpID] : rpID;
    const rows = await prisma.passkey.findMany({
        where: { userId, disabledAt: null },
        select: { rpId: true },
        take: CANDIDATES
    });
    return rows.filter((row) => accepted.includes(rpOf(row.rpId) ?? "")).length;
}

/**
 * Issue a challenge for this session and purpose, replacing any outstanding
 * one. Offers every enabled passkey of the account that works on this address,
 * or, with `only`, that one passkey whether or not it is enabled - which is
 * what turning it back on with itself needs. Null when nothing could answer.
 */
export async function issuePasskeyStepUp(
    scope: PasskeyStepUpScope,
    ceremony: Pick<PasskeyCeremony, "rpID" | "rpIDs">,
    only?: { passkeyId: string }
): Promise<PasskeyRequestOptions | null> {
    const rows = await prisma.passkey.findMany({
        where: only
            ? { id: only.passkeyId, userId: scope.userId }
            : { userId: scope.userId, disabledAt: null },
        select: { id: true, credentialID: true, transports: true, rpId: true },
        orderBy: { createdAt: "asc" },
        take: CANDIDATES
    });
    // One prompt runs under one relying party, so the challenge goes to the
    // first one, in order of preference, that one of these passkeys answers to.
    const rpID = relyingParties(ceremony).find((candidate) =>
        rows.some((row) => rpOf(row.rpId) === candidate)
    );
    const usable = rows.filter((row) => rpID && rpOf(row.rpId) === rpID);
    if (!rpID || usable.length === 0) return null;

    const challenge = randomBytes(32).toString("base64url");
    const pending: Pending = {
        challenge,
        userId: scope.userId,
        rpID,
        allow: usable.map((row) => row.credentialID),
        allowDisabled: only ? only.passkeyId : null
    };
    const identifier = keyFor(scope);
    await prisma.verification.deleteMany({ where: { identifier } });
    await prisma.verification.create({
        data: {
            identifier,
            value: JSON.stringify(pending),
            expiresAt: new Date(Date.now() + PASSKEY_STEP_UP_TTL_MS)
        }
    });
    return {
        challenge,
        rpId: rpID,
        timeout: PROMPT_TIMEOUT_MS,
        userVerification: "preferred",
        allowCredentials: usable.map((row) => ({
            id: row.credentialID,
            transports: transportsOf(row.transports)
        }))
    };
}

/**
 * Check an assertion against the challenge this session holds for this purpose,
 * spending the challenge whatever the answer.
 */
export async function verifyPasskeyStepUp(
    scope: PasskeyStepUpScope,
    ceremony: PasskeyCeremony,
    response: PasskeyAssertion
): Promise<PasskeyStepUpOutcome> {
    const identifier = keyFor(scope);
    const row = await prisma.verification.findFirst({
        where: { identifier },
        orderBy: { createdAt: "desc" },
        select: { id: true, value: true, expiresAt: true }
    });
    if (!row) return { ok: false, reason: "no-challenge" };
    // Spent before it is checked, and only by whoever deleted it: a second
    // request carrying the same assertion finds nothing to spend.
    const spent = await prisma.verification.deleteMany({ where: { id: row.id, identifier } });
    if (spent.count === 0) return { ok: false, reason: "no-challenge" };
    if (row.expiresAt.getTime() <= Date.now()) return { ok: false, reason: "expired" };

    const pending = readPending(row.value);
    if (!pending || pending.userId !== scope.userId) return { ok: false, reason: "no-challenge" };
    if (!relyingParties(ceremony).includes(pending.rpID)) return { ok: false, reason: "elsewhere" };
    if (response.id !== response.rawId || !pending.allow.includes(response.id)) {
        return { ok: false, reason: "unknown" };
    }

    const passkey = await prisma.passkey.findFirst({
        where: { credentialID: response.id, userId: scope.userId },
        select: {
            id: true,
            credentialID: true,
            publicKey: true,
            counter: true,
            transports: true,
            rpId: true,
            disabledAt: true
        }
    });
    if (!passkey) return { ok: false, reason: "unknown" };
    if (passkey.disabledAt && pending.allowDisabled !== passkey.id) {
        return { ok: false, reason: "disabled" };
    }
    if (rpOf(passkey.rpId) !== pending.rpID) return { ok: false, reason: "elsewhere" };

    let newCounter: number;
    try {
        const verification = await verifyAuthenticationResponse({
            // The schema checked every field; the library's type only names more
            // precise strings for the same values.
            response: response as AuthenticationResponseJSON,
            expectedChallenge: pending.challenge,
            expectedOrigin: [...ceremony.origins],
            expectedRPID: pending.rpID,
            credential: {
                id: passkey.credentialID,
                publicKey: new Uint8Array(Buffer.from(passkey.publicKey, "base64")),
                counter: passkey.counter,
                transports: transportsOf(passkey.transports) as AuthenticatorTransportFuture[]
            },
            // As the sign-in ceremony: a security key without a PIN still proves
            // possession, which is what a second step asks for.
            requireUserVerification: false
        });
        if (!verification.verified) return { ok: false, reason: "failed" };
        newCounter = verification.authenticationInfo.newCounter;
    } catch {
        return { ok: false, reason: "failed" };
    }

    await prisma.passkey
        .update({ where: { id: passkey.id }, data: { counter: newCounter } })
        .catch((error: unknown) => console.error("passkey counter not recorded:", error));
    return { ok: true, passkeyId: passkey.id };
}
