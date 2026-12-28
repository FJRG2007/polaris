/**
 * Whether a Wi-Fi password somebody is setting has already leaked.
 *
 * The same range query account passwords use (`passwordIsBreached`): only the
 * first five characters of the password's SHA-1 leave this server, and when the
 * service cannot be reached the answer is "not breached", exactly as for an
 * account - an outage elsewhere must never be what stops a network being set up.
 * The screen asks the same question as the password is typed; this is the copy
 * that decides.
 */

import { passwordIsBreached } from "@/lib/pwned-passwords";
import { wifiPasswordProblem, type WifiPasswordProblem } from "./wifi-password";

/** True when any of these passwords is in the corpus. Checks each one once. */
export async function anyWifiPasswordBreached(passwords: readonly string[]): Promise<boolean> {
    for (const password of new Set(passwords)) {
        if (password && (await passwordIsBreached(password))) return true;
    }
    return false;
}

/** One password being set, and what it protects. */
export interface TypedWifiPassword {
    readonly password: string;
    readonly identity: readonly (string | null | undefined)[];
}

/**
 * The first thing wrong with any of these, or null: the account password rules,
 * then the breach corpus. Every path that saves a Wi-Fi password asks this.
 */
export async function wifiPasswordsRefusal(
    typed: readonly TypedWifiPassword[]
): Promise<WifiPasswordProblem | "wifiBreached" | null> {
    for (const one of typed) {
        const problem = wifiPasswordProblem(one.password, one.identity);
        if (problem) return problem;
    }
    return (await anyWifiPasswordBreached(typed.map((one) => one.password))) ? "wifiBreached" : null;
}
