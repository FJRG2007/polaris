/**
 * Checking an account of this Polaris at the guest portal, with no dashboard
 * session at all: the portal is a server-rendered page a phone reaches before it
 * has internet, so all it may learn is "this person is who the account says".
 *
 * Two steps. The first takes the email and the password; when the account has a
 * second factor it answers with a short-lived signed challenge instead of letting
 * the guest in, and the second step takes that challenge plus an authenticator or
 * recovery code. The challenge proves only that the password was right a moment
 * ago, for this account on this network, so it can sit in the page.
 *
 * Every refusal is the same refusal: a wrong email, a wrong password, a banned
 * or locked account and a passwordless one read alike, and an unknown email costs
 * the same work as a known one, so neither the words nor the clock say which
 * accounts exist. Pure of the database: everything it reads comes through
 * `AccountDeps`, so each refusal is asserted without one.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export interface AccountRow {
    readonly id: string;
    readonly name: string;
    readonly email: string;
    readonly bannedAt: Date | null;
    readonly twoFactorEnabled: boolean;
}

export interface AccountDeps {
    byEmail(email: string): Promise<AccountRow | null>;
    byId(id: string): Promise<AccountRow | null>;
    /** The account's password opens. False for no password too. */
    password(userId: string, password: string): Promise<boolean>;
    /** The work of a password check, for an email nobody has. */
    burn(password: string): Promise<void>;
    /** Whether the account is shut down (lockdown) or only opens with a passkey. */
    closed(userId: string): Promise<boolean>;
    totp(userId: string, code: string): Promise<boolean>;
    /** Spends a recovery code: true once, for a code the account still holds. */
    recovery(userId: string, code: string): Promise<boolean>;
    /** Counts one attempt; false once the limit is over. */
    allow(key: string, limit: number, windowMs: number): Promise<boolean>;
    secret(): string;
    now(): number;
}

export type AccountOutcome =
    | { readonly kind: "in"; readonly user: Pick<AccountRow, "id" | "name" | "email"> }
    | { readonly kind: "code"; readonly challenge: string }
    | { readonly kind: "refused" }
    | { readonly kind: "limited" }
    | { readonly kind: "badCode" };

/** A guess at one account counts the same wherever it comes from. */
export const ACCOUNT_ATTEMPTS = { limit: 10, windowMs: 600_000 } as const;
export const CHALLENGE_MS = 300_000;

const digest = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 32);

export const accountLimitKey = (accountKey: string) => `portal:account:acct:${digest(accountKey)}`;

interface Ref {
    readonly r: string;
    readonly n: string;
}

function sign(secret: string, userId: string, ref: Ref, expires: number): string {
    return createHmac("sha256", secret)
        .update(`polaris-portal-account\n${userId}\n${ref.r}\n${ref.n}\n${expires}`)
        .digest("base64url");
}

export function makeChallenge(deps: AccountDeps, userId: string, ref: Ref): string {
    const expires = deps.now() + CHALLENGE_MS;
    return `${userId}.${expires}.${sign(deps.secret(), userId, ref, expires)}`;
}

/** The account a challenge was made for, or null when it is forged, for another network, or old. */
export function readChallenge(deps: AccountDeps, challenge: string, ref: Ref): string | null {
    const [userId, stamp, mac, ...extra] = challenge.split(".");
    const expires = Number(stamp);
    if (!userId || !mac || extra.length > 0 || !Number.isSafeInteger(expires)) return null;
    if (expires <= deps.now()) return null;
    const want = Buffer.from(sign(deps.secret(), userId, ref, expires));
    const have = Buffer.from(mac);
    return want.length === have.length && timingSafeEqual(want, have) ? userId : null;
}

/** An account that may sign in at a portal: not banned, not shut down, not passkey-only. */
async function standing(deps: AccountDeps, row: AccountRow): Promise<boolean> {
    return row.bannedAt === null && !(await deps.closed(row.id));
}

const isAuthenticatorCode = (code: string) => /^\d{6}$/.test(code);

export async function signInAccount(
    step:
        | { readonly action: "account"; readonly email: string; readonly password: string }
        | { readonly action: "account-code"; readonly challenge: string; readonly code: string },
    ref: Ref,
    deps: AccountDeps
): Promise<AccountOutcome> {
    if (step.action === "account") {
        if (!(await deps.allow(accountLimitKey(step.email), ACCOUNT_ATTEMPTS.limit, ACCOUNT_ATTEMPTS.windowMs)))
            return { kind: "limited" };
        const row = await deps.byEmail(step.email);
        if (!row) {
            await deps.burn(step.password);
            return { kind: "refused" };
        }
        const right = await deps.password(row.id, step.password);
        if (!right || !(await standing(deps, row))) return { kind: "refused" };
        return row.twoFactorEnabled
            ? { kind: "code", challenge: makeChallenge(deps, row.id, ref) }
            : { kind: "in", user: { id: row.id, name: row.name, email: row.email } };
    }
    const userId = readChallenge(deps, step.challenge, ref);
    if (!userId) return { kind: "refused" };
    if (!(await deps.allow(accountLimitKey(userId), ACCOUNT_ATTEMPTS.limit, ACCOUNT_ATTEMPTS.windowMs)))
        return { kind: "limited" };
    const row = await deps.byId(userId);
    if (!row || !(await standing(deps, row))) return { kind: "refused" };
    const right = isAuthenticatorCode(step.code)
        ? await deps.totp(row.id, step.code)
        : await deps.recovery(row.id, step.code);
    return right
        ? { kind: "in", user: { id: row.id, name: row.name, email: row.email } }
        : { kind: "badCode" };
}
