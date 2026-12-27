/**
 * Where a network is added or edited: its own page, on the router it belongs to.
 * One builder for the list rows, the add buttons and the page itself, so the
 * address and what it carries are written once.
 */

/** The screen the page returns to when it ends, if it is one of this application's own. */
export function safeReturn(value: string | null | undefined, fallback: string): string {
    return value && /^\/(?!\/)[\w\-./]*$/.test(value) ? value : fallback;
}

export function networkHref(
    routerId: string,
    network: string | "new",
    options: { home?: boolean; homeView?: boolean; back?: string } = {}
): string {
    const query = new URLSearchParams({ router: routerId });
    if (options.home) query.set("kind", "iot");
    if (options.homeView) query.set("view", "scoped");
    if (options.back) query.set("return", options.back);
    return `/router/networks/${encodeURIComponent(network)}?${query.toString()}`;
}

/** The guest portal of a network: codes, who is online, invitations and guests. */
export function guestsHref(routerId: string, networkId: string, tab?: "vouchers" | "sessions" | "guests"): string {
    const query = new URLSearchParams({ router: routerId });
    if (tab) query.set("tab", tab);
    return `/router/networks/${encodeURIComponent(networkId)}/guests?${query.toString()}`;
}
