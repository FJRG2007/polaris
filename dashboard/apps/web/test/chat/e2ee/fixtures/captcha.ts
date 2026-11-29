/**
 * The sign-in check as the OPAQUE suites see it. Its own behaviour is tested in
 * test/auth/captcha; here the browser always earns the fixture proof, and the
 * server lets a request through only when that exact proof came with it, so a
 * client path that forgets to send it fails the suite.
 */

import { CAPTCHA_HEADER, encodeProof, type CaptchaProof } from "@/lib/captcha/shared";

export const FIXTURE_PROOF = encodeProof({ token: "fixture-proof" });

/** The header a caller that earned a proof sends. */
export const PROOF_HEADERS: Readonly<Record<string, string>> = { [CAPTCHA_HEADER]: FIXTURE_PROOF };

export const captchaClientMock = { captchaProof: async () => FIXTURE_PROOF };

export const captchaGuardMock = {
    checkCaptcha: async ({ proof }: { proof: CaptchaProof | null }) =>
        proof?.token === "fixture-proof" ? { ok: true } : { ok: false, reason: proof ? "token" : "missing" }
};
