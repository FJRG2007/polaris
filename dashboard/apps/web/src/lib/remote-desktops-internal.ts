/**
 * The gate on the routes only the desktop gateway calls: a key in
 * `x-internal-key`, compared in constant time. Server-only.
 *
 * Two keys pass. The sidecar gateway inside this container sends the
 * instance's auth secret; the standalone gateway, which must never hold that
 * secret, sends the key on the volume the two share.
 */

import { timingSafeEqual } from "node:crypto";
import { ensureDesktopGatewayKey } from "@/lib/remote-desktops-gateway-key";

export async function safeInternalKey(request: Request): Promise<boolean> {
    const provided = request.headers.get("x-internal-key") ?? "";
    if (!provided) return false;
    const keys = [process.env.POLARIS_AUTH_SECRET ?? "", (await ensureDesktopGatewayKey()) ?? ""];
    // Every key compared, so the time taken does not say which one matched.
    return keys.map((key) => safeEqual(provided, key)).includes(true);
}

/** Constant-time compare that tolerates differing lengths; an empty key never matches. */
function safeEqual(provided: string, key: string): boolean {
    const a = Buffer.from(provided);
    const b = Buffer.from(key);
    return b.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}
