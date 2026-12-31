/**
 * No chain of redirects between Polaris screens ever reaches the browser's "too
 * many redirects", whatever causes it. The middleware notes every page load in a
 * cookie, and a screen that actually renders forgets them (`RedirectTrail`): so
 * what piles up is only the hops nothing was shown for. The third visit to one
 * address, the fifth to one path (its query changing each time), or too many
 * hops in all, is a loop, and is answered with a page.
 *
 * Read in the browser too, so it imports nothing.
 */

export const TRAIL_COOKIE = "polaris.hops";
/** Visits to one address, with nothing rendered between, that make a loop. */
export const LOOP_VISITS = 3;
/** Visits to one path, for a chain whose query changes each time round, a trip
 *  through another host included. */
export const LOOP_PATH_VISITS = 5;
/** Hops in all, for a chain whose path keeps changing. Browsers stop at 20. */
export const LOOP_HOPS = 15;
/** A hop this long after the last one starts a new chain. */
export const TRAIL_GAP_S = 10;
/** How long a screen has to stay up to count as one that rendered. */
export const RENDERED_AFTER_MS = 1_500;

/** Whether the browser is loading a whole page, rather than a script asking. A
 *  plain-HTTP address sends no fetch metadata, so what it accepts is read. */
export function isPageLoad(headers: Headers): boolean {
    const mode = headers.get("sec-fetch-mode");
    if (mode) return mode === "navigate" && headers.get("sec-fetch-dest") === "document";
    return headers.get("accept")?.includes("text/html") === true;
}

function digest(value: string): string {
    let hash = 0x811c9dc5;
    for (let index = 0; index < value.length; index++)
        hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193);
    return (hash >>> 0).toString(36);
}

/** One more page load of `address`: whether it closes a loop, and what to keep. */
export function followHop(
    held: string | undefined,
    address: string,
    now: number
): { loop: boolean; cookie: string } {
    const [last, hops = ""] = (held ?? "").split("~");
    const trail = now - Number(last) < TRAIL_GAP_S * 1000 ? hops.split(".").filter(Boolean) : [];
    const path = digest(address.split("?")[0] as string);
    const here = `${path}-${digest(address)}`;
    const visits = trail.filter((hop) => hop === here).length + 1;
    const onPath = trail.filter((hop) => hop.startsWith(`${path}-`)).length + 1;
    const loop =
        visits >= LOOP_VISITS || onPath >= LOOP_PATH_VISITS || trail.length + 1 >= LOOP_HOPS;
    return { loop, cookie: loop ? "" : `${now}~${[...trail, here].join(".")}` };
}

/**
 * The same forgetting as `RedirectTrail`, as an inline script: a screen whose
 * scripts never arrived is still a screen that was served and shown, and left to
 * the component alone its every reload counted as one more redirect, until the
 * guard page answered for a plain screen (docs/bugs BUG-0524).
 */
export const TRAIL_CLEAR_SCRIPT = `addEventListener("load",function(){setTimeout(function(){document.cookie="${TRAIL_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax"},${RENDERED_AFTER_MS})});`;
