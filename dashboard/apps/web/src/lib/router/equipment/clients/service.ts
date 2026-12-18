/**
 * The devices on a router's networks, read live and kept a little.
 *
 * Read: the router's DHCP leases, ARP table, IPv6 neighbors and bridge host table, joined with the
 * clients Polaris's own access points report in their informs (`merge.ts`). Kept,
 * per router: the name an operator gave a device and when it was first and last
 * seen, which no router holds for a device that went away.
 *
 * The router is read once, not once per screen. The merged list is reused for a few
 * seconds (so paging and typing in the search do not each read the router again) and
 * answered stale for minutes after that: a reader gets the last list at once and the
 * router is asked again behind it, so only the very first read after a restart waits
 * on RouterOS, which on a few thousand devices takes seconds.
 *
 * Server-only.
 */

import { z } from "zod";
import { RouterOsError, type RosRecord } from "../routeros";
import type { Transport } from "../transport";
import { nativeView } from "../inform/service";
import { storedPlan, storedWan } from "../network-service";
import { getSetting, setSetting } from "@/lib/setting-store";
import { clientsKey, findRouter, refusalFrom, routerOf } from "../service";
import * as merge from "./merge";
import * as rules from "./rules";
import { memberPolicies } from "./policy-store";

/** More devices than a home or an office has; the oldest unnamed ones are forgotten past it. */
export const MAX_KNOWN = 2048;
/** How long a merged list is reused without asking the router again. */
const HOLD_MS = 8_000;
/** How long an older list is still shown at once, while a new one is read behind it. */
const STALE_MS = 10 * 60_000;
/** A device's last-seen time is written at most this often. */
const SEEN_EVERY_MS = 60_000;

const knownSchema = z.record(
    z.string(),
    z.object({
        name: z.string().max(64).default(""),
        firstSeen: z.string(),
        lastSeen: z.string(),
        line: z.boolean().optional()
    })
);

async function readKnown(routerId: string): Promise<Record<string, merge.KnownClient>> {
    const raw = await getSetting(clientsKey(routerId));
    if (!raw) return {};
    try {
        const parsed = knownSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : {};
    } catch {
        return {};
    }
}

let writing: Promise<unknown> = Promise.resolve();

/** One change to the kept devices at a time, each reading what the one before it wrote. */
function serialized<T>(change: () => Promise<T>): Promise<T> {
    const next = writing.then(change, change);
    writing = next.catch(() => undefined);
    return next;
}

/** Keeps the newest `MAX_KNOWN`, named devices first. */
export function trimKnown(
    known: Record<string, merge.KnownClient>
): Record<string, merge.KnownClient> {
    const entries = Object.entries(known);
    if (entries.length <= MAX_KNOWN) return known;
    entries.sort(([, a], [, b]) => {
        if ((a.name !== "") !== (b.name !== "")) return a.name !== "" ? -1 : 1;
        return a.lastSeen < b.lastSeen ? 1 : a.lastSeen > b.lastSeen ? -1 : 0;
    });
    return Object.fromEntries(entries.slice(0, MAX_KNOWN));
}

/** What `known` becomes after a read that saw `clients`, or null when nothing changed. */
export function seenKnown(
    known: Readonly<Record<string, merge.KnownClient>>,
    clients: readonly merge.Client[],
    now: number
): Record<string, merge.KnownClient> | null {
    const next: Record<string, merge.KnownClient> = { ...known };
    let changed = false;
    for (const client of clients) {
        const was = known[client.mac];
        if (client.line) {
            if (was && !was.line) {
                next[client.mac] = { ...was, line: true };
                changed = true;
            }
            continue;
        }
        if (!client.online) continue;
        const stamp = new Date(now).toISOString();
        if (was?.line) {
            const { line: _line, ...rest } = was;
            next[client.mac] = { ...rest, lastSeen: stamp };
            changed = true;
        } else if (!was) {
            next[client.mac] = { name: "", firstSeen: stamp, lastSeen: stamp };
            changed = true;
        } else if (now - Date.parse(was.lastSeen) >= SEEN_EVERY_MS) {
            next[client.mac] = { ...was, lastSeen: stamp };
            changed = true;
        }
    }
    return changed ? trimKnown(next) : null;
}

/** The clients Polaris's own access points report, from the informs held in memory. */
export async function accessPointStations(now = Date.now()): Promise<merge.ApStation[]> {
    const view = await nativeView(now);
    return view.devices.flatMap((device) => {
        if (!device.online || !device.reading) return [];
        const ap = { mac: device.mac, name: device.reading.name || device.reading.model };
        return device.reading.stations.map((one) => ({ ...one, ap }));
    });
}

/** A menu's records and the fields read from them; a menu that refuses reads as empty. */
const SOURCES = {
    leases: [
        "/ip/dhcp-server/lease",
        [
            ".id",
            "mac-address",
            "address",
            "active-address",
            "host-name",
            "dynamic",
            "disabled",
            "status",
            "last-seen",
            "server",
            "expires-after",
            "comment",
            "class-id"
        ]
    ],
    arp: [
        "/ip/arp",
        ["address", "mac-address", "interface", "status", "disabled", "invalid", "dynamic"]
    ],
    hosts: ["/interface/bridge/host", ["mac-address", "on-interface", "vid", "local"]],
    neighbors: ["/ipv6/neighbor", ["address", "mac-address", "status"]],
    blocks: [rules.RAW, [".id", "comment", "disabled"]],
    queues: [rules.QUEUE, [".id", "comment", "max-limit", "bytes"]]
} as const;

export interface Held {
    readonly at: number;
    readonly clients: readonly merge.Client[];
    /** A source the router refused: the list is what the others could tell. */
    readonly limited: boolean;
    /** Every source of a device's addresses answered: one missing here is one it has not got. */
    readonly addressed: boolean;
}

/** The sources that say which addresses a device has. */
const ADDRESSED: readonly (keyof typeof SOURCES)[] = ["leases", "arp", "neighbors"];

/** The lease fields every RouterOS answers; `class-id` and friends come on newer ones only. */
const LEASE_BASE = SOURCES.leases[1].slice(0, 9);

const held = new Map<string, Held>();
const reading = new Map<string, Promise<Held>>();

export function forgetClients(routerId: string): void {
    held.delete(routerId);
}

/**
 * Which ports face the provider and which interfaces are bridges. Only marks rows: a
 * router that will not answer these still has its devices, with nothing set aside.
 */
async function readSides(
    router: Pick<ReturnType<typeof routerOf>, "list">,
    routerId: string
): Promise<{ outside: string[]; bridges: string[] }> {
    const [members, dhcpClients, interfaces, wan] = await Promise.all([
        router.list("/interface/list/member", ["list", "interface", "disabled"]).catch(() => []),
        router.list("/ip/dhcp-client", ["interface", "disabled"]).catch(() => []),
        router.list("/interface", ["name", "type"]).catch(() => []),
        storedWan(routerId).catch(() => null)
    ]);
    return {
        outside: merge.outsidePorts({
            lines: wan?.lines.map((one) => one.interface) ?? [],
            members,
            dhcpClients
        }),
        bridges: interfaces.filter((one) => one.type === "bridge").map((one) => one.name ?? "")
    };
}

async function readFromRouter(routerId: string, transport?: Transport, now = Date.now()) {
    const router = routerOf(await findRouter(routerId), transport);
    const names = Object.keys(SOURCES) as (keyof typeof SOURCES)[];
    const [answers, plan, known, stations, policies, sides] = await Promise.all([
        Promise.allSettled(
            names.map((name) =>
                name === "leases"
                    ? // A RouterOS that does not know a field refuses the whole menu: ask again for the basics.
                      router
                          .list(SOURCES.leases[0], SOURCES.leases[1])
                          .catch(() => router.list(SOURCES.leases[0], LEASE_BASE))
                    : router.list(SOURCES[name][0], SOURCES[name][1])
            )
        ),
        storedPlan(routerId),
        readKnown(routerId),
        accessPointStations(now),
        memberPolicies(routerId).catch(() => ({})),
        readSides(router, routerId)
    ]);
    const refused = names.flatMap((name, index) => {
        const answer = answers[index]!;
        return answer.status === "rejected" ? [{ name, reason: answer.reason as unknown }] : [];
    });
    // Every source refusing is the router being gone or the sign-in being wrong: say so.
    if (refused.length === names.length) throw refusalFrom(refused[0]!.reason);
    // A router without the IPv6 package has no neighbors to share, which is a whole answer.
    const failed = refused.filter(
        ({ name, reason }) =>
            !(name === "neighbors" && reason instanceof RouterOsError && reason.code === "notFound")
    );
    const rows = Object.fromEntries(
        names.map((name, index) => {
            const answer = answers[index]!;
            return [name, answer.status === "fulfilled" ? answer.value : ([] as RosRecord[])];
        })
    ) as Record<keyof typeof SOURCES, RosRecord[]>;
    const networks: merge.ClientNetwork[] = plan.networks.map((one) => ({
        id: one.id,
        name: one.name,
        vlan: one.vlan,
        cidr: one.cidr
    }));
    const clients = merge.mergeClients({
        leases: rows.leases,
        arp: rows.arp,
        hosts: rows.hosts,
        neighbors: rows.neighbors,
        rules: rules.readRules(rows.blocks, rows.queues),
        stations,
        networks,
        known,
        policies,
        outside: sides.outside,
        bridges: sides.bridges,
        now
    });
    const next = seenKnown(known, clients, now);
    if (next)
        await serialized(async () => {
            // A rename made while this read was in flight is kept: merged onto the latest.
            const latest = await readKnown(routerId);
            const merged = { ...next };
            for (const [mac, one] of Object.entries(latest))
                if (one.name !== "") merged[mac] = { ...(merged[mac] ?? one), name: one.name };
            await setSetting(clientsKey(routerId), JSON.stringify(merged));
        });
    return {
        at: now,
        clients,
        limited: failed.length > 0,
        addressed: !failed.some(({ name }) => ADDRESSED.includes(name))
    } satisfies Held;
}

function refresh(routerId: string, transport: Transport | undefined, now: number): Promise<Held> {
    const pending = reading.get(routerId);
    if (pending) return pending;
    const run = readFromRouter(routerId, transport, now)
        .then((answer) => {
            held.set(routerId, answer);
            return answer;
        })
        .finally(() => {
            if (reading.get(routerId) === run) reading.delete(routerId);
        });
    reading.set(routerId, run);
    return run;
}

/**
 * Every device, from the router. A list read in the last few seconds is returned as
 * is; one up to ten minutes old is returned as is too, while the router is read
 * again behind it; only `fresh` (an action's own check) or a first read waits.
 */
export async function readClients(
    routerId: string,
    options: { transport?: Transport; fresh?: boolean; now?: number } = {}
): Promise<Held> {
    const now = options.now ?? Date.now();
    const kept = held.get(routerId);
    if (kept && !options.fresh) {
        const age = now - kept.at;
        if (age < HOLD_MS) return kept;
        if (age < STALE_MS) {
            // Behind the answer: a failed read leaves the last list standing.
            void refresh(routerId, options.transport, now).catch(() => undefined);
            return kept;
        }
    }
    if (options.fresh) {
        // A read in flight began before the change this one follows: wait for its own.
        await reading.get(routerId)?.catch(() => undefined);
    }
    return refresh(routerId, options.transport, now);
}

export interface ClientList extends merge.ClientPage {
    readonly networks: readonly merge.ClientNetwork[];
    readonly limited: boolean;
    /** When the router was read, as the list shown is from: a list can be a few minutes old. */
    readonly readAt: string;
}

/** One page of the devices, filtered and searched here: the screen never receives them all. */
export async function listClients(
    routerId: string,
    query: unknown,
    options: { transport?: Transport; fresh?: boolean; now?: number; selfIp?: string | null } = {}
): Promise<ClientList> {
    const parsed = merge.clientQuerySchema.parse(query);
    const answer = await readClients(routerId, options);
    return {
        ...merge.pageClients(answer.clients, parsed, options.selfIp ?? null),
        networks: merge.networkChoices(answer.clients),
        limited: answer.limited,
        readAt: new Date(answer.at).toISOString()
    };
}

/* ---------------------------------------------------------------- renaming */

export const renameSchema = z.object({
    routerId: z.string().uuid(),
    mac: z
        .string()
        .transform((value) => merge.macOf(value) ?? "")
        .refine((value) => value !== "", "badMac"),
    // Empty clears the name. Control characters never reach a screen.
    name: z
        .string()
        .trim()
        .max(64, "tooLong")
        .regex(/^[^\p{Cc}]*$/u, "badText")
});

/** Gives a device a name Polaris shows everywhere, or takes it back with an empty one. */
export async function renameClient(input: unknown, now = Date.now()): Promise<void> {
    const parsed = renameSchema.parse(input);
    await findRouter(parsed.routerId);
    await serialized(async () => {
        const known = await readKnown(parsed.routerId);
        const stamp = new Date(now).toISOString();
        const was = known[parsed.mac] ?? { name: "", firstSeen: stamp, lastSeen: stamp };
        const next = { ...known, [parsed.mac]: { ...was, name: parsed.name } };
        // Nothing worth keeping about a device with no name that was never seen.
        if (parsed.name === "" && !known[parsed.mac]) return;
        await setSetting(clientsKey(parsed.routerId), JSON.stringify(trimKnown(next)));
    });
    forgetClients(parsed.routerId);
}
