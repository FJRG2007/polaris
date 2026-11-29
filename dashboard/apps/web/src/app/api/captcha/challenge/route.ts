/**
 * Hands out a sign-in check: which provider runs in the browser, its public site
 * key, and a fresh proof-of-work challenge at the difficulty this address (and
 * the account it is about to name) has earned. Public, like the sign-in page;
 * throttled per address so it cannot be used to fill the spent-challenge table.
 */

import { NextResponse } from "next/server";
import { clientIp } from "@/lib/request-context";
import { MISSING_TOKEN_PENALTY, requiredLevel } from "@/lib/captcha/guard";
import { rateLimit } from "@/lib/rate-limit-service";
import { createPowChallenge } from "@/lib/captcha/pow";
import { getCaptchaConfig } from "@/lib/captcha/providers";
import { challengeRequestSchema, type CaptchaChallengeResponse } from "@/lib/captcha/shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PER_MINUTE = 60;

export async function POST(request: Request): Promise<Response> {
    const parsed = challengeRequestSchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const ip = (await clientIp()) ?? null;
    const throttle = await rateLimit(`captcha-challenge:${ip ?? "unknown"}`, PER_MINUTE, 60_000);
    if (!throttle.ok) {
        return NextResponse.json(
            { error: "rate-limited" },
            { status: 429, headers: { "retry-after": String(Math.ceil(throttle.retryAfterMs / 1000)) } }
        );
    }
    const [config, level] = await Promise.all([getCaptchaConfig(), requiredLevel(ip, parsed.data.identifier ?? null)]);
    // Without the widget's token the server asks for more work (guard.ts), so
    // the challenge for that case is handed out at the level it will be held to.
    const penalty = parsed.data.withoutToken && config.provider !== "pow" ? MISSING_TOKEN_PENALTY : 0;
    const body: CaptchaChallengeResponse = {
        provider: config.provider,
        siteKey: config.siteKey,
        pow: await createPowChallenge(level + penalty)
    };
    return NextResponse.json(body, { headers: { "cache-control": "no-store" } });
}
