/**
 * City and region for the sessions that have only a country.
 *
 * The country is placed at ingest from the local file, instantly, and recording a
 * visit never waits for anything else. This runs afterwards, in the background and a
 * bounded step at a time: the distinct network addresses of recent sessions that were
 * not looked up yet go through the same cached resolver every other part of Polaris
 * uses (`resolveGeo`), so an address seen before costs a read, not a request.
 *
 * Only a site whose options allow it is looked up, because the resolver asks outside
 * providers and the address leaves the server (see `placeLookupOn`). An empty string
 * is stored when the lookup had nothing to say, so it is not asked again.
 */

import { prisma } from "@polaris/db";
import { resolveGeo } from "@/lib/geo-service";
import { placeLookupOn, readTrackerOptions } from "@/lib/analytics-tracker-options";

/** Sessions read per pass, and addresses resolved per pass. */
const SESSIONS_PER_PASS = 400;
const ADDRESSES_PER_PASS = 40;
/** Only sessions this recent are looked up; older history keeps its country. */
const WINDOW_MS = 3 * 86_400_000;

/** The address a stored value stands for: the network's first address for `a.b.c.0/24`. */
export function lookupAddress(stored: string): string {
    return stored.split("/")[0]!.trim();
}

export async function enrichSessionPlaces(now = Date.now()): Promise<{ placed: number }> {
    // The sites that have it on, decided first so a site with it off never fills the
    // step with sessions that will be left alone.
    const sites = await prisma.analyticsSite.findMany({ select: { id: true, scopeType: true } });
    const on: string[] = [];
    for (const site of sites) {
        if (placeLookupOn(await readTrackerOptions(site.id), site.scopeType)) on.push(site.id);
    }
    if (on.length === 0) return { placed: 0 };

    const sessions = await prisma.analyticsSession.findMany({
        where: { siteId: { in: on }, city: null, ip: { not: null }, lastSeenAt: { gte: new Date(now - WINDOW_MS) } },
        orderBy: { lastSeenAt: "desc" },
        take: SESSIONS_PER_PASS,
        select: { id: true, ip: true }
    });
    const addresses = new Map<string, string[]>();
    for (const session of sessions) {
        if (!session.ip) continue;
        const ids = addresses.get(session.ip) ?? [];
        ids.push(session.id);
        addresses.set(session.ip, ids);
    }
    let placed = 0;
    for (const [stored, ids] of [...addresses].slice(0, ADDRESSES_PER_PASS)) {
        const place = await resolveGeo(lookupAddress(stored)).catch(() => null);
        const result = await prisma.analyticsSession.updateMany({
            where: { id: { in: ids }, city: null },
            data: { city: place?.city ?? "", region: place?.region ?? "" }
        });
        placed += result.count;
    }
    return { placed };
}
