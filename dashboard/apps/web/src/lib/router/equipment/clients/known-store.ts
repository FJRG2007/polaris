/**
 * What Polaris keeps of the devices a router has seen: the name an operator gave
 * each, when it was first and last seen, and the addresses it held.
 *
 * One row per device (and per address), not one document per router: a building's
 * tens of thousands of devices are written a statement per batch and read a page at
 * a time, with no ceiling but the database's. A router's old document
 * (`router.equipment.clients.<id>`) is copied in on its first read, and removed
 * only once the copy is in, so a name is never lost.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { clientsKey } from "../service";
import { getSetting, setSetting } from "@/lib/setting-store";
import { macOf, type Client, type KnownClient } from "./merge";

/** A device's last-seen time is written at most this often. */
export const SEEN_EVERY_MS = 60_000;
/** Rows per statement: well under the database's bind-parameter limit. */
export const WRITE_CHUNK = 2000;
/** An unnamed device, and an address, unseen this long are forgotten. */
export const KEEP_MS = 400 * 24 * 3600_000;
/** How often the forgetting runs, per process. */
const PRUNE_EVERY_MS = 24 * 3600_000;

const legacySchema = z.record(
    z.string(),
    z.object({
        name: z.string().max(64).default(""),
        firstSeen: z.string(),
        lastSeen: z.string(),
        line: z.boolean().optional()
    })
);

function chunks<T>(all: readonly T[], size = WRITE_CHUNK): T[][] {
    const out: T[][] = [];
    for (let at = 0; at < all.length; at += size) out.push(all.slice(at, at + size));
    return out;
}

function dateOf(value: string, fallback: Date): Date {
    const time = Date.parse(value);
    return Number.isNaN(time) ? fallback : new Date(time);
}

/** The old per-router document, or null when there is none or it cannot be read. */
async function legacyOf(routerId: string): Promise<z.infer<typeof legacySchema> | null> {
    const raw = await getSetting(clientsKey(routerId));
    if (!raw) return null;
    try {
        const parsed = legacySchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/**
 * Copies the old document's devices into the table, the ones the table lacks, then
 * drops the document. A document that cannot be read is left where it is.
 */
async function backfill(routerId: string): Promise<void> {
    const legacy = await legacyOf(routerId);
    if (!legacy) return;
    const now = new Date();
    const rows = Object.entries(legacy).flatMap(([key, one]) => {
        const mac = macOf(key);
        return mac
            ? [
                  {
                      routerId,
                      mac,
                      name: one.name,
                      firstSeen: dateOf(one.firstSeen, now),
                      lastSeen: dateOf(one.lastSeen, now),
                      line: one.line === true
                  }
              ]
            : [];
    });
    for (const part of chunks(rows))
        await prisma.routerKnownClient.createMany({ data: part, skipDuplicates: true });
    await setSetting(clientsKey(routerId), null);
}

/** Every device kept for a router, by MAC. */
export async function readKnown(routerId: string): Promise<Record<string, KnownClient>> {
    await backfill(routerId);
    const rows = await prisma.routerKnownClient.findMany({
        where: { routerId },
        select: { mac: true, name: true, firstSeen: true, lastSeen: true, line: true }
    });
    return Object.fromEntries(
        rows.map((one) => [
            one.mac,
            {
                name: one.name,
                firstSeen: one.firstSeen.toISOString(),
                lastSeen: one.lastSeen.toISOString(),
                ...(one.line ? { line: true } : {})
            }
        ])
    );
}

let prunedAt = 0;

/** Forgets unnamed devices and addresses nobody has seen for `KEEP_MS`. */
async function prune(now: number): Promise<void> {
    if (now - prunedAt < PRUNE_EVERY_MS) return;
    prunedAt = now;
    const before = new Date(now - KEEP_MS);
    await prisma.routerKnownClient.deleteMany({ where: { name: "", lastSeen: { lt: before } } });
    await prisma.routerClientAddress.deleteMany({ where: { lastSeen: { lt: before } } });
}

/**
 * What a read that saw `clients` changes: the devices new here, those due a new
 * last-seen, those only the provider's side showed (`marked`, never saved when new,
 * so they stay hidden once gone), and those that turned up inside (`cleared`).
 */
export function seenChanges(
    known: Readonly<Record<string, KnownClient>>,
    clients: readonly Client[],
    now: number
): { fresh: string[]; due: string[]; marked: string[]; cleared: string[] } {
    const fresh: string[] = [];
    const due: string[] = [];
    const marked: string[] = [];
    const cleared: string[] = [];
    for (const client of clients) {
        const was = known[client.mac];
        if (client.line) {
            if (was && !was.line) marked.push(client.mac);
            continue;
        }
        if (!client.online) continue;
        if (was?.line) cleared.push(client.mac);
        else if (!was) fresh.push(client.mac);
        else if (now - Date.parse(was.lastSeen) >= SEEN_EVERY_MS) due.push(client.mac);
    }
    return { fresh, due, marked, cleared };
}

/** Writes what a read of the router saw: new devices, a fresher last-seen, the addresses held. */
export async function recordSeen(
    routerId: string,
    known: Readonly<Record<string, KnownClient>>,
    clients: readonly Client[],
    now: number
): Promise<void> {
    const stamp = new Date(now);
    const { fresh, due, marked, cleared } = seenChanges(known, clients, now);
    for (const part of chunks(fresh))
        await prisma.routerKnownClient.createMany({
            data: part.map((mac) => ({
                routerId,
                mac,
                firstSeen: stamp,
                lastSeen: stamp
            })),
            skipDuplicates: true
        });
    for (const part of chunks(due))
        await prisma.routerKnownClient.updateMany({
            where: { routerId, mac: { in: part } },
            data: { lastSeen: stamp }
        });
    for (const part of chunks(marked))
        await prisma.routerKnownClient.updateMany({
            where: { routerId, mac: { in: part } },
            data: { line: true }
        });
    for (const part of chunks(cleared))
        await prisma.routerKnownClient.updateMany({
            where: { routerId, mac: { in: part } },
            data: { line: false, lastSeen: stamp }
        });
    // One row per device and address: the statement cannot touch a row twice.
    const held = new Map<string, { mac: string; address: string; network: string }>();
    for (const client of clients)
        if (client.online && !client.line)
            for (const address of client.ips)
                held.set(`${client.mac}|${address}`, {
                    mac: client.mac,
                    address,
                    network: client.network?.id ?? ""
                });
    for (const part of chunks([...held.values()])) await upsertAddresses(routerId, part, stamp);
    await prune(now).catch(() => undefined);
}

/** One statement per batch: new addresses are added, a held one has its last-seen moved up once a minute. */
async function upsertAddresses(
    routerId: string,
    rows: readonly { mac: string; address: string; network: string }[],
    stamp: Date
): Promise<void> {
    const macs = rows.map((one) => one.mac);
    const addresses = rows.map((one) => one.address);
    const networks = rows.map((one) => one.network);
    await prisma.$executeRaw`
        INSERT INTO "RouterClientAddress" ("id", "routerId", "mac", "address", "network", "firstSeen", "lastSeen")
        SELECT gen_random_uuid(), ${routerId}::uuid, "mac", "address", "network", ${stamp}::timestamp, ${stamp}::timestamp
        FROM unnest(${macs}::text[], ${addresses}::text[], ${networks}::text[]) AS t("mac", "address", "network")
        ON CONFLICT ("routerId", "mac", "address") DO UPDATE
        SET "lastSeen" = EXCLUDED."lastSeen", "network" = EXCLUDED."network"
        WHERE "RouterClientAddress"."lastSeen" < EXCLUDED."lastSeen" - interval '1 minute'`;
}

/** Gives a device a name, or takes it back with an empty one. A device never seen gets no row for an empty name. */
export async function renameKnown(
    routerId: string,
    mac: string,
    name: string,
    now: number
): Promise<void> {
    const stamp = new Date(now);
    if (name === "") {
        await prisma.routerKnownClient.updateMany({ where: { routerId, mac }, data: { name } });
        return;
    }
    await prisma.routerKnownClient.upsert({
        where: { routerId_mac: { routerId, mac } },
        create: { routerId, mac, name, firstSeen: stamp, lastSeen: stamp },
        update: { name }
    });
}

/** Removes what is kept of these devices: their names and when they were seen. */
export async function forgetDevices(routerId: string, macs: readonly string[]): Promise<void> {
    for (let at = 0; at < macs.length; at += WRITE_CHUNK)
        await prisma.routerKnownClient.deleteMany({
            where: { routerId, mac: { in: macs.slice(at, at + WRITE_CHUNK) } }
        });
}

/** Removes everything kept for a router. */
export async function forgetKnown(routerId: string): Promise<void> {
    await prisma.routerKnownClient.deleteMany({ where: { routerId } });
    await prisma.routerClientAddress.deleteMany({ where: { routerId } });
    await setSetting(clientsKey(routerId), null);
}

/* ------------------------------------------------------------------ paging */

export const KNOWN_PAGE = { default: 50, max: 200 } as const;

export const knownQuerySchema = z.object({
    q: z.string().trim().max(64).default(""),
    named: z.boolean().default(false),
    cursor: z.string().max(200).default(""),
    limit: z.coerce.number().int().min(1).max(KNOWN_PAGE.max).default(KNOWN_PAGE.default)
});
export type KnownQuery = z.infer<typeof knownQuerySchema>;

export interface KnownRow extends KnownClient {
    readonly mac: string;
}

export interface KnownPage {
    readonly items: readonly KnownRow[];
    /** Pass back as `cursor`; null on the last page. */
    readonly next: string | null;
}

/** A cursor is the last row's seen-time and id, so a page costs one indexed range read. */
function encodeCursor(row: { lastSeen: Date; id: string }): string {
    return Buffer.from(`${row.lastSeen.toISOString()}|${row.id}`, "utf8").toString("base64url");
}

function decodeCursor(cursor: string): { lastSeen: Date; id: string } | null {
    if (cursor === "") return null;
    const [time, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
    const lastSeen = new Date(time ?? "");
    return id && !Number.isNaN(lastSeen.getTime()) ? { lastSeen, id } : null;
}

/** The devices kept for a router, newest seen first, filtered and cut into pages in the database. */
export async function pageKnown(routerId: string, input: unknown): Promise<KnownPage> {
    const query = knownQuerySchema.parse(input);
    await backfill(routerId);
    const after = decodeCursor(query.cursor);
    const needle = query.q;
    const rows = await prisma.routerKnownClient.findMany({
        where: {
            routerId,
            ...(query.named ? { name: { not: "" } } : {}),
            ...(needle !== ""
                ? {
                      OR: [
                          { mac: { startsWith: needle.toUpperCase() } },
                          { name: { contains: needle, mode: "insensitive" as const } }
                      ]
                  }
                : {}),
            ...(after
                ? {
                      OR: [
                          { lastSeen: { lt: after.lastSeen } },
                          { lastSeen: after.lastSeen, id: { lt: after.id } }
                      ]
                  }
                : {})
        },
        orderBy: [{ lastSeen: "desc" }, { id: "desc" }],
        take: query.limit + 1
    });
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
        items: page.map((one) => ({
            mac: one.mac,
            name: one.name,
            firstSeen: one.firstSeen.toISOString(),
            lastSeen: one.lastSeen.toISOString()
        })),
        next: last && rows.length > query.limit ? encodeCursor(last) : null
    };
}

export interface AddressRow {
    readonly address: string;
    readonly network: string;
    readonly firstSeen: string;
    readonly lastSeen: string;
}

/** The addresses a device held, newest first: its IP history. */
export async function addressHistory(
    routerId: string,
    mac: string,
    limit = 100
): Promise<AddressRow[]> {
    const rows = await prisma.routerClientAddress.findMany({
        where: { routerId, mac },
        orderBy: { lastSeen: "desc" },
        take: Math.min(Math.max(limit, 1), 500)
    });
    return rows.map((one) => ({
        address: one.address,
        network: one.network,
        firstSeen: one.firstSeen.toISOString(),
        lastSeen: one.lastSeen.toISOString()
    }));
}
