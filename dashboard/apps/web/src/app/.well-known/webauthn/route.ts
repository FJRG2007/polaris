/**
 * `/.well-known/webauthn`: the other hosts this instance answers on, so a
 * passkey made under the main host also works on them in a browser that reads
 * the list (WebAuthn Related Origin Requests). Public by design - it names hosts
 * anyone can already reach - and computed from the live host list on each
 * request, so adding or removing a domain changes it without a restart.
 *
 * The browser fetches it from the main host only, but every host answers alike:
 * the list is the instance's, not the address's.
 */

import { relatedOrigins } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const { origins } = await relatedOrigins();
    // `application/json` exactly is what the specification requires; a short
    // cache keeps a removed host from being honored for long.
    return Response.json({ origins }, { headers: { "Cache-Control": "public, max-age=300" } });
}
