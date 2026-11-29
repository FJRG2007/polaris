/**
 * How a session proved who it was.
 *
 * Two facts, kept apart because they answer different questions. The method is
 * what identified the account - a password, a passkey, an emailed link, a code
 * scanned from a screen that was already signed in. The second factor is what was
 * asked for on top of it, and that includes the two answers that are not a code
 * at all: a browser the account remembered, which is a challenge that was
 * deliberately skipped, and a backup code, which is the spare key being spent.
 *
 * A session's sessions list is the screen somebody opens when they think their
 * account is being used by somebody else, and "signed in with a password, no
 * second step" and "signed in with a password and an authenticator code" are the
 * difference between an alarm and a shrug. Recording only the second one - or
 * only that the factor is armed - answers neither question.
 *
 * Both are stored as plain strings, so both are parsed on the way out: a value
 * this build no longer knows reads as unrecorded rather than as a label nobody
 * can place.
 */

import { CONNECTION_PROVIDERS, type ConnectionProviderSlug } from "./connection-providers.js";

/**
 * The ways in that Polaris itself proves.
 *
 * `address-handoff` is a session carried to another address of the same Polaris
 * (the public domain to the local one, when the internet drops) by a ticket the
 * session already signed in there asked for. It proves nothing new: it is the
 * same person, on the same device, still signed in the way that session was.
 */
const OWN_SIGN_IN_METHODS = ["password", "passkey", "email-link", "qr-code", "sso", "address-handoff"] as const;

/**
 * How the account was identified. A linked outside account is one of these too,
 * named by the service that proved it, so the sessions list says "GitHub" rather
 * than lumping every provider under one label.
 *
 * Derived from the provider catalog rather than written out again: a service
 * added there becomes a recordable sign-in method with nothing else to remember.
 */
export const SIGN_IN_METHODS = [
    ...OWN_SIGN_IN_METHODS,
    ...CONNECTION_PROVIDERS.map((provider) => provider.slug)
] as const satisfies readonly string[];

export type SignInMethod = (typeof OWN_SIGN_IN_METHODS)[number] | ConnectionProviderSlug;

/**
 * What answered the second-factor step, when there was one.
 *
 * `trusted-device` is the challenge that never happened: the browser had been
 * remembered, so the password alone was enough. It is recorded as a second factor
 * because that is the question it answers, and because a sign-in that skipped the
 * step is exactly the one worth being able to find.
 */
export const SECOND_FACTORS = [
    "totp",
    "email-code",
    "whatsapp-code",
    "sms-code",
    "telegram-code",
    "code",
    "backup-code",
    "trusted-device",
    "phone-approval"
] as const;

export type SecondFactor = (typeof SECOND_FACTORS)[number];

/** How each one reads on a screen. Short: these sit as badges next to a device
 *  name, beside "This device" and "Locked". A provider is called what it calls
 *  itself, which the catalog already knows. */
export const SIGN_IN_METHOD_LABELS: Record<SignInMethod, string> = {
    password: "Password",
    passkey: "Passkey",
    "email-link": "Email link",
    "qr-code": "QR code",
    sso: "Single sign-on",
    "address-handoff": "Moved from another address",
    ...(Object.fromEntries(
        CONNECTION_PROVIDERS.map((provider) => [provider.slug, provider.name])
    ) as Record<ConnectionProviderSlug, string>)
};

export const SECOND_FACTOR_LABELS: Record<SecondFactor, string> = {
    totp: "Authenticator app",
    "email-code": "Emailed code",
    "whatsapp-code": "WhatsApp code",
    "sms-code": "Text message code",
    "telegram-code": "Telegram code",
    code: "Sent code",
    "backup-code": "Backup code",
    "trusted-device": "Remembered device",
    "phone-approval": "Approved on phone"
};

/**
 * The second factor a delivered code amounts to, by the channel it went out on.
 * The channel is settled server-side when the code is sent, which is a different
 * request from the one that checks it, so this is where the two meet.
 */
export const SECOND_FACTOR_BY_DELIVERY: Record<string, SecondFactor> = {
    email: "email-code",
    whatsapp: "whatsapp-code",
    sms: "sms-code",
    telegram: "telegram-code"
};

/** How one sign-in proved itself, as stored. Either half can be absent: an old
 *  session predates the record, and most accounts have no second factor. */
export interface SignInRecord {
    method: SignInMethod | null;
    secondFactor: SecondFactor | null;
}

export function parseSignInMethod(value: string | null | undefined): SignInMethod | null {
    const known: readonly string[] = SIGN_IN_METHODS;
    return value !== null && value !== undefined && known.includes(value)
        ? (value as SignInMethod)
        : null;
}

export function parseSecondFactor(value: string | null | undefined): SecondFactor | null {
    const known: readonly string[] = SECOND_FACTORS;
    return value !== null && value !== undefined && known.includes(value)
        ? (value as SecondFactor)
        : null;
}

/**
 * The labels for one sign-in, in the order they happened: what identified the
 * account, then what was asked for on top.
 *
 * Empty for a session recorded before any of this existed, which the caller says
 * in its own words rather than being handed a label that claims more than is
 * known.
 */
export function describeSignIn(record: SignInRecord): string[] {
    return [
        record.method ? SIGN_IN_METHOD_LABELS[record.method] : null,
        record.secondFactor ? SECOND_FACTOR_LABELS[record.secondFactor] : null
    ].filter((label): label is string => label !== null);
}

/**
 * The same as one line, which is how every screen shows it.
 *
 * Says so when there is nothing to say. A session opened before this was recorded
 * would otherwise read as one that was let in with nothing on top of a password,
 * and on this screen that is the difference between a shrug and an alarm.
 */
export function signInSummary(record: SignInRecord): string {
    const labels = describeSignIn(record);
    return labels.length === 0 ? "Sign-in not recorded" : labels.join(" + ");
}
