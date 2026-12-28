/**
 * The networks a RouterOS router serves, each on its own VLAN, and the records
 * that make the router do it.
 *
 * One bridge carries every network: the VLAN-aware ports to the access point
 * or a switch are tagged members of all of them ("trunk" ports), a port
 * dedicated to one network is its untagged member. Each network gets a VLAN
 * interface with the router's address on it, an address pool, a DHCP server
 * handing out the router as gateway and DNS, and membership in the `LAN`
 * interface list the router's firewall already trusts.
 *
 * Roles decide what a network may reach:
 * - trusted: everything, as the router's LAN always could;
 * - guest: the internet only, never another network or the router beyond DNS/DHCP;
 * - iot: the Polaris server (what Places needs to drive the devices) and DNS/DHCP,
 *   plus the internet when allowed; never another network. Trusted networks can
 *   still reach into it to control devices; replies flow back.
 *
 * Pure, so the form validates with the same schema and every record is asserted.
 */

import { handedOutDns } from "./ros-dns";
import { z } from "zod";
import { FILTER_WRITABLE, type DesiredState, type ForeignSet, type OwnedRecord } from "./reconcile";
import {
    cidrsOverlap,
    firstHost,
    isHostOf,
    ipv4ToNumber,
    isUsableCidr,
    normalizeCidr,
    suggestCidr
} from "@/lib/vpn/networks";
import { ridesOnPort } from "./carrier";
import { closedWindows, WEEK_DAYS } from "./firewall-time";
import { isRosPortName } from "./port-roles";
import { IPV6_FILTER, IPV6_WRITABLE } from "./ipv6";
import { legAddress, poolRanges, reachesByDefault } from "./legs";
import { portalSchema } from "../portal/schema";
import { HOTSPOT_MENUS, HOTSPOT_WRITABLE, portalRecords } from "../portal/hotspot";

/** Networks in one plan: every VLAN id a switch can carry (2 to 4094), the one real maximum. */
export const MAX_NETWORKS = 4093;
export const NETWORK_ROLES = ["trusted", "guest", "iot"] as const;
export type NetworkRole = (typeof NETWORK_ROLES)[number];
export const WIFI_SECURITY = ["wpa2", "wpa2wpa3", "wpa3", "open"] as const;
export type WifiSecurity = (typeof WIFI_SECURITY)[number];
/** The radio bands an access point can broadcast on, as UniFi names them. */
export const WIFI_BANDS = ["2g", "5g", "6g"] as const;
export type WifiBand = (typeof WIFI_BANDS)[number];
/** Bound on one request body, not on the router: far above the ports any switch or router has. */
export const MAX_PLAN_PORTS = 1024;
/** Reservations on one network: the hosts of a /16, the largest subnet a plan accepts in practice. */
export const MAX_RESERVATIONS = 65_534;
/** DHCP option 6 holds 255 bytes, so 63 IPv4 addresses. */
export const MAX_DNS_SERVERS = 63;
/** Groups of access points one Wi-Fi network names: a bound on the request, the controller holds the real list. */
export const MAX_AP_GROUPS = 1024;
/** A lease lasts from a minute to thirty days. */
export const LEASE_MINUTES = { min: 1, max: 43200, default: 30 } as const;

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const NO_CONTROL = /^[^\p{Cc}]*$/u;
/** WPA2's own rule for a passphrase. */
export const WIFI_PASSWORD = /^[\x20-\x7e]{8,63}$/;

/** Whether a Wi-Fi network is joined with a password: every mode but open. */
export function needsWifiPassword(wifi: { readonly security: WifiSecurity } | null): boolean {
    return wifi !== null && wifi.security !== "open";
}
const SSID_BYTES = 32;

const port = z.string().trim().refine(isRosPortName, "badPort");
const address = z.string().trim().regex(IPV4, "badAddress");
/** A MAC address as RouterOS reports it: uppercase pairs with colons. */
export function normalizeMac(value: string): string {
    const hex = value.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
    return hex.length === 12 ? hex.match(/.{2}/g)!.join(":") : value.trim();
}
const DOMAIN =
    /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** A device that always gets the same address from the router. */
export const reservationSchema = z.object({
    mac: z
        .string()
        .transform(normalizeMac)
        .refine((value) => /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(value), "badMac"),
    address
});
export type Reservation = z.infer<typeof reservationSchema>;

/** The first and last address handed out. */
export const poolSchema = z.object({ first: address, last: address });
export type DhcpPool = z.infer<typeof poolSchema>;

/** A lease length as RouterOS writes it: the largest unit that divides it exactly. */
export function leaseTime(minutes: number): string {
    if (minutes % 1440 === 0) return `${minutes / 1440}d`;
    if (minutes % 60 === 0) return `${minutes / 60}h`;
    return `${minutes}m`;
}

export const wifiHoursSchema = z
    .object({
        days: z.array(z.enum(WEEK_DAYS)).min(1, "badDays").max(7),
        from: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "badTime"),
        to: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "badTime")
    })
    .refine((one) => one.from < one.to, "badTime");
export type WifiHours = z.infer<typeof wifiHoursSchema>;

export const wifiSchema = z.object({
    ssid: z
        .string()
        .trim()
        .min(1, "required")
        .regex(NO_CONTROL, "badText")
        .refine((value) => new TextEncoder().encode(value).length <= SSID_BYTES, "ssidTooLong"),
    security: z.enum(WIFI_SECURITY),
    /** Empty: the usual 2.4 and 5 GHz. 6 GHz is only offered with WPA3. */
    bands: z
        .array(z.enum(WIFI_BANDS))
        .max(3)
        .default([])
        .refine((bands) => new Set(bands).size === bands.length, "duplicate"),
    /** Not announced: a device has to know the name to join. */
    hidden: z.boolean().default(false),
    /** Devices on this Wi-Fi cannot reach each other. */
    isolation: z.boolean().default(false),
    /**
     * The controller's groups of access points that broadcast it. Empty: every access
     * point, as before. A UniFi access point holds at most eight Wi-Fi networks, so a
     * building gives each floor its own group instead of sharing one eight.
     */
    apGroups: z
        .array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "badGroup"))
        .max(MAX_AP_GROUPS)
        .default([])
        .refine((groups) => new Set(groups).size === groups.length, "duplicate"),
    /** Broadcasting. Off: the name is not announced at all and nobody can join it. */
    enabled: z.boolean().default(true),
    /**
     * Weekly hours the network is usable, the router's own clock; outside them the
     * router drops its traffic. Null: always. Never past midnight.
     */
    hours: wifiHoursSchema.nullable().default(null)
});
export type NetworkWifi = z.infer<typeof wifiSchema>;

export const networkSchema = z
    .object({
        /** Part of every record's key: short, stable, never reused. */
        id: z.string().regex(/^[a-z0-9]{1,12}$/),
        name: z.string().trim().min(1, "required").max(32, "tooLong").regex(NO_CONTROL, "badText"),
        vlan: z.number().int("badVlan").min(2, "badVlan").max(4094, "badVlan"),
        cidr: z.string().transform(normalizeCidr).refine(isUsableCidr, "badSubnet"),
        gateway: z.string().trim().regex(IPV4, "badAddress"),
        dhcp: z.boolean(),
        role: z.enum(NETWORK_ROLES),
        internet: z.boolean(),
        accessPorts: z.array(port).max(MAX_PLAN_PORTS),
        wifi: wifiSchema.nullable(),
        /** Created from Places as the home automation network. */
        homeAutomation: z.boolean().default(false),
        /** Advanced DHCP. Null: the usual range of the subnet. */
        pool: poolSchema.nullable().default(null),
        leaseMinutes: z
            .number()
            .int("badLease")
            .min(LEASE_MINUTES.min, "badLease")
            .max(LEASE_MINUTES.max, "badLease")
            .default(LEASE_MINUTES.default),
        /** Empty: the router answers DNS itself. */
        dnsServers: z.array(address).max(MAX_DNS_SERVERS).default([]),
        domain: z
            .string()
            .trim()
            .toLowerCase()
            .refine((value) => value === "" || DOMAIN.test(value), "badDomain")
            .default(""),
        ntpServer: address.or(z.literal("")).default(""),
        reservations: z.array(reservationSchema).max(MAX_RESERVATIONS).default([]),
        /** Polaris holds an address on this network (a leg), so Places reaches its devices. */
        polarisReach: z.boolean().default(false),
        /** The address Polaris takes there; null picks the first free one after the router's. */
        polarisAddress: z.string().trim().regex(IPV4, "badAddress").nullable().default(null),
        /** Captive portal: guests register or enter a code before they get the internet. Null is off. */
        portal: portalSchema.nullable().default(null),
        /** Hands out an IPv6 /64 from the prefix an internet line asks for. Off for networks from before. */
        ipv6: z.boolean().default(false)
    })
    .superRefine((value, context) => {
        const issue = (message: string, path: (string | number)[]) =>
            context.addIssue({ code: "custom", message, path });
        if (!isHostOf(value.cidr, value.gateway)) issue("gatewayOutside", ["gateway"]);
        const { pool } = value;
        if (pool) {
            const first = ipv4ToNumber(pool.first);
            const last = ipv4ToNumber(pool.last);
            if (!isHostOf(value.cidr, pool.first)) issue("poolOutside", ["pool", "first"]);
            if (!isHostOf(value.cidr, pool.last)) issue("poolOutside", ["pool", "last"]);
            if (first !== null && last !== null) {
                const gateway = ipv4ToNumber(value.gateway);
                if (first > last) issue("poolOrder", ["pool", "last"]);
                else if (gateway !== null && gateway >= first && gateway <= last)
                    issue("poolGateway", ["pool"]);
            }
        }
        const macs = new Set<string>();
        const addresses = new Set<string>();
        value.reservations.forEach((one, index) => {
            if (!isHostOf(value.cidr, one.address) || one.address === value.gateway)
                issue("reservationOutside", ["reservations", index, "address"]);
            if (macs.has(one.mac)) issue("macTaken", ["reservations", index, "mac"]);
            if (addresses.has(one.address))
                issue("addressTaken", ["reservations", index, "address"]);
            macs.add(one.mac);
            addresses.add(one.address);
        });
        if (
            value.polarisAddress !== null &&
            (!isHostOf(value.cidr, value.polarisAddress) || value.polarisAddress === value.gateway)
        )
            issue("badLegAddress", ["polarisAddress"]);
        const leg = legAddress(value);
        if (leg && value.reservations.some((one) => one.address === leg))
            issue("legReserved", ["polarisAddress"]);
        if (value.portal) {
            // The login page is served by Polaris on its own address on this network,
            // and the Hotspot rides the network's own DHCP.
            if (!value.polarisReach) issue("portalNeedsLeg", ["portal"]);
            if (!value.dhcp) issue("portalNeedsDhcp", ["portal"]);
            if (value.homeAutomation) issue("portalNotHere", ["portal"]);
        }
        if (value.wifi?.bands.includes("6g") && value.wifi.security !== "wpa3")
            issue("sixNeedsWpa3", ["wifi", "bands"]);
    });
export type RouterNetwork = z.infer<typeof networkSchema>;

const planShape = z.object({
    bridge: port.default("bridge"),
    trunkPorts: z.array(port).max(MAX_PLAN_PORTS),
    /** The router port the Polaris server is plugged into, tagged for every reached network. */
    serverPort: port.nullable().default(null),
    networks: z.array(networkSchema).max(MAX_NETWORKS)
});

/** `10.1.2.0/24` as its network number and prefix length; null for anything else. */
function subnetOf(cidr: string): { base: number; prefix: number } | null {
    const [address, bits, extra] = cidr.split("/");
    const value = ipv4ToNumber(address ?? "");
    const prefix = /^\d{1,2}$/.test(bits ?? "") ? Number(bits) : Number.NaN;
    if (value === null || extra !== undefined || !(prefix >= 0 && prefix <= 32)) return null;
    const size = 2 ** (32 - prefix);
    return { base: value - (value % size), prefix };
}

/**
 * Subnets already in use. They are aligned, so two overlap exactly when one holds the
 * other: a subnet is looked up among the held ones' own and enclosing subnets in 33
 * lookups, not compared with every other, so a plan of thousands of networks is
 * checked in the time of one.
 */
export class HeldSubnets {
    private readonly held = new Set<string>();
    private readonly enclosing = new Set<string>();

    private static key(base: number, prefix: number): string {
        const size = 2 ** (32 - prefix);
        return `${base - (base % size)}/${prefix}`;
    }

    overlaps(cidr: string): boolean {
        const own = subnetOf(cidr);
        if (!own) return false;
        if (this.enclosing.has(HeldSubnets.key(own.base, own.prefix))) return true;
        for (let prefix = 0; prefix <= own.prefix; prefix += 1)
            if (this.held.has(HeldSubnets.key(own.base, prefix))) return true;
        return false;
    }

    add(cidr: string): void {
        const own = subnetOf(cidr);
        if (!own) return;
        this.held.add(HeldSubnets.key(own.base, own.prefix));
        for (let prefix = 0; prefix <= own.prefix; prefix += 1)
            this.enclosing.add(HeldSubnets.key(own.base, prefix));
    }
}

/** The positions whose subnet overlaps an earlier one. */
function overlapping(cidrs: readonly string[]): Set<number> {
    const found = new Set<number>();
    const held = new HeldSubnets();
    cidrs.forEach((cidr, index) => {
        if (held.overlaps(cidr)) found.add(index);
        held.add(cidr);
    });
    return found;
}

export const networkPlanSchema = planShape.superRefine((plan, context) => {
    const clashes = overlapping(plan.networks.map((one) => one.cidr));
    const vlans = new Set<number>();
    const ids = new Set<string>();
    const ports = new Set<string>();
    plan.networks.forEach((one, index) => {
        if (vlans.has(one.vlan))
            context.addIssue({
                code: "custom",
                message: "vlanTaken",
                path: ["networks", index, "vlan"]
            });
        if (clashes.has(index))
            context.addIssue({
                code: "custom",
                message: "subnetOverlap",
                path: ["networks", index, "cidr"]
            });
        if (ids.has(one.id))
            context.addIssue({
                code: "custom",
                message: "duplicate",
                path: ["networks", index, "id"]
            });
        for (const name of one.accessPorts) {
            if (plan.trunkPorts.includes(name) || plan.serverPort === name || ports.has(name))
                context.addIssue({
                    code: "custom",
                    message: "portTaken",
                    path: ["networks", index, "accessPorts"]
                });
        }
        vlans.add(one.vlan);
        ids.add(one.id);
        for (const name of one.accessPorts) ports.add(name);
    });
    if (plan.networks.filter((one) => one.homeAutomation).length > 1)
        context.addIssue({ code: "custom", message: "oneHomeAutomation", path: ["networks"] });
});
export type NetworkPlan = z.infer<typeof networkPlanSchema>;
export type NetworkPlanInput = z.input<typeof networkPlanSchema>;

/** The plan with a network put in it: replacing the one with its id, else added last. */
export function withNetwork(plan: NetworkPlan, network: RouterNetwork): NetworkPlan {
    return {
        ...plan,
        networks: plan.networks.some((one) => one.id === network.id)
            ? plan.networks.map((one) => (one.id === network.id ? network : one))
            : [...plan.networks, network]
    };
}

/** Wi-Fi networks one UniFi access point radio broadcasts: the device's own maximum. */
export const WIFI_PER_ACCESS_POINT = 8;

/**
 * The most Wi-Fi networks any one access point is asked to broadcast: those on every
 * access point, plus the most any single group adds. Over `WIFI_PER_ACCESS_POINT`
 * the access points cannot carry them all; groups are how a building gets past it.
 */
export function busiestAccessPoint(plan: Pick<NetworkPlan, "networks">): number {
    let everywhere = 0;
    const groups = new Map<string, number>();
    for (const one of plan.networks) {
        if (!one.wifi) continue;
        // A draft kept by the browser before groups existed has none.
        const named = one.wifi.apGroups ?? [];
        if (named.length === 0) everywhere += 1;
        else for (const group of named) groups.set(group, (groups.get(group) ?? 0) + 1);
    }
    return everywhere + Math.max(0, ...groups.values());
}

/** A Wi-Fi network rides tagged to the access point: with no trunk port it never reaches the router. */
export function wifiWithoutTrunk(plan: Pick<NetworkPlan, "trunkPorts" | "networks">): boolean {
    return plan.trunkPorts.length === 0 && plan.networks.some((one) => one.wifi);
}

/**
 * Whether the bridge has to filter VLANs. Only a port of its own does: the router
 * must tag what an untagged device sends. Turning filtering on can interrupt
 * everything on the bridge for a moment, so a network that only rides tagged to
 * access points leaves the bridge as it is: it carries tagged frames through, and
 * the VLAN interface on top of it takes its own.
 */
export function needsVlanFiltering(plan: Pick<NetworkPlan, "networks">): boolean {
    return plan.networks.some((one) => one.accessPorts.length > 0);
}

const PLAN_PROBLEMS = [
    "vlanTaken",
    "subnetOverlap",
    "portTaken",
    "duplicate",
    "oneHomeAutomation"
] as const;

/** What stops a draft from being applied, said about the network it is on. */
export function planProblem(
    draft: NetworkPlanInput
): { code: (typeof PLAN_PROBLEMS)[number] | "other"; name: string } | null {
    const check = networkPlanSchema.safeParse(draft);
    if (check.success) return null;
    const issue = check.error.issues[0]!;
    const index =
        issue.path[0] === "networks" && typeof issue.path[1] === "number" ? issue.path[1] : -1;
    return {
        code: PLAN_PROBLEMS.find((one) => one === issue.message) ?? "other",
        name: (draft.networks[index] as { name?: string } | undefined)?.name ?? ""
    };
}

/**
 * Unapplied networks kept by the browser, or null when they no longer fit. Two
 * networks that clash with each other are still a draft: the screen says which,
 * and Apply waits. Anything else the schema refuses was not written by this form.
 */
export function readNetworkDraft(value: unknown): NetworkPlan | null {
    const parsed = networkPlanSchema.safeParse(value);
    if (parsed.success) return parsed.data;
    const clashes: readonly string[] = PLAN_PROBLEMS;
    if (!parsed.error.issues.every((one) => clashes.includes(one.message))) return null;
    return planShape.safeParse(value).data ?? null;
}

export const EMPTY_NETWORK_PLAN: NetworkPlan = {
    bridge: "bridge",
    trunkPorts: [],
    serverPort: null,
    networks: []
};

/** The suggested home automation network: its own VLAN and subnet, internet off. */
export function homeAutomationNetwork(plan: NetworkPlan, name: string): RouterNetwork {
    const vlans = new Set(plan.networks.map((one) => one.vlan));
    let vlan = 30;
    while (vlans.has(vlan)) vlan += 1;
    let cidr = `10.30.${vlan % 256}.0/24`;
    for (
        let block = 0;
        plan.networks.some((one) => cidrsOverlap(one.cidr, cidr)) && block < 256;
        block += 1
    )
        cidr = `10.30.${block}.0/24`;
    return {
        id: newNetworkId(),
        name,
        vlan,
        cidr,
        gateway: firstHost(cidr),
        dhcp: true,
        role: "iot",
        internet: false,
        accessPorts: [],
        wifi: newWifi(name, "wpa2"),
        homeAutomation: true,
        pool: null,
        leaseMinutes: LEASE_MINUTES.default,
        dnsServers: [],
        domain: "",
        ntpServer: "",
        reservations: [],
        polarisReach: reachesByDefault("iot"),
        polarisAddress: null,
        portal: null,
        ipv6: false
    };
}

/** A Wi-Fi network as a new one starts: on, always usable, on the usual bands. */
function newWifi(ssid: string, security: WifiSecurity): NetworkWifi {
    return {
        ssid,
        security,
        bands: [],
        hidden: false,
        isolation: false,
        apGroups: [],
        enabled: true,
        hours: null
    };
}

/** A VLAN no network uses: the round tens first, then any a switch can carry. Null when all are taken. */
export function freeVlan(taken: ReadonlySet<number>): number | null {
    for (let vlan = 10; vlan <= 4094; vlan += 10) if (!taken.has(vlan)) return vlan;
    for (let vlan = 2; vlan <= 4094; vlan += 1) if (!taken.has(vlan)) return vlan;
    return null;
}

/** A new network for the plan: the next free VLAN and subnet, with Wi-Fi when asked. */
export function blankNetwork(
    plan: Pick<NetworkPlan, "networks"> | null,
    withWifi = false
): RouterNetwork {
    const taken = plan?.networks ?? [];
    const cidr = suggestCidr(taken.map((one) => one.cidr));
    const vlan = freeVlan(new Set(taken.map((one) => one.vlan))) ?? 0;
    return {
        id: newNetworkId(),
        name: "",
        vlan,
        cidr,
        gateway: firstHost(cidr),
        dhcp: true,
        role: "trusted",
        internet: true,
        accessPorts: [],
        wifi: withWifi ? newWifi("", "wpa2") : null,
        homeAutomation: false,
        polarisReach: false,
        polarisAddress: null,
        portal: null,
        pool: null,
        leaseMinutes: LEASE_MINUTES.default,
        dnsServers: [],
        domain: "",
        ntpServer: "",
        reservations: [],
        ipv6: false
    };
}

export function newNetworkId(): string {
    return Math.random().toString(36).slice(2, 10).padEnd(8, "0");
}

/** Every name a network's records go by, from its id: stable across renames. */
export function namesOf(network: Pick<RouterNetwork, "id" | "vlan">) {
    return {
        vlanInterface: `vlan${network.vlan}-${network.id}`.slice(0, 32),
        pool: `polaris-${network.id}`,
        dhcpServer: `polaris-${network.id}`
    };
}

function prefixOf(cidr: string): string {
    return cidr.split("/")[1] ?? "24";
}

export interface RouterContext {
    /** The Polaris server's address, which an IoT network may reach. */
    readonly polarisAddress: string | null;
    /** Whether the router already has the `LAN` interface list its firewall trusts. */
    readonly hasLanList: boolean;
    /** The UniFi controller's IPv4 address, handed to access points in DHCP option
     *  43 so one on any network but the guest one finds it. Null when none is known. */
    readonly controllerAddress?: string | null;
    /** Reads the Hotspot menus even when no network has a portal: one that had it is being taken away. */
    readonly portalMenus?: boolean;
    /** Where the router keeps files, for the Hotspot's page directory: "" or "flash/". */
    readonly fileRoot?: string;
    /** The pool the delegated IPv6 prefix is kept in; null when no line asks for one. */
    readonly ipv6Pool?: string | null;
    /** The public name a portal's accounts sign in on over HTTPS; null offers none. */
    readonly signInHost?: string | null;
    /** The networks the router sends to the Polaris filter, so an apply keeps
     *  handing it out to them. */
    readonly filter?: { readonly address: string; readonly ids: ReadonlySet<string> } | null;
}

/** The DHCP option record access points read the controller's address from. */
export const ADOPTION_OPTION = "polaris-unifi";

/**
 * DHCP option 43 as UniFi access points read it: sub-option 1, length 4, the
 * controller's IPv4 address, written as RouterOS takes a raw value. Null for an
 * address that is not IPv4: the option has no room for anything else.
 */
export function option43(address: string): string | null {
    if (!IPV4.test(address)) return null;
    const hex = address
        .split(".")
        .map((part) => Number(part).toString(16).padStart(2, "0"))
        .join("");
    return `0x0104${hex}`;
}

/** Whether access points on this network are told where the controller is. */
function adopts(network: Pick<RouterNetwork, "role" | "dhcp">): boolean {
    return network.dhcp && network.role !== "guest";
}

/** Every record the plan needs, Polaris's own and the operator's it touches. */
export function desiredState(plan: NetworkPlan, context: RouterContext): DesiredState {
    const owned: OwnedRecord[] = [];
    const foreign: ForeignSet[] = [];
    const bridge = plan.bridge;
    const add = (menu: string, key: string, fields: Record<string, string>) =>
        owned.push({ menu, key, fields });

    if (!context.hasLanList && plan.networks.length > 0)
        add("/interface/list", "list:lan", { name: "LAN" });

    const controller = context.controllerAddress ?? null;
    const adoption = controller ? option43(controller) : null;
    if (adoption && plan.networks.some(adopts))
        add("/ip/dhcp-server/option", "unifi:option", {
            name: ADOPTION_OPTION,
            code: "43",
            value: adoption
        });

    for (const network of plan.networks) {
        const names = namesOf(network);
        const key = `net:${network.id}`;
        add("/interface/vlan", key, {
            name: names.vlanInterface,
            "vlan-id": String(network.vlan),
            interface: bridge
        });
        // A port that belongs to no bridge has no bridge table to write.
        if (!ridesOnPort(plan))
            add("/interface/bridge/vlan", key, {
                bridge,
                "vlan-ids": String(network.vlan),
                // A server behind the same switch as an access point sits on a trunk port
                // already: named once, since RouterOS refuses a port listed twice.
                tagged: [
                    ...new Set([
                        bridge,
                        ...plan.trunkPorts,
                        ...(plan.serverPort && network.polarisReach ? [plan.serverPort] : [])
                    ])
                ].join(","),
                ...(network.accessPorts.length ? { untagged: network.accessPorts.join(",") } : {})
            });
        add("/ip/address", key, {
            address: `${network.gateway}/${prefixOf(network.cidr)}`,
            interface: names.vlanInterface
        });
        add("/interface/list/member", key, { list: "LAN", interface: names.vlanInterface });
        if (network.dhcp) {
            add("/ip/pool", key, { name: names.pool, ranges: poolRanges(network) });
            add("/ip/dhcp-server", key, {
                name: names.dhcpServer,
                interface: names.vlanInterface,
                "address-pool": names.pool,
                "lease-time": leaseTime(network.leaseMinutes),
                disabled: "no"
            });
            add("/ip/dhcp-server/network", key, {
                address: network.cidr,
                gateway: network.gateway,
                "dns-server": context.filter?.ids.has(network.id)
                    ? handedOutDns(
                          network.dnsServers.join(","),
                          network.gateway,
                          context.filter.address
                      )
                    : network.dnsServers.join(",") || network.gateway,
                domain: network.domain,
                "ntp-server": network.ntpServer,
                // Always written, so a controller that goes away is cleared too.
                "dhcp-option": adoption && adopts(network) ? ADOPTION_OPTION : ""
            });
            for (const one of network.reservations)
                add("/ip/dhcp-server/lease", `lease:${network.id}:${one.mac}`, {
                    server: names.dhcpServer,
                    "mac-address": one.mac,
                    address: one.address
                });
        }
        const leg = legAddress(network);
        if (network.portal && leg)
            for (const record of portalRecords(
                { id: network.id, gateway: network.gateway, leg },
                names.vlanInterface,
                context.fileRoot ?? "",
                context.signInHost ?? null
            ))
                owned.push(record);
        for (const name of network.accessPorts)
            foreign.push({
                menu: "/interface/bridge/port",
                by: "interface",
                value: name,
                fields: {
                    pvid: String(network.vlan),
                    "frame-types": "admit-only-untagged-and-priority-tagged"
                },
                release: { pvid: "1", "frame-types": "admit-all" }
            });
    }

    // Isolation, ahead of the operator's own rules. New connections only: replies to
    // a connection a trusted network opened always come back.
    const filter = "/ip/firewall/filter";
    for (const network of plan.networks) {
        for (const record of wifiHoursRecords(network)) owned.push(record);
        if (network.role === "trusted" && network.internet) continue;
        const { vlanInterface } = namesOf(network);
        const key = `fw:${network.id}`;
        if (network.role !== "trusted") {
            add(filter, `${key}:dns-udp`, {
                chain: "input",
                "in-interface": vlanInterface,
                protocol: "udp",
                "dst-port": "53,67",
                action: "accept"
            });
            add(filter, `${key}:dns-tcp`, {
                chain: "input",
                "in-interface": vlanInterface,
                protocol: "tcp",
                "dst-port": "53",
                action: "accept"
            });
            add(filter, `${key}:input`, {
                chain: "input",
                "in-interface": vlanInterface,
                "connection-state": "new",
                action: "drop"
            });
            if (network.role === "iot" && context.polarisAddress)
                add(filter, `${key}:polaris`, {
                    chain: "forward",
                    "in-interface": vlanInterface,
                    "dst-address": context.polarisAddress,
                    action: "accept"
                });
            // An access point here informs a controller elsewhere on the LAN.
            if (network.role === "iot" && adoption && controller !== context.polarisAddress) {
                add(filter, `${key}:inform`, {
                    chain: "forward",
                    "in-interface": vlanInterface,
                    "dst-address": controller!,
                    protocol: "tcp",
                    "dst-port": "8080",
                    action: "accept"
                });
                add(filter, `${key}:stun`, {
                    chain: "forward",
                    "in-interface": vlanInterface,
                    "dst-address": controller!,
                    protocol: "udp",
                    "dst-port": "3478",
                    action: "accept"
                });
            }
            // Polaris's own address on this network: devices answer it, nothing else opens.
            const leg = legAddress(network);
            if (leg)
                add(filter, `${key}:leg`, {
                    chain: "forward",
                    "in-interface": vlanInterface,
                    "dst-address": leg,
                    action: "accept"
                });
            add(filter, `${key}:lan`, {
                chain: "forward",
                "in-interface": vlanInterface,
                "out-interface-list": "LAN",
                "connection-state": "new",
                action: "drop"
            });
            if (network.role === "guest")
                add(filter, `${key}:from-lan`, {
                    chain: "forward",
                    "in-interface-list": "LAN",
                    "out-interface": vlanInterface,
                    "connection-state": "new",
                    action: "drop"
                });
        }
        if (!network.internet)
            add(filter, `${key}:internet`, {
                chain: "forward",
                "in-interface": vlanInterface,
                "out-interface-list": "!LAN",
                action: "drop"
            });
    }

    const v6 = plan.networks.filter((one) => one.ipv6);
    const pool = context.ipv6Pool ?? null;
    if (pool)
        for (const network of v6) {
            const { vlanInterface } = namesOf(network);
            owned.push({
                menu: "/ipv6/address",
                key: `net:${network.id}:v6`,
                // The address the router computes from the pool is never compared.
                fields: { "from-pool": pool, interface: vlanInterface, advertise: "yes" },
                onAdd: { address: "::1/64" }
            });
        }
    // The same isolation the IPv4 firewall gives a guest or IoT network.
    for (const network of v6) {
        if (!pool || (network.role === "trusted" && network.internet)) continue;
        const { vlanInterface } = namesOf(network);
        const rule = (key: string, fields: Record<string, string>) =>
            owned.push({
                menu: IPV6_FILTER,
                key: `fw6:${network.id}:${key}`,
                fields: { "in-interface": vlanInterface, ...fields }
            });
        if (network.role !== "trusted") {
            rule("dns", {
                chain: "input",
                protocol: "udp",
                "dst-port": "53,547",
                action: "accept"
            });
            rule("icmp", { chain: "input", protocol: "icmpv6", action: "accept" });
            rule("input", { chain: "input", "connection-state": "new", action: "drop" });
            rule("lan", {
                chain: "forward",
                "out-interface-list": "LAN",
                "connection-state": "new",
                action: "drop"
            });
        }
        if (!network.internet)
            rule("internet", { chain: "forward", "out-interface-list": "!LAN", action: "drop" });
    }

    if (needsVlanFiltering(plan))
        foreign.push({
            menu: "/interface/bridge",
            by: "name",
            value: bridge,
            fields: { "vlan-filtering": "yes" }
        });
    if (plan.networks.length > 0) {
        foreign.push({
            menu: "/ip/dns",
            by: null,
            value: "",
            fields: { "allow-remote-requests": "yes" }
        });
    }

    const hotspot = context.portalMenus || plan.networks.some((one) => one.portal);
    return {
        menus: [
            "/interface/list",
            "/interface/vlan",
            "/interface/bridge/vlan",
            "/ip/address",
            "/interface/list/member",
            "/ip/pool",
            "/ip/dhcp-server",
            "/ip/dhcp-server/option",
            "/ip/dhcp-server/network",
            "/ip/dhcp-server/lease",
            ...(hotspot ? HOTSPOT_MENUS : []),
            filter,
            ...(pool && v6.length > 0 ? ["/ipv6/address", IPV6_FILTER] : [])
        ],
        owned,
        foreign,
        ordered: [filter, ...(pool && v6.length > 0 ? [IPV6_FILTER] : [])],
        writable: NETWORK_WRITABLE
    };
}

const NETWORK_WRITABLE: Readonly<Record<string, readonly string[]>> = {
    "/interface/list": ["name"],
    "/interface/vlan": ["name", "vlan-id", "interface"],
    "/interface/bridge/vlan": ["bridge", "vlan-ids", "tagged", "untagged"],
    "/ip/address": ["address", "interface"],
    "/interface/list/member": ["list", "interface"],
    "/ip/pool": ["name", "ranges"],
    "/ip/dhcp-server": ["name", "interface", "address-pool", "lease-time", "disabled"],
    "/ip/dhcp-server/network": [
        "address",
        "gateway",
        "dns-server",
        "domain",
        "ntp-server",
        "dhcp-option"
    ],
    "/ip/dhcp-server/lease": ["server", "mac-address", "address"],
    "/ip/firewall/filter": FILTER_WRITABLE,
    ...IPV6_WRITABLE,
    ...HOTSPOT_WRITABLE
};

/**
 * The router's side of a Wi-Fi network's weekly hours: a drop on what the network
 * forwards in the hours outside them, decided by the router's own clock, so it holds
 * with Polaris down and needs no scheduler to be missed. A network that is switched
 * off, or has no hours, writes nothing. Pure.
 */
export function wifiHoursRecords(network: RouterNetwork): OwnedRecord[] {
    const hours = network.wifi?.hours;
    if (!network.wifi || !network.wifi.enabled || !hours) return [];
    const { vlanInterface } = namesOf(network);
    return closedWindows(hours).map((window) => ({
        menu: "/ip/firewall/filter",
        key: `fw:${network.id}:hours:${window.part}`,
        fields: {
            chain: "forward",
            "in-interface": vlanInterface,
            time: window.time,
            action: "drop"
        }
    }));
}
