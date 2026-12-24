/**
 * Sites, read and changed: which routers exist, which site each is on, and the
 * gateways servers report. The sites live in one setting next to the keys each
 * router already had (`sites.ts`), so this module only ever reads those keys
 * and writes its own.
 *
 * Every write is a compare-and-swap on the setting, so two screens (or a
 * server reporting its gateway while an operator renames a site) never lose
 * each other's change. Server-only.
 */

import * as plans from "./plan";
import * as sites from "./sites";
import { prisma } from "@polaris/db";
import { randomUUID } from "node:crypto";
import { ipInCidr, isIpv4, isPrivateIp } from "@polaris/core";
import { readOwnNetworks } from "@/lib/own-networks";
import { readNeighbors } from "./discovery/service";
import { storedEquipment } from "./equipment/service";
import { getSetting, setSetting, swapSetting } from "@/lib/setting-store";

const MAX_PLANS = 4096;
/** Machines with root looked at for a plan: far more than a site has routers. */
const MAX_ROOT_HOSTS = 500;
const SWAP_TRIES = 5;

export interface SiteRouter {
    readonly ref: sites.RouterRef;
    readonly siteId: string;
    readonly kind: "host" | "routeros" | "unifi" | "gateway";
    readonly name: string;
    readonly address: string;
    /** The machine's id, or the equipment's: what the router's own screen opens with. */
    readonly targetId: string | null;
    /** A detected gateway: when a server last reported it, and how many did. */
    readonly lastSeen: string | null;
    readonly seenBy: number;
    readonly mac: string | null;
}

export interface SitesView {
    readonly sites: readonly sites.Site[];
    readonly routers: readonly SiteRouter[];
}

interface Inventory {
    readonly routers: Omit<SiteRouter, "siteId">[];
}

/**
 * Every machine of the caller's with a plan saved. Only machines Polaris holds
 * root on can be routers, so those are listed first (bounded), and their plan
 * keys read in one query: another admin's plans never take a place in the bound.
 */
async function hostRouters(
    ownerId: string
): Promise<{ router: Omit<SiteRouter, "siteId">; lanAddresses: string[]; reachedAt: string }[]> {
    const hosts = await prisma.host.findMany({
        where: { ownerId, OR: [{ sudo: true }, { username: "root" }] },
        select: { id: true, name: true, address: true },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: MAX_ROOT_HOSTS
    });
    if (hosts.length === 0) return [];
    const rows = await prisma.setting.findMany({
        where: { key: { in: hosts.map(({ id }) => plans.routerPlanKey(id)) } },
        select: { key: true, value: true }
    });
    const byHost = new Map<string, string[]>();
    for (const row of rows) {
        const hostId = row.key.slice(plans.routerPlanKey("").length);
        let plan: plans.RouterPlan | null = null;
        try {
            plan = plans.readPlan(JSON.parse(row.value));
        } catch {
            plan = null;
        }
        byHost.set(hostId, plan?.lans.map((lan) => lan.address) ?? []);
    }
    return hosts
        .filter((host) => byHost.has(host.id))
        .slice(0, MAX_PLANS)
        .map((host) => {
            const lanAddresses = byHost.get(host.id) ?? [];
            return {
                router: {
                    ref: sites.hostRef(host.id),
                    kind: "host" as const,
                    name: host.name,
                    address: lanAddresses[0] ?? host.address,
                    targetId: host.id,
                    lastSeen: null,
                    seenBy: 0,
                    mac: null
                },
                lanAddresses,
                reachedAt: host.address
            };
        });
}

async function inventory(ownerId: string, state: sites.SitesState | null): Promise<Inventory> {
    const [hosts, equipment, neighbors, own] = await Promise.all([
        hostRouters(ownerId),
        storedEquipment().catch(() => []),
        readNeighbors().catch(() => [] as { address: string; mac: string }[]),
        readOwnNetworks().catch(() => ({ networks: [] as string[], routers: [] as string[] }))
    ]);
    const macs = new Map(neighbors.map(({ address, mac }) => [address, mac.toLowerCase()]));
    const onOwnLan = (address: string) =>
        isIpv4(address) &&
        isPrivateIp(address) &&
        own.networks.some((network) => ipInCidr(address, network));
    const macOf = (addresses: readonly string[]) =>
        addresses
            .filter(onOwnLan)
            .map((address) => macs.get(address))
            .find((mac) => mac !== undefined) ?? null;
    const local = [
        ...hosts.map(({ router, lanAddresses, reachedAt }) => {
            const addresses = [router.address, ...lanAddresses];
            const mac = onOwnLan(reachedAt) ? macOf([reachedAt, ...addresses]) : null;
            return { router: { ...router, mac }, addresses };
        }),
        ...equipment
            // The controller Polaris runs for itself is a piece of the app, not a router.
            .filter((one) => !one.managed)
            .map((one) => ({
                router: {
                    ref: sites.equipmentRef(one.id),
                    kind: one.kind === "routeros" ? ("routeros" as const) : ("unifi" as const),
                    name: one.name,
                    address: one.host,
                    targetId: one.id,
                    lastSeen: null,
                    seenBy: 0,
                    mac: macOf([one.host])
                },
                addresses: [one.host]
            }))
    ];
    const routers: Omit<SiteRouter, "siteId">[] = local.map(({ router }) => router);
    for (const gateway of state?.gateways ?? []) {
        if (local.some((one) => isSameRouter(gateway, one.router.mac, one.addresses))) continue;
        routers.push({
            ref: sites.gatewayRef(gateway),
            kind: "gateway",
            name: gateway.address,
            address: gateway.address,
            targetId: null,
            lastSeen: gateway.lastSeen,
            seenBy: gateway.seenBy.length,
            mac: gateway.mac
        });
    }
    return { routers };
}

/**
 * Whether a reported gateway is one of the routers already listed: by MAC when
 * both have one, since 192.168.1.1 in another house is another router, and by
 * address only when no MAC tells them apart.
 */
export function isSameRouter(
    gateway: Pick<sites.DetectedGateway, "address" | "mac">,
    mac: string | null,
    addresses: readonly string[]
): boolean {
    if (gateway.mac !== null && mac !== null) return gateway.mac === mac;
    return addresses.includes(gateway.address);
}

/**
 * The members of a full map that still exist under any administrator: a
 * machine with a plan, whoever owns it, or a piece of equipment. Read only
 * when the map is full, the one time a member can be dropped.
 */
async function liveElsewhere(state: sites.SitesState | null): Promise<sites.RouterRef[]> {
    if (state === null || !sites.membersFull(state)) return [];
    const refs = Object.keys(state.members);
    const hostIds = refs.filter((ref) => ref.startsWith("host:")).map((ref) => ref.slice(5));
    const [hosts, plansSaved, equipment] = await Promise.all([
        prisma.host.findMany({ where: { id: { in: hostIds } }, select: { id: true } }),
        prisma.setting.findMany({
            where: { key: { in: hostIds.map((id) => plans.routerPlanKey(id)) } },
            select: { key: true }
        }),
        storedEquipment().catch(() => null)
    ]);
    const withPlan = new Set(plansSaved.map(({ key }) => key));
    return [
        ...hosts
            .filter(({ id }) => withPlan.has(plans.routerPlanKey(id)))
            .map(({ id }) => sites.hostRef(id)),
        // Equipment that could not be read is kept: an unread list proves nothing gone.
        ...(equipment === null
            ? refs.filter((ref) => ref.startsWith("equipment:"))
            : equipment.map((one) => sites.equipmentRef(one.id)))
    ];
}

/**
 * Change the sites with `change` and write the result, again on a lost race.
 * The first read also does the migration: the routers there are now, on a
 * "Home" site, when nothing was stored. An unreadable value is copied aside
 * before a fresh one replaces it.
 */
async function update(
    ownerId: string,
    homeName: string,
    change: (
        state: sites.SitesState,
        routers: readonly Omit<SiteRouter, "siteId">[],
        before: sites.SitesState | null
    ) => sites.SitesState | null
): Promise<{ state: sites.SitesState; routers: Omit<SiteRouter, "siteId">[] }> {
    for (let attempt = 0; attempt < SWAP_TRIES; attempt++) {
        const raw = await getSetting(sites.SITES_KEY);
        const reading = sites.readSites(raw);
        const stored = reading.kind === "ok" ? reading.state : null;
        const [first, elsewhere] = await Promise.all([
            inventory(ownerId, stored),
            liveElsewhere(stored)
        ]);
        const migrated = sites.migrateSites(
            reading,
            first.routers.map(({ ref }) => ref),
            { siteId: randomUUID(), now: new Date().toISOString(), homeName },
            elsewhere
        );
        const changed = change(migrated.state, first.routers, stored);
        const next = changed ?? migrated.state;
        if (!migrated.changed && changed === null) return { state: next, routers: first.routers };
        if (reading.kind === "unreadable") await setSetting(sites.SITES_BACKUP_KEY, reading.raw);
        if (await swapSetting(sites.SITES_KEY, raw, JSON.stringify(next))) {
            // A gateway a change just added is in the state but not in the inventory yet.
            const routers =
                changed !== null ? (await inventory(ownerId, next)).routers : first.routers;
            return { state: next, routers };
        }
    }
    throw new Error("router sites changed under every attempt");
}

function viewOf(state: sites.SitesState, routers: Omit<SiteRouter, "siteId">[]): SitesView {
    return {
        sites: state.sites,
        routers: routers.map((router) => ({ ...router, siteId: sites.siteOf(state, router.ref) }))
    };
}

/** The sites and every router on them, migrated on first read, with this
 *  server's own gateway registered as it goes. */
export async function readSitesView(ownerId: string, homeName: string): Promise<SitesView> {
    const own = await thisServerGateway().catch(() => null);
    const { state, routers } = await update(ownerId, homeName, (current) =>
        own ? sites.noteGateway(current, { ...own, now: new Date().toISOString() }) : null
    );
    return viewOf(state, routers);
}

export async function createSite(ownerId: string, homeName: string, name: string) {
    const site = { id: randomUUID(), name, createdAt: new Date().toISOString() };
    const { state, routers } = await update(ownerId, homeName, (current) =>
        sites.addSite(current, site)
    );
    return { site, view: viewOf(state, routers) };
}

export async function renameSite(ownerId: string, homeName: string, id: string, name: string) {
    const { state, routers } = await update(ownerId, homeName, (current) =>
        sites.renameSite(current, id, name)
    );
    return viewOf(state, routers);
}

export async function removeSite(ownerId: string, homeName: string, id: string, into: string) {
    const { state, routers } = await update(ownerId, homeName, (current) =>
        sites.removeSite(current, id, into)
    );
    return viewOf(state, routers);
}

export async function moveRouter(
    ownerId: string,
    homeName: string,
    ref: sites.RouterRef,
    siteId: string
) {
    const { state, routers } = await update(ownerId, homeName, (current, known) => {
        if (!known.some((router) => router.ref === ref))
            throw new sites.SiteRefusal("unknownRouter");
        return sites.moveRouter(current, ref, siteId);
    });
    return viewOf(state, routers);
}

/**
 * Put a router that is new on a site, when the screen that added it had one
 * chosen. A router some site already holds stays where it is. Never throws:
 * the router was added either way, and a failure here only leaves it on the
 * first site, where the overview shows it.
 */
export async function placeNewRouter(
    ownerId: string,
    homeName: string,
    ref: sites.RouterRef,
    siteId: string | null
): Promise<void> {
    if (!siteId) return;
    await update(ownerId, homeName, (current, _routers, before) => {
        if (before?.members[ref] !== undefined) return null;
        if (current.members[ref] === siteId) return null;
        if (!current.sites.some((site) => site.id === siteId)) return null;
        return sites.moveRouter(current, ref, siteId);
    }).catch((error: unknown) => {
        console.error("polaris: a new router could not be put on its site:", error);
    });
}

/**
 * A gateway a server reports as its way out, registered as a router on the
 * first site the first time: zero setup, and the operator moves it if it is
 * somewhere else. Writes only when something changed or it has gone unseen for
 * a while (`GATEWAY_REFRESH_MS`), so a server polled every few seconds costs
 * nothing. Never throws: a report is not worth failing the read it rode on.
 */
export async function reportGateway(
    seen: { address: string; mac: string | null; by: string },
    /** Asked only when something would be written: whether this report may count. */
    eligible: () => Promise<boolean> = async () => true
): Promise<void> {
    if (!isIpv4(seen.address) || !isPrivateIp(seen.address)) return;
    try {
        for (let attempt = 0; attempt < SWAP_TRIES; attempt++) {
            const raw = await getSetting(sites.SITES_KEY);
            const reading = sites.readSites(raw);
            // Before the sites exist nothing is written from here: the first read
            // of the Router app makes them, and the server's next report lands.
            if (reading.kind !== "ok") return;
            const next = sites.noteGateway(reading.state, {
                ...seen,
                now: new Date().toISOString()
            });
            if (next === null) return;
            if (attempt === 0 && !(await eligible())) return;
            if (await swapSetting(sites.SITES_KEY, raw, JSON.stringify(next))) return;
        }
    } catch (error) {
        console.error("polaris: a server's gateway could not be noted:", error);
    }
}

/** This server's own gateway, from what the local-name responder published. */
async function thisServerGateway(): Promise<{
    address: string;
    mac: string | null;
    by: string;
} | null> {
    const [own, neighbors] = await Promise.all([readOwnNetworks(), readNeighbors()]);
    const gateway = own.routers.find((one) => isIpv4(one) && isPrivateIp(one));
    if (!gateway) return null;
    const mac = neighbors.find(({ address }) => address === gateway)?.mac ?? null;
    return { address: gateway, mac, by: sites.THIS_SERVER };
}

/** Where a server lives that its gateway is nobody's router: a VPS's or a cloud network's. */
const NOT_A_HOME = new Set(["vps", "cloud"]);

/**
 * A gateway a server's probe found, counted only for a server an administrator
 * owns that is not a VPS or in a cloud: a cloud network's gateway is private
 * too, and nobody manages it, and another user's server is not the Router
 * app's to list. The checks run only when the report would change something.
 */
export async function reportServerGateway(
    hostId: string,
    seen: { address: string; mac: string | null }
): Promise<void> {
    await reportGateway({ ...seen, by: hostId }, async () => {
        const host = await prisma.host.findUnique({
            where: { id: hostId },
            select: { environment: true, ownerId: true }
        });
        if (!host || NOT_A_HOME.has(host.environment)) return false;
        const owner = await prisma.user.findUnique({
            where: { id: host.ownerId },
            select: { isAdmin: true }
        });
        return owner?.isAdmin === true;
    });
}
