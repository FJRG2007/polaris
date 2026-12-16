/**
 * The devices on a router's networks, read live and kept a little.
 *
 * Read: the router's DHCP leases, ARP table and bridge host table, joined with the
 * clients Polaris's own access points report in their informs (`merge.ts`). Kept,
 * per router: the name an operator gave a device and when it was first and last
 * seen, which no router holds for a device that went away. The merged list is held
 * a few seconds so that paging and typing in the search do not each read the
 * router again.
 *
 * Server-only.
 */

import { z } from "zod";
import type { RosRecord } from "../routeros";
import type { Transport } from "../transport";
import { nativeView } from "../inform/service";
import { storedPlan } from "../network-service";
import { getSetting, setSetting } from "@/lib/setting-store";
import { clientsKey, EquipmentRefusal, findEquipment, refusalFrom, routerOf } from "../service";
import * as merge from "./merge";
import * as rules from "./rules";

/** More devices than a home or an office has; the oldest unnamed ones are forgotten past it. */
export const MAX_KNOWN = 2048;
/** How long a merged list is reused. */
const HOLD_MS = 8_000;
/** A device's last-seen time is written at most this often. */
const SEEN_EVERY_MS = 60_000;

const knownSchema = z.record(
    z.string(),
    z.object({
        name: z.string().max(64).default(""),
        firstSeen: z.string(),
        lastSeen: z.string()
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
export function trimKnown(known: Record<string, merge.KnownClient>): Record<string, merge.KnownClient> {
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
        if (!client.online) continue;
        const was = known[client.mac];
        const stamp = new Date(now).toISOString();
        if (!was) {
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
            "last-seen"
        ]
    ],
    arp: [
        "/ip/arp",
        ["address", "mac-address", "interface", "status", "disabled", "invalid", "dynamic"]
    ],
    hosts: ["/interface/bridge/host", ["mac-address", "on-interface", "vid", "local"]],
    blocks: [rules.RAW, [".id", "comment", "disabled"]],
    queues: [rules.QUEUE, [".id", "comment", "max-limit", "bytes"]]
} as const;

interface Held {
    readonly at: number;
    readonly clients: readonly merge.Client[];
    /** A source the router refused: the list is what the others could tell. */
    readonly limited: boolean;
}

const held = new Map<string, Held>();
const reading = new Map<string, Promise<Held>>();

export function forgetClients(routerId: string): void {
    held.delete(routerId);
}

async function readFromRouter(routerId: string, transport?: Transport, now = Date.now()) {
    const stored = await findEquipment(routerId);
    if (stored.kind !== "routeros") throw new EquipmentRefusal("missing");
    const router = routerOf(stored, transport);
    const names = Object.keys(SOURCES) as (keyof typeof SOURCES)[];
    const [answers, plan, known, stations] = await Promise.all([
        Promise.allSettled(names.map((name) => router.list(SOURCES[name][0], SOURCES[name][1]))),
        storedPlan(routerId),
        readKnown(routerId),
        accessPointStations(now)
    ]);
    const failed = answers.filter((one) => one.status === "rejected");
    // Every source refusing is the router being gone or the sign-in being wrong: say so.
    if (failed.length === answers.length) throw refusalFrom(failed[0]!.reason);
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
        rules: rules.readRules(rows.blocks, rows.queues),
        stations,
        networks,
        known,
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
    return { at: now, clients, limited: failed.length > 0 } satisfies Held;
}

/** Every device, from the router; reused for a few seconds unless `fresh`. */
export async function readClients(
    routerId: string,
    options: { transport?: Transport; fresh?: boolean; now?: number } = {}
): Promise<Held> {
    const now = options.now ?? Date.now();
    const kept = held.get(routerId);
    if (kept && !options.fresh && now - kept.at < HOLD_MS) return kept;
    const pending = reading.get(routerId);
    if (pending && !options.fresh) return pending;
    const run = readFromRouter(routerId, options.transport, now)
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

export interface ClientList extends merge.ClientPage {
    readonly networks: readonly merge.ClientNetwork[];
    readonly limited: boolean;
}

/** One page of the devices, filtered and searched here: the screen never receives them all. */
export async function listClients(
    routerId: string,
    query: unknown,
    options: { transport?: Transport; fresh?: boolean; now?: number } = {}
): Promise<ClientList> {
    const parsed = merge.clientQuerySchema.parse(query);
    const answer = await readClients(routerId, options);
    return {
        ...merge.pageClients(answer.clients, parsed),
        networks: merge.networkChoices(answer.clients),
        limited: answer.limited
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
    const stored = await findEquipment(parsed.routerId);
    if (stored.kind !== "routeros") throw new EquipmentRefusal("missing");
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
