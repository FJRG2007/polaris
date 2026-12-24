/**
 * Sites: where the routers the Router app manages are. A site holds routers -
 * a Linux machine running a plan, a piece of network equipment, or a gateway a
 * server reported as its way out - and each router keeps its own lines,
 * networks and forwards exactly where it kept them before sites existed.
 *
 * Kept as one setting (`router.sites`) beside the keys it points at, never in
 * place of them: deleting it puts the app back to how it was, and an install
 * that had one router before this opens on a "Home" site holding it, with
 * nothing moved. Pure.
 */

import { z } from "zod";
import { findListed } from "@/lib/list-entry";
import { isIpv4, isPrivateIp } from "@polaris/core";

export const SITES_KEY = "router.sites";
/** A copy of an unreadable `router.sites`, so a fresh one never overwrites it unseen. */
export const SITES_BACKUP_KEY = "router.sites.unreadable";

/** Bounds on one stored document, sized for a company's sites and gateways; memory is the real limit. */
export const MAX_SITES = 4096;
export const MAX_MEMBERS = 65_536;
export const MAX_GATEWAYS = 4096;
/** The most servers named as having seen one gateway. */
const MAX_SEEN_BY = 16;

/** The id the Polaris server itself reports under, as an observer of its own gateway. */
export const THIS_SERVER = "polaris";

const NO_CONTROL = /^[^\p{Cc}]*$/u;
const MAC = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/;

/** What a site's name goes through before it is checked, on both sides. */
export function normalizeSiteName(value: string): string {
    return value.trim().replace(/\s+/g, " ");
}

export const siteNameSchema = z
    .string()
    .transform(normalizeSiteName)
    .pipe(z.string().min(1, "required").max(48, "tooLong").regex(NO_CONTROL, "badText"));

const siteSchema = z.object({
    id: z.string().uuid(),
    name: z.string().min(1).max(48),
    createdAt: z.string()
});
export type Site = z.infer<typeof siteSchema>;

/**
 * A router, named by where its own settings live: a host's plan
 * (`router.plan.<id>`), a piece of equipment (`router.equipment`), or a gateway
 * Polaris learned of (`gateway:<key>`, the key its MAC or, without one, its
 * address as one observer saw it).
 */
export const ROUTER_REF = /^(host|equipment):[0-9a-f-]{36}$|^gateway:[0-9a-z.:@-]{1,96}$/;
export const routerRefSchema = z.string().regex(ROUTER_REF);
export type RouterRef = string;

export const hostRef = (hostId: string): RouterRef => `host:${hostId}`;
export const equipmentRef = (id: string): RouterRef => `equipment:${id}`;

const gatewaySchema = z.object({
    key: z.string().regex(/^[0-9a-z.:@-]{1,96}$/),
    address: z.string().refine(isIpv4),
    mac: z.string().regex(MAC).nullable(),
    seenBy: z.array(z.string().min(1).max(64)).max(MAX_SEEN_BY),
    firstSeen: z.string(),
    lastSeen: z.string()
});
export type DetectedGateway = z.infer<typeof gatewaySchema>;

const storedSchema = z.object({
    version: z.literal(1),
    sites: z.array(siteSchema).min(1).max(MAX_SITES),
    /** Router -> site. A router with no entry is on the first site. */
    members: z.record(routerRefSchema, z.string().uuid()),
    gateways: z.array(gatewaySchema).max(MAX_GATEWAYS).default([])
});
export type SitesState = z.infer<typeof storedSchema>;

export type SitesReading =
    | { readonly kind: "missing" }
    | { readonly kind: "unreadable"; readonly raw: string }
    | { readonly kind: "ok"; readonly state: SitesState };

/** The stored text, read without trusting it. */
export function readSites(raw: string | null): SitesReading {
    if (raw === null || raw === "") return { kind: "missing" };
    try {
        const parsed = storedSchema.safeParse(JSON.parse(raw));
        return parsed.success ? { kind: "ok", state: parsed.data } : { kind: "unreadable", raw };
    } catch {
        return { kind: "unreadable", raw };
    }
}

/**
 * The sites as they should stand for the routers that exist now. The first
 * time, that is one site, "Home", holding every router there already is. After
 * that, a router no site holds yet goes to the first site - so a router added
 * by an older screen, or a gateway reported since, is never left out of every
 * site. Membership of a machine or equipment that has gone is kept while
 * there is room: a router that comes back (a restored backup) returns to its
 * own site. A gateway's goes with the gateway, which `gateways` bounds, and
 * when the list is full the routers that have gone make room first. `routers`
 * is one administrator's; `elsewhere` names the members that still exist under
 * anyone else, so a full list never drops another administrator's router.
 *
 * `changed` says whether anything has to be written.
 */
export function migrateSites(
    reading: SitesReading,
    routers: readonly RouterRef[],
    ids: { siteId: string; now: string; homeName: string },
    elsewhere: readonly RouterRef[] = []
): { state: SitesState; changed: boolean } {
    const base: SitesState =
        reading.kind === "ok"
            ? reading.state
            : {
                  version: 1,
                  sites: [{ id: ids.siteId, name: ids.homeName, createdAt: ids.now }],
                  members: {},
                  gateways: []
              };
    const first = base.sites[0]!.id;
    const known = new Set(base.sites.map(({ id }) => id));
    const members: Record<string, string> = {};
    let changed = reading.kind !== "ok";
    const gateways = new Set(base.gateways.map(gatewayRef));
    const present = new Set([...routers, ...elsewhere]);
    const full = membersFull(base);
    for (const [ref, siteId] of Object.entries(base.members)) {
        const gone =
            (ref.startsWith("gateway:") && !gateways.has(ref)) || (full && !present.has(ref));
        if (gone) {
            changed = true;
            continue;
        }
        // A member of a site that was deleted under it belongs to the first.
        if (known.has(siteId)) members[ref] = siteId;
        else {
            members[ref] = first;
            changed = true;
        }
    }
    for (const ref of routers) {
        if (members[ref] !== undefined || !ROUTER_REF.test(ref)) continue;
        if (Object.keys(members).length >= MAX_MEMBERS) break;
        members[ref] = first;
        changed = true;
    }
    return { state: { ...base, members }, changed };
}

/** Whether the member map is at its bound, when routers that have gone make room. */
export function membersFull(state: SitesState): boolean {
    return Object.keys(state.members).length >= MAX_MEMBERS;
}

/** The site a router is on. */
export function siteOf(state: SitesState, ref: RouterRef): string {
    return state.members[ref] ?? state.sites[0]!.id;
}

export class SiteRefusal extends Error {
    constructor(
        readonly code:
            "limit" | "routerLimit" | "missing" | "unknownRouter" | "lastSite" | "duplicate"
    ) {
        super(code);
        this.name = "SiteRefusal";
    }
}

/** The key two site names compare by, on both sides: case and accents do not count. */
export function siteNameKey(value: string): string {
    return normalizeSiteName(value).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

const nameOf = (site: Site): string => site.name;

export function addSite(state: SitesState, site: Site): SitesState {
    if (state.sites.length >= MAX_SITES) throw new SiteRefusal("limit");
    if (findListed(state.sites, site.name, nameOf, siteNameKey)) throw new SiteRefusal("duplicate");
    return { ...state, sites: [...state.sites, site] };
}

export function renameSite(state: SitesState, id: string, name: string): SitesState {
    if (!state.sites.some((site) => site.id === id)) throw new SiteRefusal("missing");
    const others = state.sites.filter((site) => site.id !== id);
    if (findListed(others, name, nameOf, siteNameKey)) throw new SiteRefusal("duplicate");
    return {
        ...state,
        sites: state.sites.map((site) => (site.id === id ? { ...site, name } : site))
    };
}

/** A site goes; its routers move to `into`, never with it. The last site stays. */
export function removeSite(state: SitesState, id: string, into: string): SitesState {
    if (state.sites.length <= 1) throw new SiteRefusal("lastSite");
    if (id === into || !state.sites.some((site) => site.id === id))
        throw new SiteRefusal("missing");
    if (!state.sites.some((site) => site.id === into)) throw new SiteRefusal("missing");
    const members = Object.fromEntries(
        Object.entries(state.members).map(([ref, siteId]) => [ref, siteId === id ? into : siteId])
    );
    return { ...state, sites: state.sites.filter((site) => site.id !== id), members };
}

export function moveRouter(state: SitesState, ref: RouterRef, siteId: string): SitesState {
    if (!ROUTER_REF.test(ref)) throw new SiteRefusal("missing");
    if (!state.sites.some((site) => site.id === siteId)) throw new SiteRefusal("missing");
    if (state.members[ref] === undefined && Object.keys(state.members).length >= MAX_MEMBERS)
        throw new SiteRefusal("routerLimit");
    return { ...state, members: { ...state.members, [ref]: siteId } };
}

/** How long a gateway seen again is left unwritten: servers report every few seconds. */
export const GATEWAY_REFRESH_MS = 10 * 60_000;

/**
 * A gateway a server reported as its default route. Known by its MAC when the
 * server could see one - the same router behind every server in a house - and
 * otherwise by its address as that server saw it, since 192.168.1.1 in one
 * house is not 192.168.1.1 in another. Only private IPv4 addresses: a server
 * whose next hop is public is in a data center, and that is nobody's router to
 * manage. Null when nothing has to be written.
 */
export function noteGateway(
    state: SitesState,
    seen: { address: string; mac: string | null; by: string; now: string }
): SitesState | null {
    if (!isIpv4(seen.address) || !isPrivateIp(seen.address)) return null;
    const mac = seen.mac !== null && MAC.test(seen.mac) ? seen.mac : null;
    const key = mac ?? `${seen.address}@${seen.by}`.toLowerCase().slice(0, 96);
    if (!/^[0-9a-z.:@-]{1,96}$/.test(key)) return null;
    const known = state.gateways.find((one) => one.key === key);
    if (known) {
        const fresh = Date.parse(seen.now) - Date.parse(known.lastSeen) < GATEWAY_REFRESH_MS;
        if (fresh && known.address === seen.address && known.seenBy.includes(seen.by)) return null;
        const seenBy = [seen.by, ...known.seenBy.filter((one) => one !== seen.by)].slice(
            0,
            MAX_SEEN_BY
        );
        const updated = { ...known, address: seen.address, seenBy, lastSeen: seen.now };
        return {
            ...state,
            gateways: state.gateways.map((one) => (one.key === key ? updated : one))
        };
    }
    const added: DetectedGateway = {
        key,
        address: seen.address,
        mac,
        seenBy: [seen.by],
        firstSeen: seen.now,
        lastSeen: seen.now
    };
    // The longest unseen goes first when the list is full.
    const kept = [...state.gateways]
        .sort((a, b) => Date.parse(b.lastSeen) - Date.parse(a.lastSeen))
        .slice(0, MAX_GATEWAYS - 1);
    return { ...state, gateways: [...kept, added] };
}

export const gatewayRef = (gateway: Pick<DetectedGateway, "key">): RouterRef =>
    `gateway:${gateway.key}`;
