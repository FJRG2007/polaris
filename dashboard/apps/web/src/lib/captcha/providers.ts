/**
 * Which check this instance runs, and the server-side verification of the
 * third-party ones. Stored in the Setting table (secret sealed), so an install
 * that never opened Management > Security runs the built-in proof of work.
 *
 * Verification endpoints (see docs/auth-captcha.md for sources):
 * - hCaptcha: POST https://api.hcaptcha.com/siteverify, form `secret`, `response`,
 *   `remoteip`, `sitekey`; answers `{ success, "error-codes" }`.
 * - Cloudflare Turnstile: POST https://challenges.cloudflare.com/turnstile/v0/siteverify,
 *   form `secret`, `response`, `remoteip`; answers `{ success, "error-codes" }`.
 * - reCAPTCHA Enterprise: POST https://recaptchaenterprise.googleapis.com/v1/projects/{project}/assessments?key={apiKey},
 *   JSON `{ event: { token, siteKey, expectedAction, userIpAddress } }`; answers
 *   `{ tokenProperties: { valid, action, invalidReason }, riskAnalysis: { score } }`.
 *
 * Every verification sorts its outcome into pass, fail (the token is bad: refuse)
 * and unavailable (the provider could not answer, or our keys are wrong: fall
 * back to the proof of work and log it), so a provider outage never locks anybody
 * out and never waves a request through either.
 */

import { z } from "zod";
import { seal, unseal } from "./secrets";
import { getSetting, setSetting } from "@/lib/setting-store";
import { CAPTCHA_PROVIDERS, type CaptchaProvider } from "./shared";

const CONFIG_KEY = "captcha.provider";
const VERIFY_TIMEOUT_MS = 5_000;
/** reCAPTCHA Enterprise scores below this read as a bot (Google's suggested default). */
export const RECAPTCHA_MIN_SCORE = 0.5;
export const RECAPTCHA_ACTION = "polaris_sign_in";

export interface CaptchaConfig {
    readonly provider: CaptchaProvider;
    readonly siteKey: string | null;
    readonly projectId: string | null;
    readonly secret: string | null;
}

export const POW_CONFIG: CaptchaConfig = { provider: "pow", siteKey: null, projectId: null, secret: null };

const stored = z.object({
    provider: z.enum(CAPTCHA_PROVIDERS),
    siteKey: z.string().nullable(),
    projectId: z.string().nullable(),
    secret: z.unknown().nullable()
});

/** Keys typed in the admin screen: trimmed, bounded, and only characters keys use. */
const keyText = z.string().trim().min(1).max(512).regex(/^[A-Za-z0-9_\-.:]+$/);

export const captchaConfigInput = z.discriminatedUnion("provider", [
    z.object({ provider: z.literal("pow") }).strict(),
    z.object({ provider: z.literal("hcaptcha"), siteKey: keyText, secret: keyText.optional() }).strict(),
    z.object({ provider: z.literal("turnstile"), siteKey: keyText, secret: keyText.optional() }).strict(),
    z
        .object({ provider: z.literal("recaptcha-enterprise"), siteKey: keyText, projectId: keyText, secret: keyText.optional() })
        .strict()
]);
export type CaptchaConfigInput = z.infer<typeof captchaConfigInput>;

let cached: { at: number; value: CaptchaConfig } | null = null;

export function forgetCaptchaConfig(): void {
    cached = null;
}

/** The configured check; the proof of work when nothing (readable) is stored. */
export async function getCaptchaConfig(now: number = Date.now()): Promise<CaptchaConfig> {
    if (cached && now - cached.at < 15_000) return cached.value;
    let value = POW_CONFIG;
    try {
        const raw = await getSetting(CONFIG_KEY);
        const parsed = raw ? stored.safeParse(JSON.parse(raw)) : null;
        if (parsed?.success && parsed.data.provider !== "pow") {
            const secret = unseal(parsed.data.secret);
            // A secret the master key no longer opens cannot verify anything: run
            // the built-in check rather than refuse every sign-in.
            if (secret && parsed.data.siteKey) {
                value = { provider: parsed.data.provider, siteKey: parsed.data.siteKey, projectId: parsed.data.projectId, secret };
            } else console.error("[captcha] stored provider secret does not open; using proof of work");
        }
    } catch (caught) {
        console.error("[captcha] could not read the configured provider; using proof of work", caught);
    }
    cached = { at: now, value };
    return value;
}

export async function saveCaptchaConfig(config: CaptchaConfig): Promise<void> {
    await setSetting(
        CONFIG_KEY,
        JSON.stringify({
            provider: config.provider,
            siteKey: config.siteKey,
            projectId: config.projectId,
            secret: config.secret ? seal(config.secret) : null
        })
    );
    forgetCaptchaConfig();
}

export type VerifyOutcome = { kind: "pass" } | { kind: "fail"; reason: string } | { kind: "unavailable"; reason: string };

const siteverifyAnswer = z.object({ success: z.boolean(), "error-codes": z.array(z.string()).optional() }).passthrough();
const assessmentAnswer = z
    .object({
        tokenProperties: z.object({ valid: z.boolean().optional(), action: z.string().optional(), invalidReason: z.string().optional() }).optional(),
        riskAnalysis: z.object({ score: z.number().optional() }).optional()
    })
    .passthrough();

/** Error codes that mean our configuration is wrong, not the visitor's token. */
const CONFIG_ERRORS = new Set(["missing-input-secret", "invalid-input-secret", "sitekey-secret-mismatch", "invalid-or-already-seen-sitekey"]);

type Fetcher = typeof fetch;

async function post(fetcher: Fetcher, url: string, init: RequestInit): Promise<{ status: number; body: unknown } | null> {
    try {
        const response = await fetcher(url, { ...init, signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS), cache: "no-store" });
        const body = await response.json().catch(() => null);
        return { status: response.status, body };
    } catch {
        return null;
    }
}

const SITEVERIFY: Record<"hcaptcha" | "turnstile", string> = {
    hcaptcha: "https://api.hcaptcha.com/siteverify",
    turnstile: "https://challenges.cloudflare.com/turnstile/v0/siteverify"
};

/** Verify a widget token with the configured provider. */
export async function verifyToken(
    config: CaptchaConfig,
    token: string,
    remoteIp: string | null,
    fetcher: Fetcher = fetch
): Promise<VerifyOutcome> {
    if (config.provider === "pow" || !config.secret || !config.siteKey) return { kind: "unavailable", reason: "not-configured" };
    if (config.provider === "recaptcha-enterprise") {
        if (!config.projectId) return { kind: "unavailable", reason: "not-configured" };
        const url = `https://recaptchaenterprise.googleapis.com/v1/projects/${encodeURIComponent(config.projectId)}/assessments?key=${encodeURIComponent(config.secret)}`;
        const answer = await post(fetcher, url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                event: { token, siteKey: config.siteKey, expectedAction: RECAPTCHA_ACTION, ...(remoteIp ? { userIpAddress: remoteIp } : {}) }
            })
        });
        if (!answer || answer.status >= 500) return { kind: "unavailable", reason: answer ? `http-${answer.status}` : "network" };
        if (answer.status !== 200) return { kind: "unavailable", reason: `http-${answer.status}` };
        const parsed = assessmentAnswer.safeParse(answer.body);
        if (!parsed.success) return { kind: "unavailable", reason: "unreadable" };
        const props = parsed.data.tokenProperties;
        if (!props?.valid) return { kind: "fail", reason: props?.invalidReason ?? "invalid" };
        if (props.action !== RECAPTCHA_ACTION) return { kind: "fail", reason: "action-mismatch" };
        const score = parsed.data.riskAnalysis?.score ?? 0;
        return score >= RECAPTCHA_MIN_SCORE ? { kind: "pass" } : { kind: "fail", reason: "low-score" };
    }
    const form = new URLSearchParams({ secret: config.secret, response: token });
    if (remoteIp) form.set("remoteip", remoteIp);
    if (config.provider === "hcaptcha") form.set("sitekey", config.siteKey);
    const answer = await post(fetcher, SITEVERIFY[config.provider], {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: form.toString()
    });
    if (!answer || answer.status >= 500) return { kind: "unavailable", reason: answer ? `http-${answer.status}` : "network" };
    const parsed = siteverifyAnswer.safeParse(answer.body);
    if (!parsed.success) return { kind: "unavailable", reason: "unreadable" };
    if (parsed.data.success) return { kind: "pass" };
    const codes = parsed.data["error-codes"] ?? [];
    if (codes.some((code) => CONFIG_ERRORS.has(code))) return { kind: "unavailable", reason: codes.join(",") };
    return { kind: "fail", reason: codes.join(",") || "invalid" };
}

export type KeyTest = "ok" | "bad-secret" | "unreachable";

/**
 * Check typed keys before they are saved, by verifying a token that cannot be
 * valid: every provider then answers "bad token" for good keys and "bad secret"
 * (or an authorization error) for bad ones. The site key itself can only be
 * proven by a real widget, which the first sign-in does.
 */
export async function testCaptchaKeys(config: CaptchaConfig, fetcher: Fetcher = fetch): Promise<KeyTest> {
    if (config.provider === "pow") return "ok";
    const outcome = await verifyToken(config, "polaris-key-test", null, fetcher);
    if (outcome.kind === "fail") return "ok";
    if (outcome.kind === "pass") return "ok";
    return outcome.reason === "network" || outcome.reason.startsWith("http-5") ? "unreachable" : "bad-secret";
}
