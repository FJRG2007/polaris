/**
 * Download the local CA root certificate so a device can install it as a trust
 * anchor and stop seeing the browser warning on polaris.local. Public material (the
 * root cert, never the CA private key), so it needs no account: a till or a phone
 * being set up for the first time has none yet, and the same fingerprint is
 * already public in `GET /api/instance`. Rate-limited per address to keep it off
 * scanners. Served as a .crt attachment.
 */

import { clientIp } from "@/lib/request-context";
import { rateLimit } from "@/lib/rate-limit-service";
import { readLocalCaRoot } from "@/lib/local-ca-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LIMIT = 20;
const WINDOW_MS = 60 * 60_000;

export async function GET(): Promise<Response> {
    const limited = await rateLimit(`local-ca:${(await clientIp()) ?? "unknown"}`, LIMIT, WINDOW_MS);
    if (!limited.ok) {
        return new Response("Too many requests. Try again later.", {
            status: 429,
            headers: { "retry-after": String(Math.ceil(limited.retryAfterMs / 1000)) }
        });
    }
    const pem = await readLocalCaRoot();
    if (!pem) return new Response("The local certificate authority is not available yet.", { status: 404 });
    return new Response(pem, {
        headers: {
            "content-type": "application/x-x509-ca-cert",
            "content-disposition": 'attachment; filename="polaris-local-ca.crt"'
        }
    });
}
