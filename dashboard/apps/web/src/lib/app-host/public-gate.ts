/**
 * The signed cookie that remembers somebody typed an app's page password: the
 * same one share links use, tied to the hash so a new password asks again.
 *
 * Server-only.
 */

import { loadEnv } from "@polaris/config";
import { signUnlock, verifyUnlock } from "@/lib/link-guards";

export async function sign(scope: string, id: string, passwordHash: string): Promise<string> {
    return signUnlock(scope, id, { passwordHash }, loadEnv().POLARIS_AUTH_SECRET);
}

export async function verify(
    scope: string,
    id: string,
    value: string | undefined,
    passwordHash: string
): Promise<boolean> {
    return verifyUnlock(scope, id, value, { passwordHash }, loadEnv().POLARIS_AUTH_SECRET);
}
