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
import { findRouter, refusalFrom, routerOf } from "../service";
import * as merge from "./merge";
import { MAX_SELECTED } from "./bulk-shapes";
import * as rules from "./rules";
import { timeoutsUntil } from "./timeouts";
import { memberPolicies } from "./policy-store";
import * as store from "./known-store";
import { withAppDevices } from "./app-devices";

/** How long a merged list is reused without asking the router again. */
const HOLD_MS = 8_000;
/** How long an older list is still shown at once, while a new one is read behind it. */
const STALE_MS = 10 * 60_000;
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
        store.readKnown(routerId),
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
    const read = rules.readRules(rows.blocks, rows.queues);
    // The router's clock is only asked for when something on it ends at a time.
    const clock =
        read.timeouts.length > 0 ? await router.one("/system/clock").catch(() => null) : null;
    const clients = merge.mergeClients({
        leases: rows.leases,
        arp: rows.arp,
        hosts: rows.hosts,
        neighbors: rows.neighbors,
        rules: read,
        timeouts: timeoutsUntil(read.timeouts, clock, now),
        stations,
        networks,
        known,
        policies,
        outside: sides.outside,
        bridges: sides.bridges,
        now
    });
    // A failed write loses nothing the next read cannot write again.
    await store.recordSeen(routerId, known, clients, now).catch((error) => {
        console.error("polaris: the devices a router has seen could not be kept:", error);
    });
    return {
        at: now,
        clients: await withAppDevices(clients),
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

/** Every device the filters match, by address and name: what "select all" takes. */
export async function selectableClients(
    routerId: string,
    query: unknown,
    options: { transport?: Transport } = {}
): Promise<{ mac: string; name: string }[]> {
    const parsed = merge.clientQuerySchema.parse(query);
    const answer = await readClients(routerId, options);
    return merge
        .matchingClients(answer.clients, parsed)
        .slice(0, MAX_SELECTED)
        .map((one) => ({ mac: one.mac, name: one.name }));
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
    await store.renameKnown(parsed.routerId, parsed.mac, parsed.name, now);
    forgetClients(parsed.routerId);
}
