"use server";

/**
 * What the sign-in screen needs before anybody has proved who they are: resolving
 * an identifier to the account email so the client can finish through better-auth's
 * email flow, the two hints that decide which alternatives are worth offering, and
 * the QR code a device that is already signed in can answer.
 *
 * Nothing here confirms whether an account exists: an identifier that matches
 * nothing returns null and the caller shows the same generic error either way.
 */

import { prisma } from "@polaris/db";
import { headers } from "next/headers";
import { loadEnv } from "@polaris/config";
import { getAuthMailStatus } from "@/lib/auth-mail";
import { ssoOfferedFor } from "@/lib/saml-providers";
import { rateLimit } from "@/lib/rate-limit-service";
import { clientIp } from "@/lib/request-context";
import { requestPhoneCountry } from "@/lib/phone-country";
import {
    NATIONAL_PHONE_NUMBER,
    passkeyRelyingPartyId,
    phoneShapeField,
    toE164
} from "@polaris/core";
import { emailForPhone, emailForUsername, emailLinkSignInAllowed } from "@polaris/auth";
import {
    openSignInCode,
    redeemSignInCode,
    redeemSignInCodeWithKeys,
    type QrKeyDelivery,
    type QrSignInCode,
    type QrSignInStatus
} from "@/lib/qr-sign-in-service";

/** Caps how fast one address can be probed for a way in it may or may not have.
 *  Generous enough for a person retyping their email, useless for enumerating a
 *  list. Shared by both hints, which are asked together as somebody types. */
const PASSKEY_HINT_LIMIT = 10;
const PASSKEY_HINT_WINDOW_MS = 10 * 60 * 1000;

async function emailForNationalNumber(value: string): Promise<string | null> {
    const e164 = toE164(value, await requestPhoneCountry());
    return e164 ? emailForPhone(e164, e164) : null;
}

export async function resolveIdentifier(identifier: string): Promise<string | null> {
    const value = identifier.trim().toLowerCase();
    if (value.includes("@")) return value;
    // A verified phone number, typed in international form ("+34 600 00 00 03").
    // The password (OPAQUE) still has to be given, and the second factor after
    // it: this only names the account, exactly as a username does.
    if (value.startsWith("+")) {
        const phone = phoneShapeField.safeParse(value);
        return phone.success ? emailForPhone(phone.data, toE164(phone.data)) : null;
    }
    // A national number ("600 00 00 03"), read in the country this request
    // comes from, or failing that the reader's language. A username can be all
    // digits too, so a number that names nobody falls through to it.
    if (NATIONAL_PHONE_NUMBER.test(value)) {
        const found = await emailForNationalNumber(value);
        if (found) return found;
    }
    // Only when that account accepts its username here. A username is public -
    // it is how somebody is mentioned, searched for and linked to - so an
    // account that turns this off is asking for the address to be required as
    // well, and this is the one place that has to honor it. A username nobody
    // has and one that has turned this off answer alike, so the screen cannot be
    // used to find out which is which.
    return emailForUsername(value);
}

/**
 * Whether an emailed link can sign this identifier's account in: the deployment
 * can send mail, and the account has asked for that way in. Off is the default,
 * so most accounts answer false and the option is not drawn for them.
 *
 * Like the passkey hint below, this answers a question about one account, and it
 * is offered for the same reason: a button that is always there and usually does
 * nothing teaches people to ignore the one time it matters, and here it would be
 * worse than useless - the screen would say a link is on its way when none is.
 * Throttled per address so it cannot be swept, and an address with no account
 * answers exactly as one that never turned this on.
 */
export async function emailLinkOffered(identifier: string): Promise<boolean> {
    const value = identifier.trim().toLowerCase();
    if (!value) return false;
    if ((await getAuthMailStatus()).channelId === null) return false;
    const throttle = await rateLimit(
        `email-link-hint:${value}`,
        PASSKEY_HINT_LIMIT,
        PASSKEY_HINT_WINDOW_MS
    );
    if (!throttle.ok) return false;
    const email = await resolveIdentifier(value);
    if (!email) return false;
    return emailLinkSignInAllowed(email);
}

/**
 * Whether the account behind an identifier has a passkey, so the sign-in page can
 * offer it without the user having to know they set one up.
 *
 * This does answer a question about a specific account, which makes it an oracle:
 * an unauthenticated caller learns that an address both exists and has a passkey.
 * It is offered anyway because the alternative - a passkey button that is always
 * present and usually fails - trains people to ignore it, and because the same
 * fact is observable from the WebAuthn ceremony itself. It is throttled per
 * address so it cannot be swept, and it never distinguishes "no account" from
 * "no passkey".
 *
 * Only passkeys bound to the address the page is open on count: WebAuthn will
 * not offer any other, so a button here for one registered elsewhere would raise
 * a prompt that finds nothing.
 */
export async function accountHasPasskey(identifier: string): Promise<boolean> {
    const value = identifier.trim().toLowerCase();
    if (!value) return false;
    const rpIds = await relyingPartiesHere();
    if (rpIds.length === 0) return false;
    const throttle = await rateLimit(
        `passkey-hint:${value}`,
        PASSKEY_HINT_LIMIT,
        PASSKEY_HINT_WINDOW_MS
    );
    if (!throttle.ok) return false;
    const email = await resolveIdentifier(value);
    if (!email) return false;
    const count = await prisma.passkey.count({
        where: { user: { email }, disabledAt: null, OR: boundHere(rpIds) }
    });
    return count > 0;
}

/**
 * The passkeys the typed account holds here, for the prompt to go straight to
 * that account instead of asking which one (`signInWithPasskeys`).
 *
 * Credential ids are what WebAuthn's own username-first sign-in sends to the
 * browser, and they prove nothing on their own: signing in still takes the
 * authenticator. Throttled per address like the hint above, capped, and empty
 * for an identifier with no account, so the caller falls back to the ordinary
 * prompt either way.
 */
export async function passkeysFor(identifier: string): Promise<PasskeyHint[]> {
    const value = typeof identifier === "string" ? identifier.trim().toLowerCase() : "";
    if (!value || value.length > 320) return [];
    const rpIds = await relyingPartiesHere();
    if (rpIds.length === 0) return [];
    const throttle = await rateLimit(
        `passkey-allow:${value}`,
        PASSKEY_HINT_LIMIT,
        PASSKEY_HINT_WINDOW_MS
    );
    if (!throttle.ok) return [];
    const email = await resolveIdentifier(value);
    if (!email) return [];
    const passkeys = await prisma.passkey.findMany({
        where: { user: { email }, disabledAt: null, OR: boundHere(rpIds) },
        select: { credentialID: true, transports: true, rpId: true },
        take: 20
    });
    return passkeys.map((passkey) => ({
        id: passkey.credentialID,
        transports: (passkey.transports ?? "")
            .split(",")
            .map((transport) => transport.trim())
            .filter(Boolean),
        rpId: passkey.rpId ?? published()
    }));
}

/** How many passkeys one browser can ask about, and how often. A browser holds
 *  a handful at most; the cap only bounds the query. */
const AUTO_PASSKEY_CANDIDATES = 20;
const AUTO_PASSKEY_LIMIT = 30;
const AUTO_PASSKEY_WINDOW_MS = 10 * 60 * 1000;
/** A WebAuthn credential id, base64url, as it is stored. */
const CREDENTIAL_ID = /^[A-Za-z0-9_-]{16,1366}$/;

/**
 * Of the passkeys this browser has used itself (`lib/local-passkeys`), the ones
 * the sign-in screen may ask for the moment it opens: still registered, bound to
 * this address, and on an account that has not turned the automatic prompt off.
 *
 * Answered from credential ids rather than an identifier, so it says nothing
 * about which addresses have accounts: an id is random and only the browser that
 * used it has it, and an unknown one answers the same as one whose account said
 * no. What comes back is what WebAuthn hands to the browser anyway - signing in
 * still takes the authenticator.
 */
export async function automaticPasskeys(candidates: unknown): Promise<PasskeyHint[]> {
    if (!Array.isArray(candidates)) return [];
    const ids = [
        ...new Set(
            candidates.filter(
                (value): value is string => typeof value === "string" && CREDENTIAL_ID.test(value)
            )
        )
    ].slice(0, AUTO_PASSKEY_CANDIDATES);
    if (ids.length === 0) return [];
    const rpIds = await relyingPartiesHere();
    if (rpIds.length === 0) return [];
    const throttle = await rateLimit(
        `passkey-auto:${(await clientIp()) ?? "unknown"}`,
        AUTO_PASSKEY_LIMIT,
        AUTO_PASSKEY_WINDOW_MS
    );
    if (!throttle.ok) return [];
    const passkeys = await prisma.passkey.findMany({
        where: {
            credentialID: { in: ids },
            disabledAt: null,
            OR: boundHere(rpIds),
            user: {
                bannedAt: null,
                OR: [{ security: { is: null } }, { security: { is: { autoPasskey: true } } }]
            }
        },
        select: { credentialID: true, transports: true, rpId: true },
        take: AUTO_PASSKEY_CANDIDATES
    });
    return passkeys.map((passkey) => ({
        id: passkey.credentialID,
        transports: (passkey.transports ?? "")
            .split(",")
            .map((transport) => transport.trim())
            .filter(Boolean),
        rpId: passkey.rpId ?? published()
    }));
}

/** A credential the sign-in prompt may offer, and the relying party it answers
 *  to - which tells the screen whether to run the prompt under the main host or
 *  keep it on this address, where a passkey made before still works. */
export interface PasskeyHint {
    id: string;
    transports: string[];
    rpId: string;
}

/** Where a passkey stands on this request's address, or null. Imported lazily:
 *  the auth instance reads the environment, and this module is loaded by the
 *  sign-in screen's client code. */
async function readPasskeyHere(store: Headers) {
    try {
        const { passkeyHere } = await import("@/lib/auth");
        return await passkeyHere(store);
    } catch {
        return null;
    }
}

/** The published host, which rows from before the address was recorded are
 *  bound to. */
function published(): string {
    return passkeyRelyingPartyId(loadEnv().POLARIS_APP_URL) ?? "";
}

/**
 * The relying parties a passkey can answer under on the address this request
 * came in on, preferred first: the main host's where this address is one it
 * lists and the browser can use that, then the address's own. Empty when the
 * address could not hold a passkey. An address this deployment does not trust
 * is read as it arrived, unverified on purpose: it only decides whether to offer
 * a button to the caller about their own browser, and a forged header buys
 * nothing but a useless one.
 */
async function relyingPartiesHere(): Promise<string[]> {
    const store = await headers();
    const here = await readPasskeyHere(store);
    if (here) return [...new Set([here.rpID, here.own])];
    const own = passkeyRelyingPartyId(store.get("x-forwarded-host") ?? store.get("host"));
    return own ? [own] : [];
}

/**
 * Whether this address holds passkeys of its own that the main host's prompt
 * cannot offer - made here before this address was one of the main host's
 * related origins. The sign-in screen asks after a prompt under the main host
 * came back empty, to know whether one under this address is worth raising.
 * Says nothing about any account: only that some passkey exists for the name.
 */
export async function passkeysOnlyHere(): Promise<boolean> {
    const store = await headers();
    const here = await readPasskeyHere(store);
    if (!here || here.rpID === here.own) return false;
    const throttle = await rateLimit(
        `passkey-here:${(await clientIp()) ?? "unknown"}`,
        PASSKEY_HINT_LIMIT,
        PASSKEY_HINT_WINDOW_MS
    );
    if (!throttle.ok) return false;
    const found = await prisma.passkey.findFirst({
        where: { disabledAt: null, OR: boundHere([here.own]) },
        select: { id: true }
    });
    return found !== null;
}

/**
 * Open a code for the QR on the sign-in screen. Unauthenticated by nature -
 * nobody has said who they are yet - so it is throttled per address and the code
 * it hands back is useless until somebody already signed in allows it.
 */
export async function startQrSignIn(
    keyOffer?: unknown
): Promise<{ code?: QrSignInCode; error?: string }> {
    return openSignInCode(keyOffer);
}

/**
 * Ask whether the code has been answered. Comes back "approved" only once the
 * session cookies are on this response, so the caller navigates straight into the
 * dashboard rather than reloading its way there.
 */
export async function pollQrSignIn(deviceCode: unknown): Promise<QrSignInStatus> {
    if (typeof deviceCode !== "string" || deviceCode.length === 0) return "expired";
    return redeemSignInCode(deviceCode);
}

/**
 * The same poll for a sign-in screen that offered a key for chat end-to-end
 * encryption (internal flag): an approval also hands back the account key the
 * approving device sealed for this browser. With the flag off it carries none.
 */
export async function pollQrSignInWithKeys(
    deviceCode: unknown
): Promise<{ status: QrSignInStatus; keys: QrKeyDelivery | null }> {
    if (typeof deviceCode !== "string" || deviceCode.length === 0)
        return { status: "expired", keys: null };
    return redeemSignInCodeWithKeys(deviceCode);
}

/** Matches the passkeys that answer to these relying parties, including the ones
 *  registered before passkeys followed the address - those were all issued under
 *  the app URL. */
function boundHere(rpIds: readonly string[]): ({ rpId: { in: string[] } } | { rpId: null })[] {
    return [{ rpId: { in: [...rpIds] } }, ...(rpIds.includes(published()) ? [{ rpId: null }] : [])];
}

/**
 * Whether the typed account's email domain signs in through an identity
 * provider, so the sign-in screen can offer it.
 */
export async function ssoOffered(identifier: string): Promise<boolean> {
    const value = identifier.trim().toLowerCase();
    if (!value) return false;
    const throttle = await rateLimit(
        `sso-hint:${value}`,
        PASSKEY_HINT_LIMIT,
        PASSKEY_HINT_WINDOW_MS
    );
    if (!throttle.ok) return false;
    const email = await resolveIdentifier(value);
    return email ? ssoOfferedFor(email) : false;
}
