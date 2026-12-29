/**
 * What the Router app reads from and writes to a RouterOS router's DNS, IP Cloud,
 * UPnP and connection table. The router is asked live every time; only a whole
 * table (connections, the DNS cache) is held for a few seconds, so a search or a
 * page does not read it again, and a change to it drops what was held.
 *
 * Server-only. `transport` is swapped in tests.
 */

import * as dns from "./ros-dns";
import * as net from "./ros-internet";
import { getHostLanIp } from "@/lib/host-address";
import { DNS_CHECK_NAME } from "@/lib/dns-blocker/settings";
import { answerBlocks, probeDns } from "@/lib/dns-blocker/probe";
import { rootCertificates } from "node:tls";
import type { Transport } from "./transport";
import { X509Certificate } from "node:crypto";
import { storedPlan } from "./network-service";
import { readClients } from "./clients/service";
import { findRouter, listEquipment, routerOf } from "./service";
import { DNS_UPSTREAM_PRESETS } from "@/lib/dns-blocker/settings";
import type { FilterNetwork, FilterReach } from "@/lib/dns-blocker/not-reached";
import { RouterOsError, type RouterOs, type RosRecord } from "./routeros";

export type IpRefusalCode =
    | "noCertificates"
    | "noNetworks"
    | "noServers"
    | "forcedNeedsRemote"
    | "filterOff"
    | "filterNeedsUpdate"
    | "unknownNetwork"
    | "unknownInterface"
    | "notEditable"
    | "tooManyEntries"
    | "listed"
    | "caInstallFailed";

/** A refusal of ours, said in the reader's words by the screen. */
export class IpRefusal extends Error {
    constructor(readonly code: IpRefusalCode) {
        super(code);
        this.name = "IpRefusal";
    }
}

async function open(routerId: string, transport?: Transport): Promise<RouterOs> {
    return routerOf(await findRouter(routerId), transport);
}

/** The Polaris filter's address, while it answers and blocks; null otherwise. */
export type FilterProbe = () => Promise<string | null>;

export const answeringFilter: FilterProbe = async () => {
    const address = await getHostLanIp().catch(() => null);
    if (!address) return null;
    return answerBlocks(await probeDns(address, DNS_CHECK_NAME)) ? address : null;
};

/** A menu this router does not have (a package not installed) is an empty answer, not a failure. */
async function optional<T>(read: Promise<T>, otherwise: T): Promise<T> {
    try {
        return await read;
    } catch (error) {
        if (error instanceof RouterOsError && error.code === "notFound") return otherwise;
        throw error;
    }
}

/** How long a whole-table read (connections, the DNS cache) answers a search or a page. */
export const HELD_MS = 10_000;
const held = new Map<string, { at: number; read: Promise<RosRecord[]> }>();

/**
 * A table read once and kept briefly, so typing a filter or turning a page does not
 * pull the router's whole table again. `fresh` reads it anew.
 */
function heldRead(
    key: string,
    read: () => Promise<RosRecord[]>,
    fresh = false
): Promise<RosRecord[]> {
    const now = Date.now();
    for (const [one, entry] of held) if (now - entry.at > HELD_MS) held.delete(one);
    const known = fresh ? undefined : held.get(key);
    if (known) return known.read;
    const reading = read();
    held.set(key, { at: now, read: reading });
    reading.catch(() => {
        if (held.get(key)?.read === reading) held.delete(key);
    });
    return reading;
}

/* --------------------------------------------------------------------- DNS */

export interface ForceView {
    readonly networks: (dns.LanNetwork & { forced: boolean; filtered: boolean })[];
    /** The Polaris filter answers and blocks, so a network can be sent to it. */
    readonly filterReady: boolean;
    /** The router can watch the filter, so forcing it may be turned on. */
    readonly filterSupported: boolean;
    /** The router switched the filter rules off: the filter stopped answering. */
    readonly filterPaused: boolean;
}

export interface DnsView {
    readonly settings: dns.DnsSettings;
    readonly entries: dns.StaticEntry[];
    readonly force: ForceView;
    /** The router trusts at least one certificate authority: DNS over HTTPS can check a server. */
    readonly authorities: boolean;
}

async function lanOf(router: RouterOs, routerId: string): Promise<dns.LanNetwork[]> {
    const plan = await storedPlan(routerId);
    const planned = plan.networks.map((one) => ({
        id: one.id,
        name: one.name,
        cidr: one.cidr,
        gateway: one.gateway,
        legged: one.polarisReach
    }));
    const served = dns.lanNetworks(
        [],
        await optional(router.list("/ip/dhcp-server/network"), [])
    );
    // The router's own networks count too: the one it came with is rarely planned.
    const taken = new Set(planned.map((one) => one.cidr));
    return [...planned, ...served.filter((one) => !taken.has(one.cidr))];
}

const NAT_FIELDS = [
    ".id",
    "chain",
    "action",
    "protocol",
    "dst-port",
    "src-address",
    "dst-address",
    "to-addresses",
    "to-ports",
    "comment",
    "disabled",
    "dynamic"
];

export async function readDns(
    routerId: string,
    transport?: Transport,
    filter: FilterProbe = answeringFilter
): Promise<DnsView> {
    const router = await open(routerId, transport);
    const [settings, entries, networks, nat, certificates, address, supported] = await Promise.all([
        router.one("/ip/dns"),
        router.list("/ip/dns/static"),
        lanOf(router, routerId),
        router.list("/ip/firewall/nat", NAT_FIELDS, { chain: "dstnat" }),
        optional(router.list("/certificate", ["trusted", "private-key"]), []),
        filter(),
        watchesFilter(router)
    ]);
    const forced = new Set(dns.forcedNetworkIds(nat));
    let sent = dns.filteredNetworks(nat);
    // Rules a router cannot watch (an older install, a downgrade) come off as soon
    // as they are seen. A failed removal leaves them shown, to be turned off.
    if (!supported && sent.ids.length > 0) {
        const off = { routerId, target: "filter" as const, enabled: false, networkIds: [] };
        await setForceFilter(router, off, filter).then(
            () => (sent = { ids: [], paused: false }),
            () => undefined
        );
    }
    return {
        settings: dns.readDnsSettings(settings),
        entries: dns.readStaticEntries(entries),
        force: {
            networks: networks.map((one) => ({
                ...one,
                forced: forced.has(one.id),
                filtered: sent.ids.includes(one.id)
            })),
            filterReady: address !== null,
            filterSupported: supported,
            filterPaused: sent.paused
        },
        authorities: dns.hasTrustedAuthorities(certificates)
    };
}

/** Whether any managed router already sends DNS to the filter, and which ones could. */
export async function readFilterReach(transport?: Transport): Promise<FilterReach> {
    const kept = (await listEquipment()).filter((one) => one.kind === "routeros");
    const read = await Promise.all(
        kept.map(async ({ id }) => {
            try {
                const router = await open(id, transport);
                const [networks, nat, supported] = await Promise.all([
                    lanOf(router, id),
                    router.list("/ip/firewall/nat", NAT_FIELDS, { chain: "dstnat" }),
                    watchesFilter(router)
                ]);
                const forced = dns.filteredNetworks(nat).ids.length > 0;
                return { id, supported, forced, networks: networks.length };
            } catch (error) {
                console.error("polaris: a router's DNS forcing could not be read:", error);
                return null;
            }
        })
    );
    const answered = read.filter((one) => one !== null);
    return {
        forced: answered.some((one) => one.forced),
        routers: answered
            .filter((one) => one.networks > 0)
            .map(({ id, supported }) => ({ id, supported })),
        unread: answered.length < kept.length
    };
}

/** The networks of every managed router, for the Filter screen's network rules.
 *  A router that does not answer offers none. */
export async function readFilterNetworks(transport?: Transport): Promise<FilterNetwork[]> {
    const kept = (await listEquipment()).filter((one) => one.kind === "routeros");
    const read = await Promise.all(
        kept.map(async ({ id: routerId }) => {
            try {
                const router = await open(routerId, transport);
                const [networks, nat, served, supported] = await Promise.all([
                    lanOf(router, routerId),
                    router.list("/ip/firewall/nat", NAT_FIELDS, { chain: "dstnat" }),
                    optional(router.list("/ip/dhcp-server/network"), []),
                    watchesFilter(router)
                ]);
                const target = dns.filterTarget(nat);
                return networks.map((one) => ({
                    routerId,
                    id: one.id,
                    name: one.name,
                    cidr: one.cidr,
                    gateway: one.gateway,
                    legged: one.legged ?? false,
                    filtered: target?.ids.has(one.id) ?? false,
                    handedOut: served.some(
                        (entry) =>
                            entry.address === one.cidr &&
                            entry["dns-server"]?.split(",")[0] === target?.address
                    ),
                    supported
                }));
            } catch (error) {
                console.error("polaris: a router's networks could not be read:", error);
                return [];
            }
        })
    );
    return read.flat();
}

export async function saveDnsSettings(input: unknown, transport?: Transport): Promise<void> {
    const parsed = dns.dnsSettingsSchema.parse(input);
    const router = await open(parsed.routerId, transport);
    if (!parsed.allowRemote) {
        const nat = await router.list("/ip/firewall/nat", NAT_FIELDS, { chain: "dstnat" });
        // Forced DNS sends every device's queries to the router: it has to answer them.
        if (dns.forcedNetworkIds(nat).length > 0 || dns.filteredNetworks(nat).ids.length > 0)
            throw new IpRefusal("forcedNeedsRemote");
    }
    if (parsed.doh.provider !== "off") {
        const [certificates, current] = await Promise.all([
            optional(router.list("/certificate", ["trusted", "private-key"]), []),
            router.one("/ip/dns")
        ]);
        // The check is never turned off to make this work: no authorities, no DoH.
        if (!dns.hasTrustedAuthorities(certificates)) throw new IpRefusal("noCertificates");
        // The router resolves the DoH server's own name through a plain upstream, its own or its line's.
        const dynamic = dns.readDnsSettings(current).dynamicServers;
        if (parsed.servers.length === 0 && dynamic.length === 0) throw new IpRefusal("noServers");
    }
    await router.command("/ip/dns/set", dns.dnsSettingsFields(parsed));
}

/**
 * Puts the public certificate authorities this server trusts (Node's own set, the
 * Mozilla one) on the router, as MikroTik's DNS over HTTPS guide has a person do by
 * hand. Only what the router does not hold yet is imported, and what an earlier run
 * installed that left the set is removed only once the router trusts the new one, so
 * a router already checking DoH servers is never left without authorities. Other
 * certificates are never touched.
 */
export async function installAuthorities(routerId: string, transport?: Transport): Promise<void> {
    const router = await open(routerId, transport);
    const wanted = dns.splitPem(rootCertificates.join("\n")).map((pem) => ({
        pem,
        fingerprint: new X509Certificate(pem).fingerprint256
    }));
    if (wanted.length === 0) throw new IpRefusal("caInstallFailed");
    const [certificates, files] = await Promise.all([
        router.list("/certificate", [".id", "name", "fingerprint"]),
        router.list("/file", [".id", "name"])
    ]);
    for (const id of dns.leftoverIds(files)) await router.remove("/file", id);
    const { missing, stale } = dns.planAuthorities(certificates, wanted);
    const run = Date.now().toString(36);
    for (const [index, contents] of dns.chunkPems(missing).entries()) {
        const name = dns.caFileName(index, run);
        const file = await router.add("/file", { name, contents });
        try {
            await router.command("/certificate/import", { "file-name": name, passphrase: "" });
        } finally {
            // The file is only the way in; the certificates stay.
            if (file[".id"]) await router.remove("/file", file[".id"]).catch(() => undefined);
        }
    }
    const after = await router.list("/certificate", ["trusted", "private-key"]);
    if (!dns.hasTrustedAuthorities(after)) throw new IpRefusal("caInstallFailed");
    for (const id of stale) await router.remove("/certificate", id);
}

/** Adds the entry, or changes the one `id` names; only the kinds the screen edits. */
export async function saveStaticEntry(
    input: unknown,
    id: string | null,
    transport?: Transport
): Promise<void> {
    const parsed = dns.staticEntrySchema.parse(input);
    const router = await open(parsed.routerId, transport);
    const fields = dns.staticFields(parsed);
    const entries = dns.readStaticEntries(await router.list("/ip/dns/static"));
    const key = dns.staticInputKey(parsed);
    const repeated = entries.some(
        (one) => one.id !== id && dns.staticEntryKey(one.type, one.name, one.value) === key
    );
    if (id === null) {
        if (entries.length >= dns.MAX_STATIC) throw new IpRefusal("tooManyEntries");
        if (repeated) throw new IpRefusal("listed");
        await router.add("/ip/dns/static", fields);
        return;
    }
    // The kind of a record is not changed in place: remove it and add the other.
    if (ownEntry(entries, id).type !== parsed.type) throw new IpRefusal("notEditable");
    if (repeated) throw new IpRefusal("listed");
    await router.set("/ip/dns/static", id, fields);
}

function ownEntry(entries: readonly dns.StaticEntry[], id: string): dns.StaticEntry {
    const found = entries.find((one) => one.id === id);
    if (!found?.editable) throw new IpRefusal("notEditable");
    return found;
}

export async function removeStaticEntry(
    routerId: string,
    id: string,
    transport?: Transport
): Promise<void> {
    const router = await open(routerId, transport);
    ownEntry(dns.readStaticEntries(await router.list("/ip/dns/static")), id);
    await router.remove("/ip/dns/static", id);
}

export async function readDnsCache(input: unknown, transport?: Transport): Promise<dns.CachePage> {
    const query = dns.cacheQuerySchema.parse(input);
    const router = await open(query.routerId, transport);
    const records = await heldRead(`dns-cache:${query.routerId}`, () =>
        router.list("/ip/dns/cache", ["name", "type", "data", "ttl"])
    );
    return dns.pageCache(records, query.search);
}

export async function flushDnsCache(routerId: string, transport?: Transport): Promise<void> {
    await (await open(routerId, transport)).command("/ip/dns/cache/flush", {});
    held.delete(`dns-cache:${routerId}`);
}

/** Sends the DNS of the chosen networks (all, when none is named) through the router, or stops. */
/** Returns whether a network that was sent to the filter no longer is. */
export async function setForceDns(
    input: unknown,
    transport?: Transport,
    filter: FilterProbe = answeringFilter
): Promise<boolean> {
    const parsed = dns.forceSchema.parse(input);
    const router = await open(parsed.routerId, transport);
    if (parsed.target === "filter") return setForceFilter(router, parsed, filter);
    const nat = await router.list("/ip/firewall/nat", NAT_FIELDS, { chain: "dstnat" });
    let wanted: Record<string, string>[] = [];
    if (parsed.enabled) {
        wanted = dns.forceRules(await chosenNetworks(router, parsed));
        // The rules point at the router: it has to answer devices to be of any use.
        await answerDevices(router);
    }
    const { add, remove } = dns.planForce(nat, wanted);
    for (const id of remove) await router.remove("/ip/firewall/nat", id);
    for (const rule of add) await router.add("/ip/firewall/nat", rule);
    return false;
}

async function chosenNetworks(
    router: RouterOs,
    input: dns.ForceInput
): Promise<dns.LanNetwork[]> {
    const lan = await lanOf(router, input.routerId);
    if (lan.length === 0) throw new IpRefusal("noNetworks");
    if (input.networkIds.length === 0) return lan;
    return input.networkIds.map((id) => {
        const found = lan.find((one) => one.id === id);
        if (!found) throw new IpRefusal("unknownNetwork");
        return found;
    });
}

async function answerDevices(router: RouterOs): Promise<void> {
    const settings = dns.readDnsSettings(await router.one("/ip/dns"));
    if (!settings.allowRemote)
        await router.command("/ip/dns/set", { "allow-remote-requests": "yes" });
}

/** A router whose only upstream is the filter could not answer while it is down,
 *  so a public resolver is added behind it. */
async function keepUpstream(router: RouterOs, filter: string): Promise<void> {
    const { servers, dynamicServers } = dns.readDnsSettings(await router.one("/ip/dns"));
    if (dynamicServers.length > 0 || servers.length !== 1 || servers[0] !== filter) return;
    await router.command("/ip/dns/set", {
        servers: `${filter},${DNS_UPSTREAM_PRESETS[0]!.bootstrap[0]}`
    });
}

async function watchesFilter(router: RouterOs): Promise<boolean> {
    const { version = "" } = await router.one("/system/resource");
    return dns.filterWatchSupported(version);
}

/** Replaces one menu's filter rules, ahead of everything else there. */
async function writeFilterRules(
    router: RouterOs,
    menu: string,
    records: readonly RosRecord[],
    plan: { add: Record<string, string>[]; remove: string[] }
): Promise<void> {
    if (plan.add.length === 0 && plan.remove.length === 0) return;
    for (const id of plan.remove) await router.remove(menu, id);
    const anchor = records.find(
        (one) => one.dynamic !== "true" && !dns.isFilterOwned(one)
    )?.[".id"];
    for (const rule of plan.add)
        await router.add(menu, anchor ? { ...rule, "place-before": anchor } : rule);
}

/** The address the router's filter rules send DNS to, when every chosen network already has them. */
async function heldFilterAddress(
    router: RouterOs,
    networks: readonly dns.LanNetwork[]
): Promise<string | null> {
    const nat = await router.list("/ip/firewall/nat");
    const { ids } = dns.filteredNetworks(nat);
    if (!networks.every((one) => ids.includes(one.id))) return null;
    const rule = nat.find(
        (one) => one.action === "dst-nat" && (one.comment ?? "").startsWith(dns.FILTER_PREFIX)
    );
    return rule?.["to-addresses"] ?? null;
}

/** The address a watch keeps an eye on, whichever kind of probe it is. */
const watchedAddress = (watch: RosRecord) => watch["dns-server"] ?? watch.host;

/**
 * The new watch goes in before the old one comes out, so a change cut halfway
 * never leaves the rules with nothing to switch them off.
 */
async function replaceWatch(
    router: RouterOs,
    plan: { add: Record<string, string>[]; remove: string[] }
): Promise<void> {
    for (const watch of plan.add) await router.add("/tool/netwatch", watch);
    for (const id of plan.remove) await router.remove("/tool/netwatch", id);
}

/**
 * Sends the chosen networks to the Polaris filter, or stops. The router's watch on
 * the filter goes in first and comes out last, so a change cut halfway never
 * leaves rules that nothing would switch off. A router that cannot watch the filter
 * is never turned on, and loses the rules it already has.
 */
async function setForceFilter(
    router: RouterOs,
    input: dns.ForceInput,
    filter: FilterProbe
): Promise<boolean> {
    let wanted: dns.FilterForce = { nat: [], filter: [], watch: [] };
    // The filter did not answer: what is written waits, off, for the watch.
    let waiting = false;
    let chosen: dns.LanNetwork[] = [];
    let handOut: string | null = null;
    if (input.enabled && !(await watchesFilter(router))) {
        await setForceFilter(router, { ...input, enabled: false }, filter);
        throw new IpRefusal("filterNeedsUpdate");
    }
    if (input.enabled) {
        const networks = await chosenNetworks(router, input);
        let address = await filter();
        if (!address) {
            // Taking networks out of the filter needs no answer from it.
            address = await heldFilterAddress(router, networks);
            waiting = true;
        }
        if (!address) throw new IpRefusal("filterOff");
        wanted = dns.filterRules(networks, address);
        chosen = networks;
        handOut = address;
        await answerDevices(router);
        await keepUpstream(router, address);
    }
    const [nat, rules, watches] = await Promise.all([
        router.list("/ip/firewall/nat"),
        router.list("/ip/firewall/filter"),
        router.list("/tool/netwatch")
    ]);
    const watch = dns.planFilter(watches, wanted.watch);
    const before = dns.filterTarget(nat);
    const lan = await lanOf(router, input.routerId);
    const hand = () =>
        handOutFilter(router, {
            address: handOut,
            stale: before?.address ?? null,
            on: new Set(chosen.map((one) => one.cidr)),
            was: new Set(lan.filter((one) => before?.ids.has(one.id)).map((one) => one.cidr)),
            waiting
        });
    // Turning off: devices are given their DNS back before the rules go.
    if (!input.enabled) await hand();
    // A filter that moved: its old rules go first, so no step on the way leaves
    // DNS sent to the old address with a watch on the new one.
    const moved =
        input.enabled &&
        watches.some(
            (one) =>
                (one.comment ?? "").startsWith(dns.FILTER_PREFIX) &&
                watchedAddress(one) !== watchedAddress(wanted.watch[0]!)
        );
    const menus = [
        { menu: "/ip/firewall/filter", records: rules, wanted: wanted.filter },
        { menu: "/ip/firewall/nat", records: nat, wanted: wanted.nat }
    ].map((one) => ({ ...one, plan: dns.planFilter(one.records, one.wanted) }));
    if (moved) {
        for (const one of menus) {
            await writeFilterRules(router, one.menu, one.records, dns.planFilter(one.records, []));
            one.plan = { add: one.wanted, remove: [] };
        }
    }
    if (input.enabled) await replaceWatch(router, watch);
    for (const { menu, records, plan } of menus) {
        const add = waiting ? plan.add.map((rule) => ({ ...rule, disabled: "yes" })) : plan.add;
        await writeFilterRules(router, menu, records, { add, remove: plan.remove });
    }
    if (!input.enabled) await replaceWatch(router, watch);
    else await hand();
    return lan.some(
        (one) => before?.ids.has(one.id) && !chosen.some((kept) => kept.id === one.id)
    );
}

/** What one router's watch on the filter says, and whether it sends DNS there at
 *  all. Read only. */
export async function readFilterState(
    routerId: string,
    transport?: Transport
): Promise<{ forced: boolean; watch: ReturnType<typeof dns.readFilterWatch> }> {
    const router = await open(routerId, transport);
    const [nat, watches, clock] = await Promise.all([
        router.list("/ip/firewall/nat", NAT_FIELDS, { chain: "dstnat" }),
        router.list("/tool/netwatch"),
        router.one("/system/clock")
    ]);
    return {
        forced: dns.filteredNetworks(nat).ids.length > 0,
        watch: dns.readFilterWatch(watches, clock)
    };
}

/**
 * Brings rules an earlier Polaris wrote up to what it writes now, for the same
 * networks. Writes nothing on a router already current.
 */
export async function refreshFilterRules(
    routerId: string,
    transport?: Transport,
    filter: FilterProbe = answeringFilter
): Promise<boolean> {
    const router = await open(routerId, transport);
    if (!dns.watchOutdated(await router.list("/tool/netwatch"))) return false;
    const [nat, lan] = await Promise.all([
        router.list("/ip/firewall/nat"),
        lanOf(router, routerId)
    ]);
    const sent = new Set(dns.filteredNetworks(nat).ids);
    const networkIds = lan.filter((one) => sent.has(one.id)).map((one) => one.id);
    if (networkIds.length === 0) return false;
    const input = { routerId, target: "filter" as const, enabled: true, networkIds };
    await setForceFilter(router, input, filter);
    return true;
}

/**
 * Makes each network's DHCP hand out the filter, or take it back. A change here
 * reaches a device when it renews its lease, so nothing is cut.
 */
async function handOutFilter(
    router: RouterOs,
    plan: {
        address: string | null;
        stale: string | null;
        on: ReadonlySet<string>;
        was: ReadonlySet<string>;
        waiting: boolean;
    }
): Promise<void> {
    const served = await optional(router.list("/ip/dhcp-server/network"), []);
    for (const one of served) {
        const cidr = one.address ?? "";
        const on = plan.on.has(cidr);
        if (!one[".id"] || (!on && !plan.was.has(cidr)) || (on && plan.waiting)) continue;
        const current = one["dns-server"] ?? "";
        const next = dns.handedOutDns(
            current,
            one.gateway ?? "",
            on ? plan.address : null,
            plan.stale
        );
        if (next !== current)
            await router.set("/ip/dhcp-server/network", one[".id"], { "dns-server": next });
    }
}

/* ------------------------------------------------------- IP Cloud and UPnP */

export interface InternetView {
    /** Null: this router has no IP Cloud (a model or package without it). */
    readonly cloud: net.CloudState | null;
    /** Null: the router has no UPnP package. */
    readonly upnp: (net.UpnpState & { choices: string[]; mappings: net.UpnpMapping[] }) | null;
}

export async function readInternet(routerId: string, transport?: Transport): Promise<InternetView> {
    const router = await open(routerId, transport);
    const [cloud, upnp, upnpInterfaces, interfaces, nat, held] = await Promise.all([
        optional(router.one("/ip/cloud"), null),
        optional(router.one("/ip/upnp"), null),
        optional(router.list("/ip/upnp/interfaces"), []),
        router.list("/interface", ["name", "disabled"]),
        optional(router.list("/ip/firewall/nat", NAT_FIELDS, { dynamic: "true" }), []),
        readClients(routerId, { transport }).catch(() => null)
    ]);
    const names = net.namesByAddress(held?.clients ?? []);
    return {
        cloud: cloud && Object.keys(cloud).length > 0 ? net.readCloud(cloud) : null,
        upnp:
            upnp && Object.keys(upnp).length > 0
                ? {
                      ...net.readUpnp(upnp, upnpInterfaces),
                      choices: net.interfaceChoices(interfaces),
                      mappings: net.readUpnpMappings(nat, names)
                  }
                : null
    };
}

export async function setCloud(input: unknown, transport?: Transport): Promise<void> {
    const parsed = net.cloudSchema.parse(input);
    await (
        await open(parsed.routerId, transport)
    ).command("/ip/cloud/set", net.cloudFields(parsed.enabled));
}

export async function setUpnp(input: unknown, transport?: Transport): Promise<void> {
    const parsed = net.upnpSchema.parse(input);
    const router = await open(parsed.routerId, transport);
    const known = new Set(
        net.interfaceChoices(await router.list("/interface", ["name", "disabled"]))
    );
    for (const name of [...parsed.internal, ...(parsed.external ? [parsed.external] : [])])
        if (!known.has(name)) throw new IpRefusal("unknownInterface");
    const existing = await router.list("/ip/upnp/interfaces");
    const { add, remove } = net.planUpnpInterfaces(existing, parsed.internal, parsed.external);
    for (const id of remove) await router.remove("/ip/upnp/interfaces", id);
    for (const record of add) await router.add("/ip/upnp/interfaces", record);
    await router.command("/ip/upnp/set", { enabled: parsed.enabled ? "yes" : "no" });
}

/* ------------------------------------------------------------- connections */

export async function readConnections(
    input: unknown,
    transport?: Transport
): Promise<net.ConnectionPage> {
    const query = net.connectionQuerySchema.parse(input);
    const router = await open(query.routerId, transport);
    // The whole table is read, so the totals count every connection; filters and pages reuse it.
    const [records, clients] = await Promise.all([
        heldRead(
            `connections:${query.routerId}`,
            async () =>
                (await router.list("/ip/firewall/connection", net.CONNECTION_FIELDS)).slice(
                    0,
                    net.MAX_SCAN + 1
                ),
            query.fresh
        ),
        readClients(query.routerId, { transport }).catch(() => null)
    ]);
    return net.pageConnections(records, query, net.namesByAddress(clients?.clients ?? []));
}

export async function killConnection(input: unknown, transport?: Transport): Promise<void> {
    const parsed = net.killSchema.parse(input);
    await (await open(parsed.routerId, transport)).remove("/ip/firewall/connection", parsed.id);
    held.delete(`connections:${parsed.routerId}`);
}
