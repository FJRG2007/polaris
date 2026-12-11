/**
 * Account password hashes.
 *
 * Every hash an installed Polaris holds in `Account.password` is
 * `<salt>:<key>`: a 16-byte salt as 32 hex characters, and scrypt (N=16384,
 * r=16, p=1, 64 bytes) of the NFKC-normalized password as 128 hex characters.
 * The salt enters scrypt as its hex text, not as the bytes it spells.
 *
 * Schemes are `PasswordScheme`s that recognize their own hashes. The legacy
 * form carries no marker, and any newer scheme writes `$<id>$...` - a `$` can
 * never begin a legacy hash, whose salt is hex - so both are told apart without
 * a column. `checkPassword` reports `outdated` when a password verified under a
 * scheme other than the current one, so the caller can store a fresh hash while
 * it still has the plaintext.
 */

import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

export interface PasswordScheme {
    /** Stable name, recorded in the migration ledger; never reused. */
    readonly id: string;
    owns(hash: string): boolean;
    hash(password: string): Promise<string>;
    verify(hash: string, password: string): Promise<boolean>;
}

const SCRYPT = { N: 16384, r: 16, p: 1, keyLength: 64 } as const;

function scryptKey(password: string, salt: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        scrypt(
            password.normalize("NFKC"),
            salt,
            SCRYPT.keyLength,
            { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 128 * SCRYPT.N * SCRYPT.r * 2 },
            (error, key) => (error ? reject(error) : resolve(key))
        );
    });
}

/** The legacy unmarked `<salt>:<key>` scrypt hash. */
export const SCRYPT_LEGACY: PasswordScheme = {
    id: "scrypt-n16384-r16-p1",
    owns: (hash) => !hash.startsWith("$"),
    hash: async (password) => {
        const salt = randomBytes(16).toString("hex");
        return `${salt}:${(await scryptKey(password, salt)).toString("hex")}`;
    },
    verify: async (hash, password) => {
        const [salt, key] = hash.split(":");
        if (!salt || !key) throw new Error("Invalid password hash");
        const derived = Buffer.from((await scryptKey(password, salt)).toString("hex"), "utf8");
        const stored = Buffer.from(key, "utf8");
        return derived.length === stored.length && timingSafeEqual(derived, stored);
    }
};

/** Schemes a hash is accepted in; the first is the one new hashes are written in. */
export const PASSWORD_SCHEMES: readonly PasswordScheme[] = [SCRYPT_LEGACY];

export function hashPassword(
    password: string,
    schemes: readonly PasswordScheme[] = PASSWORD_SCHEMES
): Promise<string> {
    return (schemes[0] as PasswordScheme).hash(password);
}

export interface PasswordCheck {
    readonly valid: boolean;
    /** Verified under a scheme other than the current one: hash it again. */
    readonly outdated: boolean;
}

/**
 * Whether `password` opens `hash`. A hash no scheme recognizes, or a legacy one
 * missing its salt or key, throws, as it always has: it is a broken record, not
 * a wrong password.
 */
export async function checkPassword(
    hash: string,
    password: string,
    schemes: readonly PasswordScheme[] = PASSWORD_SCHEMES
): Promise<PasswordCheck> {
    const scheme = schemes.find((candidate) => candidate.owns(hash));
    if (!scheme) throw new Error("Invalid password hash");
    const valid = await scheme.verify(hash, password);
    return { valid, outdated: valid && scheme !== schemes[0] };
}

/** `checkPassword` reduced to the yes or no most callers want. */
export async function verifyPassword(hash: string, password: string): Promise<boolean> {
    return (await checkPassword(hash, password)).valid;
}
