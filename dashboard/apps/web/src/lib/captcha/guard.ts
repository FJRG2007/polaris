/**
 * The server-side sign-in check. The widget in the browser is cosmetic: this is
 * the control, run on every endpoint listed in `GUARDED_AUTH_PATHS` and on the
 * credential server actions (recovery, invite codes, the OPAQUE sign-in start).
 *
 * Adaptive: the work a proof must show grows with the password failures counted
 * for the caller's address and for the account it names, in the rate-limit table
 * the rest of Polaris already uses (one-hour window).
 */

import { prisma } from "@polaris/db";
import { originIp } from "@polaris/core";
import { rateLimit } from "@/lib/rate-limit-service";
import { clampLevel, MAX_LEVEL, verifyPow } from "./pow";
import { getCaptchaConfig, verifyToken } from "./providers";
import { authPath, CAPTCHA_HEADER, CAPTCHA_REFUSED, decodeProof, GUARDED_AUTH_PATHS, PASSWORD_AUTH_PATHS, type CaptchaProof } from "./shared";

const FAILURE_WINDOW_MS = 60 * 60 * 1000;
/** Failures before the work starts to grow. */
const FREE_FAILURES = 3;
/** Extra levels asked of a proof that comes without the third-party token it should carry. */
export const MISSING_TOKEN_PENALTY = 2;

function failureKeys(ip: string | null, identifier: string | null): string[] {
    return [ip ? `captcha-fail:ip:${ip}` : null, identifier ? `captcha-fail:acct:${identifier.trim().toLowerCase()}` : null].filter(
        (key): key is string => key !== null
    );
}

/** The difficulty level the caller has earned. Never throws: a read error reads as level 0. */
export async function requiredLevel(ip: string | null, identifier: string | null, now: number = Date.now()): Promise<number> {
    const keys = failureKeys(ip, identifier);
    if (keys.length === 0) return 0;
    try {
        const rows = await prisma.rateLimitCounter.findMany({ where: { key: { in: keys } }, select: { count: true, windowStart: true } });
        const failures = Math.max(0, ...rows.filter((row) => now - row.windowStart.getTime() < FAILURE_WINDOW_MS).map((row) => row.count));
        return clampLevel(failures - FREE_FAILURES + 1);
    } catch {
        return 0;
    }
}

/** Count a failed password for the address and the account. Never throws. */
export async function noteCredentialFailure(ip: string | null, identifier: string | null): Promise<void> {
    await Promise.all(failureKeys(ip, identifier).map((key) => rateLimit(key, Number.MAX_SAFE_INTEGER, FAILURE_WINDOW_MS)));
}

export type CaptchaVerdict = { ok: true } | { ok: false; reason: "missing" | "invalid" | "expired" | "replayed" | "too-easy" | "token" };

/**
 * Whether a proof lets this request through. With a third-party provider the
 * token is verified first; when the provider cannot answer, the proof of work
 * that travels beside it decides (logged), and a request with no token at all
 * (the widget did not load: offline, blocked) must show more work.
 */
export async function checkCaptcha(input: {
    readonly proof: CaptchaProof | null;
    readonly ip: string | null;
    readonly identifier: string | null;
    readonly fetcher?: typeof fetch;
}): Promise<CaptchaVerdict> {
    const { proof, ip, identifier } = input;
    if (!proof) return { ok: false, reason: "missing" };
    const config = await getCaptchaConfig();
    let level = await requiredLevel(ip, identifier);
    if (config.provider !== "pow") {
        if (proof.token) {
            const outcome = await verifyToken(config, proof.token, ip, input.fetcher);
            if (outcome.kind === "pass") return { ok: true };
            if (outcome.kind === "fail") return { ok: false, reason: "token" };
            console.warn(`[captcha] ${config.provider} could not verify (${outcome.reason}); falling back to proof of work`);
        } else {
            console.warn(`[captcha] request without a ${config.provider} token; asking for more proof of work`);
            level = Math.min(MAX_LEVEL, level + MISSING_TOKEN_PENALTY);
        }
    }
    if (!proof.pow) return { ok: false, reason: "missing" };
    const verdict = await verifyPow(proof.pow, level);
    return verdict === "ok" ? { ok: true } : { ok: false, reason: verdict };
}

/** The JSON answer a refused better-auth request gets, in its own error shape. */
export function captchaRefusalResponse(reason: string): Response {
    return Response.json(
        { code: CAPTCHA_REFUSED, reason, message: "This browser could not be confirmed. Try again." },
        { status: 403, headers: { "cache-control": "no-store" } }
    );
}

/** The identifier a better-auth request names, for the per-account level. */
function identifierOf(body: unknown): string | null {
    if (!body || typeof body !== "object") return null;
    const value = (body as Record<string, unknown>).email ?? (body as Record<string, unknown>).username;
    return typeof value === "string" && value.length <= 320 ? value.trim().toLowerCase() : null;
}

/**
 * Run a guarded better-auth request: refuse it without a valid proof, and count
 * a refused password toward the next proof's difficulty.
 */
export async function guardAuthRequest(
    request: Request,
    countsFailures: boolean,
    run: (request: Request) => Promise<Response>
): Promise<Response> {
    const ip = originIp(request.headers) ?? null;
    const body = await request
        .clone()
        .json()
        .catch(() => null);
    const identifier = identifierOf(body);
    const verdict = await checkCaptcha({ proof: decodeProof(request.headers.get(CAPTCHA_HEADER)), ip, identifier });
    if (!verdict.ok) return captchaRefusalResponse(verdict.reason);
    const response = await run(request);
    if (countsFailures && (response.status === 401 || response.status === 403)) await noteCredentialFailure(ip, identifier);
    return response;
}

/**
 * better-auth's `credentialGuard`: POSTs to a guarded path need a proof, and a
 * refused password counts toward the next one; every other request (passkeys,
 * QR approval, SSO, magic-link verify, the second-factor step) passes untouched.
 */
export async function guardCredentialRequest(request: Request, run: (request: Request) => Promise<Response>): Promise<Response> {
    const path = authPath(request.url);
    if (request.method !== "POST" || !GUARDED_AUTH_PATHS.has(path)) return run(request);
    return guardAuthRequest(request, PASSWORD_AUTH_PATHS.has(path), run);
}
