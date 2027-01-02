/**
 * The developer API's address, chosen by Polaris while nobody else has: `api.` in
 * front of the dashboard's own public name.
 *
 * Taken up only once the name leads to this server - a wildcard already covers it,
 * or the connected DNS account could create the record - so nobody is ever handed an
 * address that does not answer. Until then the API stays on the dashboard's address,
 * and the next pass looks again.
 *
 * An administrator's choice always wins: a name they typed is never replaced, and
 * removing the address is remembered, so it does not come back by itself.
 */

import { prisma } from "@polaris/db";
import { provisionHostnameDns } from "./domain-dns";
import { getSettings, setSetting } from "./setting-store";
import { publicAppUrl, setApiDomain } from "./domain-service";
import { dashboardHosts, publicHostname } from "./domain-edge";
import { API_DOMAIN_DEFAULT_KEY, API_DOMAIN_KEY } from "./api-host-edge";

/** The name the API gets on a dashboard at `appUrl`, or null when that is no public name. */
export function defaultApiHost(appUrl: string | null): string | null {
    const host = publicHostname(appUrl);
    return host ? publicHostname(`api.${host}`) : null;
}

/** Give the API its default address when it is Polaris's to choose. Answers how many
 *  addresses it set: one, or none. */
export async function ensureApiHost(): Promise<number> {
    const stored = await getSettings([API_DOMAIN_KEY, API_DOMAIN_DEFAULT_KEY]);
    const current = stored.get(API_DOMAIN_KEY) ?? null;
    // Set by hand, or removed: not Polaris's to change. A name Polaris chose follows
    // the dashboard when that moves to another domain.
    if (current !== null && current !== stored.get(API_DOMAIN_DEFAULT_KEY)) return 0;

    const host = defaultApiHost(await publicAppUrl());
    if (!host || host === current) return 0;
    if ((await dashboardHosts()).includes(host)) return 0;
    // Somebody's service already answers there.
    if ((await prisma.domain.count({ where: { hostname: host } })) > 0) return 0;

    const dns = await provisionHostnameDns(host);
    if (!dns.ip || (dns.status !== "created" && dns.status !== "unchanged")) return 0;

    // DNS can take seconds, and an administrator may have saved a name meanwhile.
    const now = (await getSettings([API_DOMAIN_KEY])).get(API_DOMAIN_KEY) ?? null;
    if (now !== current) return 0;
    await setSetting(API_DOMAIN_DEFAULT_KEY, host);
    return (await setApiDomain(host)).ok ? 1 : 0;
}
