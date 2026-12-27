/**
 * What a password field accepts, and what a "Generate" button makes for it.
 *
 * A password for a Wi-Fi network and one for an account are not the same thing:
 * a WPA passphrase is at most 63 printable ASCII characters and gets typed on a TV
 * remote, an account password goes to 256 and is pasted from a manager. Both ask
 * for the same shortest length. One
 * small object per context carries the range the field enforces and the shape of
 * what is generated, so the field never guesses and the generator can never make
 * something its own form then refuses.
 *
 * The random draw is `generatePassword` (uniform, no modulo bias); this file only
 * says what to ask it for.
 */

import { MIN_PASSWORD_LENGTH } from "./password-safety.js";
import { generatePassword, PASSWORD_DEFAULTS, type PasswordWanted } from "./password-generator.js";

export interface PasswordPolicy {
    /** Shortest and longest the field accepts, as its own validation says. */
    readonly minLength: number;
    readonly maxLength: number;
    /** What to generate. Always inside the range above. */
    readonly wanted: PasswordWanted;
}

/** The contexts a field can name. */
export type PasswordPolicyName = "account" | "wifi" | "readable" | "generic";

export const PASSWORD_POLICIES: Readonly<Record<PasswordPolicyName, PasswordPolicy>> = {
    /** `passwordField` in the auth schemas: 10 to 256, anything printable. */
    account: {
        minLength: 10,
        maxLength: 256,
        wanted: { ...PASSWORD_DEFAULTS, length: 20, avoidAmbiguous: false }
    },
    /**
     * WPA2/WPA3 personal: up to 63 printable ASCII, no shorter than an account's. Letters and digits only, minus
     * the characters that read as each other, so a person can type it on a TV or a
     * console: 20 characters of that is well over 100 bits and has no symbol key
     * to hunt for.
     */
    wifi: {
        minLength: MIN_PASSWORD_LENGTH,
        maxLength: 63,
        wanted: {
            length: 20,
            lowercase: true,
            uppercase: true,
            digits: true,
            symbols: false,
            minDigits: 2,
            avoidAmbiguous: true
        }
    },
    /**
     * For a password somebody reads out or copies by hand and that an account
     * form accepts: a share link's passphrase, a mailbox, a temporary password.
     * Same alphabet as `wifi`, a little shorter.
     */
    readable: {
        minLength: 10,
        maxLength: 256,
        wanted: {
            length: 16,
            lowercase: true,
            uppercase: true,
            digits: true,
            symbols: false,
            minDigits: 2,
            avoidAmbiguous: true
        }
    },
    generic: {
        minLength: 8,
        maxLength: 128,
        wanted: PASSWORD_DEFAULTS
    }
};

/** A policy by name, or the object itself when a caller has its own. */
export function resolvePasswordPolicy(
    policy: PasswordPolicyName | PasswordPolicy | undefined
): PasswordPolicy {
    if (policy === undefined) return PASSWORD_POLICIES.generic;
    return typeof policy === "string" ? PASSWORD_POLICIES[policy] : policy;
}

/**
 * A fresh password for this policy, or null when the policy asks for something
 * that cannot be made (a length outside what the generator supports).
 */
export function generatePasswordFor(
    policy: PasswordPolicyName | PasswordPolicy | undefined
): string | null {
    const { wanted, minLength, maxLength } = resolvePasswordPolicy(policy);
    const length = Math.min(Math.max(wanted.length, minLength), maxLength);
    return generatePassword({ ...wanted, length });
}
