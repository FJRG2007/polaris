/**
 * The automatic half of the browser challenge: marking a service as flooded, and
 * letting it go again.
 *
 * Runs on the firewall's own tick, against the same edge log the jails and the anomaly
 * detector read. Only services set to "auto", or under a firewall scope that looks for
 * floods, are considered - a service somebody set to "on" is challenged regardless.
 *
 * A mark lasts a while after the flood stops, on purpose. An attack that pauses for a
 * minute is still an attack, and a challenge that goes up and down with every lull is
 * a site that keeps interrupting its visitors for no reason they can see.
 */

import { prisma } from "@polaris/db";
import { parseHttpLogs } from "@polaris/deploy";
import { tunnelHostForApp } from "./quick-tunnel-service";
import { floodedServices, saveFloodedServices } from "./edge-state";
import { EDGE_LOG_RECENT_WINDOW_BYTES, readEdgeLogTail } from "@/lib/edge-access-log";
import { resolveSiteWafBatch, resolveWafBatch } from "@/lib/waf-service";
import {
    detectFloodedHosts,
    FLOOD_LEVELS,
    hostnameCovers,
    parseAppEdgeConfig,
    WAF_FLOOD_LEVELS,
    type FloodLevel,
    type ResolvedWaf
} from "@polaris/core";

const FLOOD_ON = WAF_FLOOD_LEVELS.filter((level) => level !== "off");

/** How far back the flood check looks for a service's usual minute. */
const WINDOW_MINUTES = 10;

/** How long a service stays challenged after the last minute it was seen flooded. */
const HOLD_MS = 15 * 60 * 1000;

/**
 * The services to look after, and how readily each is taken for flooded: the ones set to
 * be challenged by themselves, and every one a firewall scope asks it for. A service
 * already challenged always has nothing to gain.
 */
async function watched(): Promise<{ id: string; names: string[]; level: FloodLevel }[]> {
    // Cheap filters on the stored text, then the real answer from what it parses to: both
    // columns are JSON written by `JSON.stringify`, so the pairs appear exactly like this.
    const scoped = await prisma.wafRule.count({
        where: { OR: FLOOD_ON.map((level) => ({ protections: { contains: `"flood":"${level}"` } })) }
    });
    const apps = await prisma.application.findMany({
        where:
            scoped > 0
                ? { domains: { some: { enabled: true } } }
                : { edgeConfig: { contains: '"challenge":"auto"' } },
        select: {
            id: true,
            edgeConfig: true,
            domains: { where: { enabled: true }, select: { hostname: true } }
        }
    });
    // Sites hosted elsewhere have the same firewall in front of them.
    const sites =
        scoped > 0
            ? await prisma.protectedSite.findMany({
                  where: { enabled: true, dnsOkAt: { not: null } },
                  select: { id: true, hostname: true, edgeConfig: true }
              })
            : [];
    const waf = new Map<string, ResolvedWaf>(
        scoped > 0
            ? [
                  ...(await resolveWafBatch(apps.map((app) => app.id))),
                  ...(await resolveSiteWafBatch(sites.map((site) => site.id)))
              ]
            : []
    );
    return [
        ...apps.map((app) => ({
            ...app,
            names: [
                ...app.domains.map((domain) => domain.hostname.toLowerCase()),
                tunnelHostForApp(app.id).toLowerCase()
            ]
        })),
        ...sites.map((site) => ({ ...site, names: [site.hostname.toLowerCase()] }))
    ].flatMap(({ id, edgeConfig, names }) => {
        const mode = parseAppEdgeConfig(edgeConfig).challenge;
        const asked = waf.get(id)?.protections.flood ?? "off";
        const level = asked !== "off" ? asked : mode === "auto" ? "normal" : null;
        return mode === "on" || level === null ? [] : [{ id, names, level }];
    });
}

/**
 * One pass. Answers how many services are marked now and whether the set changed, so
 * the tick can say something when it did - the edge is re-rendered only then.
 */
export async function runFloodWatch(now = Date.now()): Promise<{ flooded: number; changed: boolean }> {
    // Every stored mark, lapsed ones included: a mark that lapsed since the last
    // pass is still what the edge was last rendered with, so letting it go is a
    // change like any other, and it is dropped from storage by the save below.
    const stored = await floodedServices(0);
    const before = new Map([...stored].filter(([, until]) => until > now));
    const candidates = await watched();

    const after = new Map<string, number>();
    if (candidates.length > 0) {
        const raw = await readEdgeLogTail(EDGE_LOG_RECENT_WINDOW_BYTES);
        const entries = raw ? parseHttpLogs(raw) : [];
        const hostsAt = new Map(
            [...new Set(candidates.map((app) => app.level))].map((level) => [
                level,
                detectFloodedHosts(entries, now, WINDOW_MINUTES, FLOOD_LEVELS[level])
            ])
        );
        for (const app of candidates) {
            const hosts = hostsAt.get(app.level) ?? [];
            const hit = hosts.some((host) => app.names.some((name) => hostnameCovers(name, host)));
            const held = before.get(app.id);
            // A service nobody looks after any more drops out of the map entirely.
            if (hit) after.set(app.id, now + HOLD_MS);
            else if (held !== undefined) after.set(app.id, held);
        }
    }

    const changed =
        stored.size !== before.size || before.size !== after.size || [...after.keys()].some((id) => !before.has(id));
    if (changed || [...after].some(([id, until]) => before.get(id) !== until)) {
        await saveFloodedServices(after);
    }
    if (changed) {
        // Only when who is challenged changed: extending a mark changes nothing the
        // edge renders.
        const { syncAppRoutes } = await import("@/lib/deploy-service");
        await syncAppRoutes();
    }
    return { flooded: after.size, changed };
}
