/**
 * A site's visitor id: the browser's fingerprint, keyed for that one site.
 *
 * The page sends the SHA-256 digests the sign-in collectors produce
 * (`session-risk/fingerprint-collectors.cjs`). Here they are keyed with an HMAC
 * whose key is derived per site from the `analytics-visitor` purpose key - the
 * same HKDF scheme the session risk engine uses - so the same browser has a
 * different id on every site, and none of them matches what an account's own
 * fingerprint is stored as. The id is stable across days and cannot be turned
 * back into the parts. Server-only.
 */

import { createHmac, hkdfSync } from "node:crypto";
import { riskKey } from "@/lib/session-risk/keys";

const keys = new Map<string, Buffer>();

function siteKey(siteId: string): Buffer {
    let key = keys.get(siteId);
    if (!key) {
        key = Buffer.from(hkdfSync("sha512", riskKey("analytics-visitor"), siteId, "polaris:analytics-visitor", 32));
        if (keys.size > 5000) keys.clear();
        keys.set(siteId, key);
    }
    return key;
}

/** The visitor id for a fingerprint on a site: 32 characters, base64url. */
export function visitorKeyFor(siteId: string, fingerprint: string): string {
    return createHmac("sha256", siteKey(siteId)).update(fingerprint, "utf8").digest("base64url").slice(0, 32);
}
