/**
 * The gate on the routes only the desktop gateway calls: the instance's auth
 * secret in `x-internal-key`, compared in constant time. Server-only.
 */

import { timingSafeEqual } from "node:crypto";

export function safeInternalKey(request: Request): boolean {
    const secret = process.env.POLARIS_AUTH_SECRET ?? "";
    const provided = Buffer.from(request.headers.get("x-internal-key") ?? "");
    const expected = Buffer.from(secret);
    return secret.length > 0 && provided.length === expected.length && timingSafeEqual(provided, expected);
}
