// POST /api/v1/watch/authorize - a watch asking to be added: the TV's device-code
// exchange, approved at /account/watch by somebody already signed in.
import { openCliSignIn } from "@/lib/cli/sign-in";
import { pairBody } from "@/lib/polar/wrist/shapes";
import { rateLimit } from "@/lib/rate-limit-service";
import { wristAnswer, wristBody, wristError } from "@/lib/polar/wrist/auth";
import { clientHost, clientIp, clientUserAgent, hashForLog } from "@/lib/request-context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
    const ip = await clientIp();
    const throttle = await rateLimit(`watch-authorize:${hashForLog(ip) ?? "unknown"}`, 10, 10 * 60 * 1000);
    if (!throttle.ok) return wristError(429, "slow_down");
    const asked = await wristBody(request, pairBody).catch(() => null);
    if (!asked) return wristError(400, "invalid");
    const opened = await openCliSignIn(
        {
            deviceName: asked.deviceName,
            clientVersion: asked.clientVersion ?? null,
            scopes: [],
            kind: "watch",
            requestIp: ip ?? null,
            requestUserAgent: (await clientUserAgent()) ?? null,
            requestHost: (await clientHost()) ?? null
        },
        (size) => crypto.getRandomValues(new Uint8Array(size))
    );
    if (!opened) return wristError(503, "busy");
    return wristAnswer({
        userCode: opened.userCode,
        deviceCode: opened.deviceCode,
        expiresAt: opened.expiresAt.toISOString(),
        pollMs: opened.pollMs,
        verificationPath: "/account/watch"
    });
}
