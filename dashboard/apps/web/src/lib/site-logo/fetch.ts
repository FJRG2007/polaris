/**
 * A website's logo, found by Polaris.
 *
 * The one place Polaris goes looking for a site's mark, for every screen that
 * draws one: Mail's sender faces, the Vault's saved logins, and the website-icon
 * endpoint Bitwarden clients ask. Everything outbound goes through `safe-fetch`,
 * so each hop of a redirect is re-checked and no private address is ever asked;
 * nothing here goes to a third-party icon service, so the list of sites somebody
 * cares about never leaves this deployment.
 *
 * The hunt, in order, over the hosts `markDomains` names (the host, the domain
 * it belongs to, that domain's `www`):
 *
 * - the two well-known paths, `/favicon.ico` and `/apple-touch-icon.png`, with
 *   redirects followed - `brand.example/favicon.ico` is a 301 to `www.brand.example`, and a
 *   fetch that refused redirects found nothing for a household name;
 * - then the front page, read for the icon it declares in its head
 *   (`declared-icons`), for the single page applications that serve their own
 *   404 at both well-known paths.
 *
 * Answers are kept in this process by host, "nothing" included, so a hundred
 * rows naming one shop are one hunt, and a site with no mark is not asked again
 * on every scroll. Callers decide who may cause a hunt (`heldSiteLogo` says
 * whether one is needed) and how the answer is served.
 */

import { setBounded } from "@/lib/bounded-map";
import { markDomains } from "@/lib/site-logo/site";
import { createGate, createSharedFlight } from "@/lib/concurrency-gate";
import { iconLinks, MAX_HTML_BYTES } from "@/lib/site-logo/declared-icons";
import { follow, IMAGE_ACCEPT, readAtMost, readCapped, safeUrl } from "@/lib/safe-fetch";

/** A mark is a small file. Anything bigger is not one, and fetching it would be
 *  somebody using this to move bytes through the server. */
const MAX_BYTES = 512 * 1024;

/** How long an answer is kept here. A brand's mark does not change often, and a
 *  site that has none should not be asked again on every scroll. */
const REMEMBER_MS = 6 * 60 * 60 * 1000;

const IMAGE_TYPES = /^image\/(?:png|jpeg|gif|webp|avif|x-icon|vnd\.microsoft\.icon|svg\+xml)$/i;

/**
 * How long the whole hunt may take.
 *
 * Up to three hosts are asked for two paths each and then for their front page,
 * and every one of those has its own five-second ceiling. Without a budget over
 * the lot, one domain that accepts connections and never answers holds a request
 * open for the sum of them.
 */
export const HUNT_BUDGET_MS = 12_000;

/**
 * How long any one host may cost.
 *
 * The host a screen names first is the one least likely to answer - almost
 * nobody serves a website from `email.clicktopay.visa.com`. A host like that
 * drops the connection rather than refusing it, so its two paths would cost the
 * full ceiling each and spend the whole budget before `visa.com`, which answers
 * in two hundred milliseconds, was asked at all.
 */
const PER_HOST_MS = 4_000;

/**
 * How many hosts are hunted at once, across every reader and every screen.
 *
 * A list opened cold asks for a mark per row, all at the same moment, and a hunt
 * is several outside requests that can each take seconds - see `LOOKUP_SLOTS` in
 * `safe-fetch.ts` for what unbounded hunting did to every other page. The rest
 * wait here and are answered in turn; the list draws letters meanwhile.
 */
const hunts = createGate(4);

/** A hundred rows naming one site arriving together are one hunt. */
const sameHost = createSharedFlight<SiteLogo | null>();

/** A mark, as it will be handed to a browser. */
export interface SiteLogo {
    readonly bytes: Uint8Array;
    readonly type: string;
}

interface Remembered {
    readonly at: number;
    readonly bytes: Uint8Array | null;
    readonly type: string;
}

/** Held on `globalThis`: a dev server re-evaluates the module and a fresh map
 *  would forget every answer. */
const HELD = Symbol.for("polaris.site-logos");
/** How much is kept. Every host a screen names is a key, spam senders included,
 *  and a site decides how large its mark is; past this the oldest answers go. */
const HELD_LIMITS = {
    maxEntries: 2_000,
    maxBytes: 32 * 1024 * 1024,
    sizeOf: (held: Remembered) => held.bytes?.byteLength ?? 0
};

function remembered(): Map<string, Remembered> {
    const held = globalThis as { [HELD]?: Map<string, Remembered> };
    held[HELD] ??= new Map();
    return held[HELD];
}

/**
 * What is already known about a host's logo: the logo, `null` for "it has
 * none", or `undefined` when finding out would cost a hunt.
 *
 * Asked separately so a caller can charge its rate limit only for a hunt - an
 * answer already here costs nothing and should not be counted.
 */
export function heldSiteLogo(host: string): SiteLogo | null | undefined {
    const held = remembered().get(host);
    if (!held || Date.now() - held.at >= REMEMBER_MS) return undefined;
    return held.bytes ? { bytes: held.bytes, type: held.type } : null;
}

/**
 * A host's logo, hunted for when it is not already known.
 *
 * `host` must already be a public site's name (`siteHost`). Rejects only when
 * `signal` gives up waiting - a site with no logo is `null`.
 */
export async function findSiteLogo(host: string, signal?: AbortSignal): Promise<SiteLogo | null> {
    const held = heldSiteLogo(host);
    if (held !== undefined) return held;
    return sameHost(
        host,
        (abandoned) =>
            hunts.run(async () => {
                const mark = await hunt(host);
                setBounded(
                    remembered(),
                    host,
                    { at: Date.now(), bytes: mark?.bytes ?? null, type: mark?.type ?? "" },
                    HELD_LIMITS
                );
                return mark;
            }, abandoned),
        signal
    );
}

/** The hunt itself: the well-known paths of every host first, because that is
 *  one request and answers for most sites; then their front pages. */
async function hunt(host: string): Promise<SiteLogo | null> {
    const deadline = Date.now() + HUNT_BUDGET_MS;
    const hosts = markDomains(host);

    for (const candidate of hosts) {
        // Each host's own ceiling as well as the shared one, so a host that
        // silently drops connections cannot spend what the next one needed.
        const mine = Math.min(deadline, Date.now() + PER_HOST_MS);
        for (const path of ["/favicon.ico", "/apple-touch-icon.png"]) {
            if (Date.now() > mine) break;
            const found = await pictureAt(`https://${candidate}${path}`);
            if (found) return found;
        }
        if (Date.now() > deadline) return null;
    }

    for (const candidate of hosts) {
        if (Date.now() > deadline) return null;
        const found = await declaredMark(candidate, Math.min(deadline, Date.now() + PER_HOST_MS));
        if (found) return found;
    }
    return null;
}

/** Whatever is at one address, if it is a picture and small enough to be a
 *  mark. */
async function pictureAt(address: string): Promise<SiteLogo | null> {
    const target = safeUrl(address);
    if (!target) return null;
    // Not `image/*` alone: strict servers answer that 406 (BUG-0120).
    const response = await follow(target, IMAGE_ACCEPT).catch(() => null);
    if (!response || response.status !== 200) return null;
    const type = contentType(response);
    // A site with no 404 answers a missing favicon with its home page, so this
    // is the check that keeps a web page out of the picture column.
    if (!IMAGE_TYPES.test(type)) {
        await response.body?.cancel().catch(() => undefined);
        return null;
    }
    const bytes = await readCapped(response, MAX_BYTES);
    return bytes && bytes.length > 0 ? { bytes, type } : null;
}

/** The mark a site names in its own head, for the sites that serve none at the
 *  addresses above. */
async function declaredMark(host: string, deadline: number): Promise<SiteLogo | null> {
    const target = safeUrl(`https://${host}/`);
    if (!target) return null;
    const response = await follow(target).catch(() => null);
    if (!response || response.status !== 200) return null;
    if (!/^(?:text\/html|application\/xhtml)/i.test(contentType(response))) return null;

    const bytes = await readAtMost(response, MAX_HTML_BYTES);
    if (!bytes) return null;
    // Cut off mid-character rather than refused, so a long head is still read.
    const html = new TextDecoder("utf-8", { fatal: false }).decode(bytes);

    // Against where the page ended up, not where it was asked for: a bare domain
    // that redirects to its `www` publishes relative hrefs that only resolve
    // against the destination.
    for (const link of iconLinks(html, response.url || target.href)) {
        if (Date.now() > deadline) return null;
        const found = await pictureAt(link.href);
        if (found) return found;
    }
    return null;
}

function contentType(response: { headers: Headers }): string {
    return (response.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
}

/**
 * A logo, handed to a browser.
 *
 * An SVG is served as one: `nosniff` is set, so a picture typed as opaque bytes
 * is one an `<img>` refuses. It is safe as an image twice over - inside an
 * `<img>` an SVG is drawn in the spec's secure static mode, where script does
 * not run, and somebody who opens the address in a tab of its own lands in a
 * document `sandbox` has put in an opaque origin with nothing to execute.
 */
export function logoResponse(
    logo: { readonly bytes: Uint8Array; readonly type: string },
    cache: string,
    etag?: string
): Response {
    const headers: Record<string, string> = {
        "content-type": logo.type,
        "content-length": String(logo.bytes.length),
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
        "cache-control": cache
    };
    if (etag) headers.etag = etag;
    return new Response(new Uint8Array(logo.bytes), { headers });
}
