/**
 * The public address, for the Polaris apps (lib/public-ip-access).
 *
 * `POST` exchanges an access link's token for the credential it grants - the
 * same value a browser gets as the `polaris.ip_access` cookie - which the app
 * keeps and sends as `X-Polaris-Ip-Access` from then on. An extension cannot
 * read a Set-Cookie header, so the credential comes back in the body.
 *
 * `GET`, with that credential, says which domain the instance has now, so an app
 * connected by the address can offer to move to it.
 *
 * Both are reachable on the public address because the edge lets a request
 * carrying the header through (`renderPublicIpConfig`); the app sends the link's
 * token in it on the first call. Rate-limited per address all the same.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/request-context";
import { rateLimit } from "@/lib/rate-limit-service";
import { IP_ACCESS_MAX_AGE_S } from "@/lib/public-ip-access-token";
import { DEFAULT_PUBLIC_IP_POLICY } from "@/lib/public-ip-policy";
import { carriedCredential, decidePublicIpRequest } from "@/lib/public-ip-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LIMIT = 30;
const WINDOW_MS = 60_000;

const OPEN = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "accept, content-type, x-polaris-ip-access",
    "cache-control": "no-store"
} as const;

const redeemSchema = z.object({ token: z.string().trim().min(1).max(512) });

export function OPTIONS(): Response {
    return new Response(null, { status: 204, headers: { ...OPEN, "access-control-max-age": "86400" } });
}

async function limited(): Promise<Response | null> {
    const result = await rateLimit(`ip-access:${(await clientIp()) ?? "unknown"}`, LIMIT, WINDOW_MS);
    if (result.ok) return null;
    return NextResponse.json(
        { error: "Too many requests. Try again in a minute." },
        { status: 429, headers: { ...OPEN, "retry-after": String(Math.ceil(result.retryAfterMs / 1000)) } }
    );
}

export async function POST(request: Request): Promise<Response> {
    const refused = await limited();
    if (refused) return refused;
    const parsed = redeemSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Paste the whole access link." }, { status: 400, headers: OPEN });
    const verdict = await decidePublicIpRequest({ credential: null, accessToken: parsed.data.token, ip: undefined, userAgent: undefined });
    if (verdict.action !== "grant") {
        return NextResponse.json(
            { error: "This access link has expired or was revoked. Ask an administrator for a new one." },
            { status: 403, headers: OPEN }
        );
    }
    return NextResponse.json({ credential: verdict.credential, maxAgeSeconds: IP_ACCESS_MAX_AGE_S }, { headers: OPEN });
}

export async function GET(request: Request): Promise<Response> {
    const refused = await limited();
    if (refused) return refused;
    const verdict = await decidePublicIpRequest(
        { credential: carriedCredential(request.headers), accessToken: null, ip: undefined, userAgent: undefined },
        { policy: DEFAULT_PUBLIC_IP_POLICY }
    );
    // Only a credential answers here: the policy's open and rules modes do not
    // need this route, and the domain is not something to tell a stranger.
    if (verdict.action !== "pass") return NextResponse.json({ error: "Not found" }, { status: 404, headers: OPEN });
    const { dashboardHosts } = await import("@/lib/domain-edge");
    const [domain] = await dashboardHosts();
    return NextResponse.json({ domain: domain ?? null }, { headers: OPEN });
}
