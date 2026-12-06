/**
 * Whether the server's bare public address still opens the dashboard, and the
 * hosts sign-in is accepted on because of it (lib/public-ip-access-token).
 *
 * Before the dashboard has a domain, the address is how a VPS is reached at
 * all, so it stays open to a browser holding the access cookie. Once a domain
 * is set the edge closes it - the domain has HTTPS with a real certificate, the
 * address only the self-signed one - unless an administrator keeps it from
 * Admin > Domains.
 */

import { loadEnv } from "@polaris/config";
import { getSetting, setSetting } from "@/lib/setting-store";
import { PUBLIC_IP_HEADER, publicIpv4Host, verifyIpAccess } from "@/lib/public-ip-access-token";

/** "keep" when an administrator keeps the public address open beside a domain. */
export const PUBLIC_IP_KEEP_KEY = "auth.publicIpKeep";

export interface PublicIpAccessView {
    /** Kept open beside a domain. */
    readonly keep: boolean;
    /** Whether the dashboard has a domain, which is what closes the address by default. */
    readonly hasDomain: boolean;
    /** The domain to use instead, when there is one. */
    readonly domain: string | null;
}

export async function publicIpKept(): Promise<boolean> {
    return (await getSetting(PUBLIC_IP_KEEP_KEY)) === "keep";
}

export async function setPublicIpKept(keep: boolean): Promise<void> {
    await setSetting(PUBLIC_IP_KEEP_KEY, keep ? "keep" : "close");
}

export async function publicIpAccessView(): Promise<PublicIpAccessView> {
    const { dashboardHosts } = await import("./domain-edge");
    const [keep, hosts] = await Promise.all([publicIpKept(), dashboardHosts()]);
    return { keep, hasDomain: hosts.length > 0, domain: hosts[0] ?? null };
}

/**
 * The public address to accept sign-in on for this request: the one it was
 * sent to, when the edge stamped it as such and the browser holds a valid
 * access cookie. The edge has already refused it when a domain closed it, so
 * that state needs no second look here.
 */
export async function publicIpSignInHosts(request: Request | undefined): Promise<string[]> {
    if (request?.headers.get(PUBLIC_IP_HEADER) !== "1") return [];
    const host = publicIpv4Host(request.headers.get("host"));
    if (!host) return [];
    const value = /(?:^|;\s*)polaris\.ip_access=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
    return (await verifyIpAccess(loadEnv().POLARIS_AUTH_SECRET, value)) ? [host] : [];
}
