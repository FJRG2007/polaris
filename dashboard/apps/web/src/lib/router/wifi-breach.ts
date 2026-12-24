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

/** True when any of these passwords is in the corpus. Checks each one once. */
export async function anyWifiPasswordBreached(passwords: readonly string[]): Promise<boolean> {
    for (const password of new Set(passwords)) {
        if (password && (await passwordIsBreached(password))) return true;
    }
    return false;
}
