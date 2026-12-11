/**
 * A face for a sender.
 *
 * A column of names is harder to scan than a column of faces, and almost every
 * message in a mailbox is from an organization that has a mark - which is what
 * makes this worth having at all.
 *
 * Four answers, in this order:
 *
 * - **Somebody on this Polaris.** An address that provably belongs to an account
 *   here - any of their addresses, see `face-owner` - gets the picture they
 *   chose, the same one their messages carry in Chat. Only when the reader may
 *   see it under that person's privacy settings; otherwise the address is
 *   answered exactly as if nobody here owned it.
 * - **Their Gravatar**, when the instance uses Gravatar at all. Fetched by
 *   Polaris, never by the browser, and remembered for a day either way.
 * - **The sender's own site.** Fetched by Polaris, never by the browser, so what
 *   the site learns is that a server asked. The one already in front of the
 *   reader is a page they are not visiting.
 * - **Nothing.** The list draws initials, which is better than a broken picture
 *   and better than a gray circle pretending to be one.
 *
 * A person's picture is served here rather than through a redirect to their
 * avatar, which saves the browser a second request per face, and is kept by the
 * browser only on condition: it asks again on every use and is answered with a
 * 304, so a picture somebody has since hidden is not shown from a cache.
 *
 * The site's mark is the shared site-logo service (`lib/site-logo/fetch.ts`),
 * which every screen that draws a site uses and which caches by host, so a
 * hundred messages from one shop are one question. The browser keeps an answer
 * for an hour so scrolling a mailbox does not re-ask - and so an address that
 * turns out to be a colleague's shows their face the same day. A reader who
 * scrolls past more new domains than a mailbox reasonably has in ten minutes gets
 * initials instead of a hunt, rather than this process fetching a mark per row
 * for somebody else's page.
 */

import { apiPermission } from "@/lib/api-session";
import { siteHost } from "@polaris/core/site-host";
import { rateLimit } from "@/lib/rate-limit-service";
import { resolveAvatar } from "@/lib/avatar-service";
import { deadline } from "@/lib/concurrency-gate";
import { addressGravatar, visibleOwner } from "@/lib/mailbox/face-owner";
import { findSiteLogo, heldSiteLogo, HUNT_BUDGET_MS, logoResponse } from "@/lib/site-logo/fetch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How long the browser keeps a mark, a Gravatar or "nothing" before asking
 *  again. Private: what an address shows depends on who is asking. */
const MARK_CACHE = "private, max-age=3600";

/** A person's picture is kept but checked on every use, so a privacy change or
 *  a new photo reaches the reader at once. The check is a 304 and no bytes. */
const PERSON_CACHE = "private, no-cache";

/** How long a cold Gravatar lookup may hold the face before the mark hunt is
 *  tried instead. Gravatar's own ceiling is four seconds; a queue in front of it
 *  should not add to that. */
const GRAVATAR_WAIT_MS = 5_000;

/** Sites one reader may send this server to look through, per window. A mailbox
 *  scrolled end to end is a few hundred domains, and each one is remembered. */
const HUNTS_PER_WINDOW = 300;
const HUNT_WINDOW_MS = 10 * 60 * 1000;

export async function GET(
    request: Request,
    { params }: { params: Promise<{ address: string }> }
): Promise<Response> {
    const user = await apiPermission("mail.use");
    if (user instanceof Response) return user;

    const { address } = await params;
    const wanted = decodeURIComponent(address).trim().toLowerCase();
    const at = wanted.lastIndexOf("@");
    if (at < 1) return gone();
    const domain = wanted.slice(at + 1).replace(/[^a-z0-9.-]/g, "");
    if (!domain.includes(".")) return gone();

    // Somebody with an account here, when this reader may see them. Their own
    // picture, not a guess at their employer's logo.
    const owner = await visibleOwner(wanted, { id: user.id, isAdmin: Boolean(user.isAdmin) });
    if (owner) {
        const { picture } = await resolveAvatar(owner);
        if (picture) {
            if (request.headers.get("if-none-match") === picture.etag) {
                return new Response(null, {
                    status: 304,
                    headers: { etag: picture.etag, "cache-control": PERSON_CACHE }
                });
            }
            // A photo whose storage is not answering this second falls through
            // to what a stranger at the address would get, rather than a hole.
            const bytes = await picture.load();
            if (bytes) return image(bytes, picture.mime, PERSON_CACHE, picture.etag);
        }
    }

    // Their Gravatar, asked by this server. Skipped when it is not answering in
    // time: the site's mark is still worth a try.
    const wait = deadline(
        GRAVATAR_WAIT_MS,
        `${wanted} waited too long for Gravatar`,
        request.signal
    );
    const gravatar = await addressGravatar(wanted, wait.signal).finally(() => wait.clear());
    if (gravatar?.image) {
        const { bytes, mime, etag } = gravatar.image;
        if (request.headers.get("if-none-match") === etag) {
            return new Response(null, {
                status: 304,
                headers: { etag, "cache-control": MARK_CACHE }
            });
        }
        return image(bytes, mime, MARK_CACHE, etag);
    }

    const site = siteHost(domain);
    if (!site) return gone();
    const held = heldSiteLogo(site);
    if (held !== undefined) return held ? image(held.bytes, held.type, MARK_CACHE) : gone();

    if (!(await rateLimit(`mail-face-hunt:${user.id}`, HUNTS_PER_WINDOW, HUNT_WINDOW_MS)).ok)
        return busy();
    const hunt = deadline(HUNT_BUDGET_MS, `${site} waited too long for a hunt`, request.signal);
    try {
        const found = await findSiteLogo(site, hunt.signal);
        return found ? image(found.bytes, found.type, MARK_CACHE) : gone();
    } catch {
        return busy();
    } finally {
        hunt.clear();
    }
}

/** A picture, handed to the browser as the site-logo service hands every
 *  mark: typed, never sniffed, and inert when opened on its own. */
function image(bytes: Uint8Array, type: string, cache: string, etag?: string): Response {
    return logoResponse({ bytes, type }, cache, etag);
}

/** No picture. The list draws initials, which is what an `<img>` that fails
 *  tells it to do. */
function gone(): Response {
    return new Response(null, {
        status: 404,
        headers: { "cache-control": MARK_CACHE }
    });
}

/** No picture yet. Initials as well, but not remembered by the browser: the
 *  mark may well be found on the next visit. */
function busy(): Response {
    return new Response(null, {
        status: 503,
        headers: { "cache-control": "no-store" }
    });
}
