/**
 * What the browser and the server agree on about the sign-in check: the header a
 * proof travels in, its shape, and which auth endpoints demand one. Client-safe:
 * no server imports.
 */

import { z } from "zod";

/** The header a better-auth request carries its proof in. */
export const CAPTCHA_HEADER = "x-polaris-captcha";

/** The error code an endpoint answers with when the check refused the request. */
export const CAPTCHA_REFUSED = "CAPTCHA_REFUSED";

export const CAPTCHA_PROVIDERS = ["pow", "hcaptcha", "recaptcha-enterprise", "turnstile"] as const;
export type CaptchaProvider = (typeof CAPTCHA_PROVIDERS)[number];

/**
 * The better-auth endpoints an unauthenticated caller can use to guess or probe a
 * credential, or to make Polaris send mail. Every other sign-in carries its own
 * proof: a passkey, a QR approval from a signed-in device, an identity provider,
 * an emailed link's token, or a second-factor challenge cookie.
 */
export const GUARDED_AUTH_PATHS: ReadonlySet<string> = new Set([
    "/sign-in/email",
    "/sign-in/username",
    "/sign-in/magic-link",
    "/sign-in/email-otp",
    "/sign-up/email",
    "/forget-password",
    "/request-password-reset",
    "/email-otp/send-verification-otp"
]);

/** The guarded paths that check a password, whose failures make the next proof harder. */
export const PASSWORD_AUTH_PATHS: ReadonlySet<string> = new Set(["/sign-in/email", "/sign-in/username"]);

/** The better-auth path of a request URL, without the `/api/auth` mount. */
export function authPath(url: string): string {
    const pathname = /^https?:/.test(url) ? new URL(url).pathname : (url.split("?")[0] ?? "");
    const at = pathname.indexOf("/api/auth");
    return at === -1 ? pathname : pathname.slice(at + "/api/auth".length) || "/";
}

const powChallenge = z.object({
    parameters: z
        .object({
            algorithm: z.string().max(32),
            nonce: z.string().max(128),
            salt: z.string().max(128),
            cost: z.number().int().positive(),
            keyLength: z.number().int().positive().max(64),
            keyPrefix: z.string().max(128),
            keySignature: z.string().max(256).optional(),
            memoryCost: z.number().optional(),
            parallelism: z.number().optional(),
            expiresAt: z.number().optional(),
            data: z.record(z.union([z.string().max(64), z.number(), z.boolean(), z.null()])).optional()
        })
        .strict(),
    signature: z.string().min(1).max(256)
});

const powPayload = z.object({
    challenge: powChallenge,
    solution: z.object({
        counter: z.number().int().nonnegative(),
        derivedKey: z.string().max(256),
        time: z.number().optional()
    })
});

export type PowChallenge = z.infer<typeof powChallenge>;
export type PowPayload = z.infer<typeof powPayload>;

/** A proof: the proof of work, the third-party widget's token, or both. */
export const captchaProofSchema = z
    .object({ pow: powPayload.optional(), token: z.string().min(1).max(4096).optional() })
    .strict();

export type CaptchaProof = z.infer<typeof captchaProofSchema>;

/** Header-safe encoding of a proof (base64url of its JSON). */
export function encodeProof(proof: CaptchaProof): string {
    const bytes = new TextEncoder().encode(JSON.stringify(proof));
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The proof inside a header value, or null for anything that is not one. */
export function decodeProof(value: unknown): CaptchaProof | null {
    if (typeof value !== "string" || value.length === 0 || value.length > 16_384) return null;
    try {
        const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
        const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
        const parsed = captchaProofSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** What the challenge endpoint answers: the provider to run and the work to do. */
export interface CaptchaChallengeResponse {
    readonly provider: CaptchaProvider;
    readonly siteKey: string | null;
    readonly pow: PowChallenge;
}

/**
 * `withoutToken`: the third-party widget gave no token (blocked, offline), so the
 * proof of work alone must carry the request and is handed out that much harder.
 */
export const challengeRequestSchema = z
    .object({ identifier: z.string().trim().toLowerCase().max(320).optional(), withoutToken: z.boolean().optional() })
    .strict();

/** Keys typed in the admin screen: trimmed, bounded, and only characters keys use. */
const keyText = z.string().trim().min(1).max(512).regex(/^[A-Za-z0-9_\-.:]+$/);

/**
 * What the admin screen saves. A secret left out keeps the one already stored
 * for the same provider; switching provider needs a new one (actions enforce it).
 */
export const captchaConfigInput = z.discriminatedUnion("provider", [
    z.object({ provider: z.literal("pow") }).strict(),
    z.object({ provider: z.literal("hcaptcha"), siteKey: keyText, secret: keyText.optional() }).strict(),
    z.object({ provider: z.literal("turnstile"), siteKey: keyText, secret: keyText.optional() }).strict(),
    z
        .object({ provider: z.literal("recaptcha-enterprise"), siteKey: keyText, projectId: keyText, secret: keyText.optional() })
        .strict()
]);
export type CaptchaConfigInput = z.infer<typeof captchaConfigInput>;
