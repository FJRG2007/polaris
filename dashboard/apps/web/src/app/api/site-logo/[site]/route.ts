/**
 * A website's logo, for any screen that draws a site (`<SiteLogo>`).
 *
 * Fetched by Polaris through the shared site-logo service, never by the
 * browser and never through an icon service: the site learns that a server
 * asked, and nothing about the reader; no third party learns which sites
 * anybody here cares about.
 *
 * Any signed-in account may ask, from a session or with an account key - the
 * browser extension's popup asks with the key it holds, since it has no cookie. What a logo is does not depend on who asks, but
 * a hunt is outbound requests on somebody's behalf, so the hunts one account can
 * start are capped - an answer already held costs nothing and is never counted.
 * A caller over the cap gets a 503 that the browser does not keep, so the row
 * draws letters now and the logo the next time it is shown.
 */

import { apiUser } from "@/lib/api-session";
import { requireApiKey } from "@/lib/api-key-auth";
import { siteHost } from "@polaris/core/site-host";
import { deadline } from "@/lib/concurrency-gate";
import { rateLimit } from "@/lib/rate-limit-service";
import { findSiteLogo, heldSiteLogo, HUNT_BUDGET_MS, logoResponse } from "@/lib/site-logo/fetch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * How long the browser keeps an answer, and how long after that it may still
 * draw it while it checks for a new one. A logo seldom changes, and a list
 * opened again should draw what it had at once rather than letters first.
 */
const LOGO_CACHE = "private, max-age=3600, stale-while-revalidate=86400";

/** Hunts one account may start per window. A long vault or a mailbox scrolled
 *  end to end is a few hundred sites, and each answer is remembered. */
const HUNTS_PER_WINDOW = 300;
const HUNT_WINDOW_MS = 10 * 60 * 1000;

export async function GET(
    request: Request,
    { params }: { params: Promise<{ site: string }> }
): Promise<Response> {
    const caller = await callerOf(request);
    if (caller instanceof Response) return caller;

    const { site } = await params;
    let wanted: string;
    try {
        wanted = decodeURIComponent(site);
    } catch {
        return gone();
    }
    const host = siteHost(wanted);
    if (!host) return gone();

    const held = heldSiteLogo(host);
    if (held !== undefined) return held ? logoResponse(held, LOGO_CACHE) : gone();

    if (!(await rateLimit(`site-logo-hunt:${caller}`, HUNTS_PER_WINDOW, HUNT_WINDOW_MS)).ok)
        return busy();
    const hunt = deadline(HUNT_BUDGET_MS, `${host} waited too long for a hunt`, request.signal);
    try {
        const found = await findSiteLogo(host, hunt.signal);
        return found ? logoResponse(found, LOGO_CACHE) : gone();
    } catch {
        return busy();
    } finally {
        hunt.clear();
    }
}

/** No logo. The row draws letters, which is what a failed `<img>` tells it to. */
function gone(): Response {
    return new Response(null, { status: 404, headers: { "cache-control": LOGO_CACHE } });
}

/** No logo yet. Letters as well, but not remembered: it may be found next time. */
function busy(): Response {
    return new Response(null, { status: 503, headers: { "cache-control": "no-store" } });
}

/** Whose hunts these are: the account behind a key when one is sent, else the
 *  session's. A key needs no scope - a logo is nothing the account owns. */
async function callerOf(request: Request): Promise<string | Response> {
    if (request.headers.get("authorization")?.toLowerCase().startsWith("bearer ")) {
        const principal = await requireApiKey(request);
        return principal instanceof Response ? principal : principal.userId;
    }
    const user = await apiUser();
    return user instanceof Response ? user : user.id;
}
