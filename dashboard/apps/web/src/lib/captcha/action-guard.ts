/**
 * The sign-in check for server actions and route handlers that take a credential
 * from somebody not signed in, where the proof travels as a field rather than
 * the better-auth header.
 */

import { decodeProof } from "./shared";
import { clientIp } from "@/lib/request-context";
import { getTranslations } from "@/lib/i18n/request";
import { checkCaptcha, noteCredentialFailure } from "./guard";

/** Null when the proof lets the request through; otherwise the sentence to show. */
export async function captchaRefusal(proof: unknown, identifier: string | null = null): Promise<string | null> {
    const verdict = await checkCaptcha({ proof: decodeProof(proof), ip: (await clientIp()) ?? null, identifier });
    if (verdict.ok) return null;
    const t = await getTranslations("auth");
    return t("captcha.refused");
}

/** Count a failed attempt (a wrong code, a wrong answer) toward the next proof's difficulty. */
export async function noteActionFailure(identifier: string | null = null): Promise<void> {
    await noteCredentialFailure((await clientIp()) ?? null, identifier);
}
