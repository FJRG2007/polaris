/**
 * What the Router app reads from and writes to a RouterOS router's DNS, IP Cloud,
 * UPnP and connection table. The router is asked live every time: nothing here is
 * kept, so what a screen shows is what the router has.
 *
 * Server-only. `transport` is swapped in tests.
 */

import * as dns from "./ros-dns";
import * as net from "./ros-internet";
import { rootCertificates } from "node:tls";
import type { Transport } from "./transport";
import { storedPlan } from "./network-service";
import { readClients } from "./clients/service";
import { findRouter, routerOf } from "./service";
import { RouterOsError, type RouterOs } from "./routeros";

export type IpRefusalCode =
    | "noCertificates"
    | "noNetworks"
    | "noServers"
    | "unknownNetwork"
    | "unknownInterface"
    | "notEditable"
    | "tooManyEntries"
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

/** A menu this router does not have (a package not installed) is an empty answer, not a failure. */
async function optional<T>(read: Promise<T>, otherwise: T): Promise<T> {
    try {
        return await read;
    } catch (error) {
        if (error instanceof RouterOsError && error.code === "notFound") return otherwise;
        throw error;
    }
}

/* --------------------------------------------------------------------- DNS */

export interface ForceView {
    readonly networks: (dns.LanNetwork & { forced: boolean })[];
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
        gateway: one.gateway
    }));
    if (planned.length > 0) return planned;
    return dns.lanNetworks([], await optional(router.list("/ip/dhcp-server/network"), []));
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

export async function readDns(routerId: string, transport?: Transport): Promise<DnsView> {
    const router = await open(routerId, transport);
    const [settings, entries, networks, nat, certificates] = await Promise.all([
        router.one("/ip/dns"),
        router.list("/ip/dns/static"),
        lanOf(router, routerId),
        router.list("/ip/firewall/nat", NAT_FIELDS, { chain: "dstnat" }),
        optional(router.list("/certificate", ["trusted", "private-key"]), [])
    ]);
    const forced = new Set(dns.forcedNetworkIds(nat));
    return {
        settings: dns.readDnsSettings(settings),
        entries: dns.readStaticEntries(entries),
        force: { networks: networks.map((one) => ({ ...one, forced: forced.has(one.id) })) },
        authorities: dns.hasTrustedAuthorities(certificates)
    };
}

export async function saveDnsSettings(input: unknown, transport?: Transport): Promise<void> {
    const parsed = dns.dnsSettingsSchema.parse(input);
    const router = await open(parsed.routerId, transport);
    if (parsed.doh.provider !== "off") {
        const certificates = await optional(
            router.list("/certificate", ["trusted", "private-key"]),
            []
        );
        // The check is never turned off to make this work: no authorities, no DoH.
        if (!dns.hasTrustedAuthorities(certificates)) throw new IpRefusal("noCertificates");
        // The router resolves the DoH server's own name through a plain upstream.
        if (parsed.servers.length === 0) throw new IpRefusal("noServers");
    }
    await router.command("/ip/dns/set", dns.dnsSettingsFields(parsed));
}

/**
 * Puts the public certificate authorities this server trusts (Node's own set, the
 * Mozilla one) on the router, as MikroTik's DNS over HTTPS guide has a person do by
 * hand. A run replaces what an earlier one installed; it never touches other certificates.
 */
export async function installAuthorities(routerId: string, transport?: Transport): Promise<void> {
    const router = await open(routerId, transport);
    const chunks = dns.chunkPems(dns.splitPem(rootCertificates.join("\n")));
    if (chunks.length === 0) throw new IpRefusal("caInstallFailed");
    const [certificates, files] = await Promise.all([
        router.list("/certificate", ["name"]),
        router.list("/file", ["name"])
    ]);
    for (const id of dns.leftoverIds(certificates)) await router.remove("/certificate", id);
    for (const id of dns.leftoverIds(files)) await router.remove("/file", id);
    for (const [index, contents] of chunks.entries()) {
        const name = dns.caFileName(index);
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
    if (id === null) {
        const have = await router.list("/ip/dns/static", [".id"]);
        if (have.length >= dns.MAX_STATIC) throw new IpRefusal("tooManyEntries");
        await router.add("/ip/dns/static", fields);
        return;
    }
    // The kind of a record is not changed in place: remove it and add the other.
    if ((await ownEntry(router, id)).type !== parsed.type) throw new IpRefusal("notEditable");
    await router.set("/ip/dns/static", id, fields);
}

async function ownEntry(router: RouterOs, id: string): Promise<dns.StaticEntry> {
    const found = dns
        .readStaticEntries(await router.list("/ip/dns/static"))
        .find((one) => one.id === id);
    if (!found?.editable) throw new IpRefusal("notEditable");
    return found;
}

export async function removeStaticEntry(
    routerId: string,
    id: string,
    transport?: Transport
): Promise<void> {
    const router = await open(routerId, transport);
    await ownEntry(router, id);
    await router.remove("/ip/dns/static", id);
}

export async function readDnsCache(
    input: unknown,
    transport?: Transport
): Promise<dns.CachePage> {
    const query = dns.cacheQuerySchema.parse(input);
    const router = await open(query.routerId, transport);
    return dns.pageCache(
        await router.list("/ip/dns/cache", ["name", "type", "data", "ttl"]),
        query.search
    );
}

export async function flushDnsCache(routerId: string, transport?: Transport): Promise<void> {
    await (await open(routerId, transport)).command("/ip/dns/cache/flush", {});
}

/** Sends the DNS of the chosen networks (all, when none is named) through the router, or stops. */
export async function setForceDns(input: unknown, transport?: Transport): Promise<void> {
    const parsed = dns.forceSchema.parse(input);
    const router = await open(parsed.routerId, transport);
    const nat = await router.list("/ip/firewall/nat", NAT_FIELDS, { chain: "dstnat" });
    let wanted: Record<string, string>[] = [];
    if (parsed.enabled) {
        const lan = await lanOf(router, parsed.routerId);
        if (lan.length === 0) throw new IpRefusal("noNetworks");
        const chosen = parsed.networkIds.length
            ? parsed.networkIds.map((id) => {
                  const found = lan.find((one) => one.id === id);
                  if (!found) throw new IpRefusal("unknownNetwork");
                  return found;
              })
            : lan;
        wanted = dns.forceRules(chosen);
        // The rules point at the router: it has to answer devices to be of any use.
        const settings = dns.readDnsSettings(await router.one("/ip/dns"));
        if (!settings.allowRemote) await router.command("/ip/dns/set", { "allow-remote-requests": "yes" });
    }
    const { add, remove } = dns.planForce(nat, wanted);
    for (const id of remove) await router.remove("/ip/firewall/nat", id);
    for (const rule of add) await router.add("/ip/firewall/nat", rule);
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
    await (await open(parsed.routerId, transport)).command("/ip/cloud/set", net.cloudFields(parsed.enabled));
}

export async function setUpnp(input: unknown, transport?: Transport): Promise<void> {
    const parsed = net.upnpSchema.parse(input);
    const router = await open(parsed.routerId, transport);
    const known = new Set(net.interfaceChoices(await router.list("/interface", ["name", "disabled"])));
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
    // The router filters a protocol it names; the rest is filtered and paged here.
    const where: Record<string, string> =
        query.protocol && query.protocol !== "other" ? { protocol: query.protocol } : {};
    const [records, held] = await Promise.all([
        router.list("/ip/firewall/connection", net.CONNECTION_FIELDS, where),
        readClients(query.routerId, { transport }).catch(() => null)
    ]);
    return net.pageConnections(records, query, net.namesByAddress(held?.clients ?? []));
}

export async function killConnection(input: unknown, transport?: Transport): Promise<void> {
    const parsed = net.killSchema.parse(input);
    await (await open(parsed.routerId, transport)).remove("/ip/firewall/connection", parsed.id);
}
