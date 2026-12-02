/**
 * GET /api/v1/me/avatar - the face of the account an API key acts as.
 *
 * For clients that hold a key rather than a browser session (Polaris Terminal
 * draws it in its tab bar). Only the key's own account, so no privacy rule
 * applies: a person may always see their own photo. No photo, or one the
 * storage could not hand over right now, is 204, and the client draws initials.
 *
 * `Accept: image/png` gets a PNG for a photo kept in a format the reader did
 * not name, the same rendition the browser route offers.
 */

import { resolveAvatar } from "@/lib/avatar-service";
import { requireApiKey } from "@/lib/api-key-auth";
import { withKeyUsage } from "@/lib/api-usage/recorder";
import { avatarRendition } from "@/lib/avatar-rendition";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE = "private, no-cache";

function noPicture(): Response {
    return new Response(null, { status: 204, headers: { "Cache-Control": "private, no-store" } });
}

export const GET = withKeyUsage(async (request: Request): Promise<Response> => {
    const principal = await requireApiKey(request);
    if (principal instanceof Response) return principal;

    const { picture } = await resolveAvatar(principal.userId);
    if (!picture) return noPicture();

    const rendition = avatarRendition(request.headers.get("accept"), picture.mime);
    const etag = rendition ? `${picture.etag.slice(0, -1)}-${rendition.suffix}"` : picture.etag;
    if (request.headers.get("if-none-match") === etag) {
        return new Response(null, {
            status: 304,
            headers: { ETag: etag, "Cache-Control": CACHE, Vary: "Accept" }
        });
    }

    const stored = await picture.load();
    const bytes = stored && rendition ? await rendition.convert(stored) : stored;
    if (!bytes) return noPicture();

    return new Response(bytes as BodyInit, {
        headers: {
            "Content-Type": rendition ? rendition.mime : picture.mime,
            "Content-Length": String(bytes.length),
            ETag: etag,
            "Cache-Control": CACHE,
            Vary: "Accept",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "Content-Disposition": "inline"
        }
    });
});
