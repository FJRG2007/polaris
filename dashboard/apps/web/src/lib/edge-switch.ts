/**
 * The way from a block page about the signed-in account to another account on the
 * same browser, and back to the app that refused the first one.
 *
 * `/edge/authorize` answers an account the app's rule does not admit with the block
 * page, on the dashboard's own host - the only host that holds the session cookies.
 * Its Switch account link goes to `/oauth/switch` on that same host, which makes
 * another account active and sends the browser through `/edge/authorize` again, so
 * the app's rule is decided afresh for the new account and the token minted for it
 * is the only thing that ever reaches the app's host.
 *
 * The target travels in the URL, so it is checked the way `/edge/authorize` checks
 * it: an absolute http(s) URL for a host this instance routes. Anything else is not
 * a place this flow returns to, which is what keeps it from being an open redirect.
 */

import { z } from "zod";
import { deployAppIdForHost } from "@/lib/deploy-service";

/** Longer than any address a browser keeps in its bar, shorter than a payload. */
const TARGET_MAX = 4096;

const targetSchema = z.string().trim().min(1).max(TARGET_MAX);

/** The target as a URL when it is an absolute http(s) one, otherwise null. Pure: says
 *  nothing about whether this instance routes it. */
export function parseEdgeTarget(raw: unknown): URL | null {
    const parsed = targetSchema.safeParse(raw);
    if (!parsed.success) return null;
    try {
        const url = new URL(parsed.data);
        return url.protocol === "https:" || url.protocol === "http:" ? url : null;
    } catch {
        return null;
    }
}

/** The target when it is an address one of this instance's apps answers on. */
export async function routedEdgeTarget(
    raw: unknown
): Promise<{ readonly url: URL; readonly applicationId: string } | null> {
    const url = parseEdgeTarget(raw);
    if (!url) return null;
    const applicationId = await deployAppIdForHost(url.host);
    return applicationId ? { url, applicationId } : null;
}

/** The sign-in hop for an app address, relative to the dashboard's host. */
export function edgeAuthorizePath(target: string): string {
    return `/edge/authorize?redirect=${encodeURIComponent(target)}`;
}

/** The account switch for an app address, relative to the dashboard's host. */
export function edgeSwitchPath(target: string): string {
    return `/oauth/switch?redirect=${encodeURIComponent(target)}`;
}

/** Sign in to one more account on this browser, then try the app again with it. The
 *  way back is the block page, which is where the visitor came from. */
export function edgeAddAccountPath(target: string): string {
    const authorize = edgeAuthorizePath(target);
    return `/oauth/login?add=1&redirect=${encodeURIComponent(authorize)}&back=${encodeURIComponent(authorize)}`;
}
