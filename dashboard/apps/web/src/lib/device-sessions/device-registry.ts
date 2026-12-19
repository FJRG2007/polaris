/**
 * The account's physical devices on record (SessionDevice), kept in step with
 * the rows signed in on them.
 *
 * `./device-union` decides which rows share a device, from proof alone; this
 * writes that down - creating a device for proof never seen, folding two
 * devices into one when a row proves they were the same all along, and keeping
 * the columns the sessions list is searched and cut by - and keeps every
 * address a device has been seen at.
 *
 * Nothing here may cost anyone their session. The session guard calls in
 * without waiting and every failure is logged and dropped: the worst a lost
 * write does is leave a row on a device of its own until the list is next read.
 */

import { randomUUID } from "node:crypto";
import { Prisma, prisma } from "@polaris/db";
import {
    proofKey,
    summarizeDevice,
    unionDevices,
    wordColumn,
    type DeviceRowFacts,
    type Proof
} from "@/lib/device-sessions/device-union";

type Tx = Prisma.TransactionClient;

/** The proofs that only ever name one row. */
const ROW_PROOFS = ["session", "cli", "extension", "client"] as const;

/** The most addresses one device keeps; the oldest seen go first. */
const ADDRESSES_KEPT = 200;

/** Proof lookups per query, so a long list is never one enormous IN. */
const PROOF_CHUNK = 200;

/** One device change per account at a time: two tabs settling the same new
 *  browser would otherwise each create a device for it. */
async function lockAccount(tx: Tx, userId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`polaris.session-devices:${userId}`}))`;
}

/** The device each proof is recorded against, by proof key. */
async function recordedProofs(
    tx: Tx,
    userId: string,
    proofs: readonly Proof[]
): Promise<Map<string, string>> {
    const known = new Map<string, string>();
    for (let at = 0; at < proofs.length; at += PROOF_CHUNK) {
        const chunk = proofs.slice(at, at + PROOF_CHUNK);
        const rows = await tx.sessionDeviceProof.findMany({
            where: { userId, OR: chunk.map((proof) => ({ kind: proof.kind, value: proof.value })) },
            select: { kind: true, value: true, deviceId: true }
        });
        for (const row of rows) known.set(`${row.kind}:${row.value}`, row.deviceId);
    }
    return known;
}

/** Fold `others` into `target`: their proofs, addresses and sessions become its. */
async function mergeDevices(tx: Tx, target: string, others: readonly string[]): Promise<void> {
    if (others.length === 0) return;
    await tx.sessionDeviceProof.updateMany({
        where: { deviceId: { in: [...others] } },
        data: { deviceId: target }
    });
    await tx.sessionState.updateMany({
        where: { deviceId: { in: [...others] } },
        data: { deviceId: target }
    });
    const moving = await tx.sessionDeviceAddress.findMany({
        where: { deviceId: { in: [...others] } },
        select: { ip: true, country: true, movedFrom: true, firstSeenAt: true, lastSeenAt: true }
    });
    for (const address of moving) await keepAddress(tx, target, address);
    const firstSeen = await tx.sessionDevice.aggregate({
        where: { id: { in: [target, ...others] } },
        _min: { firstSeenAt: true }
    });
    // A name the account gave one of them survives the fold, the target's first.
    const named = await tx.sessionDevice.findFirst({
        where: { id: { in: [target, ...others] }, customLabel: { not: null } },
        orderBy: { customLabelAt: "desc" },
        select: { id: true, customLabel: true, customLabelAt: true }
    });
    const keepName =
        named && named.id !== target
            ? (await tx.sessionDevice.count({
                  where: { id: target, customLabel: { not: null } }
              })) === 0
            : false;
    await tx.sessionDevice.deleteMany({ where: { id: { in: [...others] } } });
    await tx.sessionDevice.update({
        where: { id: target },
        data: {
            ...(firstSeen._min.firstSeenAt ? { firstSeenAt: firstSeen._min.firstSeenAt } : {}),
            ...(keepName
                ? { customLabel: named!.customLabel, customLabelAt: named!.customLabelAt }
                : {})
        }
    });
}

/**
 * Name one of the account's devices, or clear the name with null. Shown marked
 * as the account's own, beside what Polaris detected. False when the device is
 * not the account's.
 */
export async function nameSessionDevice(
    userId: string,
    deviceId: string,
    name: string | null
): Promise<boolean> {
    const written = await prisma.sessionDevice.updateMany({
        where: { id: deviceId, userId },
        data: { customLabel: name, customLabelAt: name ? new Date() : null }
    });
    return written.count === 1;
}

/**
 * The account saying two of its devices are one: `source`'s rows, proofs and
 * addresses fold into `target`, and its proofs are marked as put there by the
 * account, so the screen says so instead of passing it off as proof. False when
 * either device is not the account's, or they are the same.
 */
export async function joinSessionDevices(
    userId: string,
    source: string,
    target: string
): Promise<boolean> {
    if (source === target) return false;
    return prisma.$transaction(async (tx) => {
        await lockAccount(tx, userId);
        const owned = await tx.sessionDevice.count({
            where: { userId, id: { in: [source, target] } }
        });
        if (owned !== 2) return false;
        await tx.sessionDeviceProof.updateMany({
            where: { userId, deviceId: source },
            data: { joinedByUserAt: new Date() }
        });
        await mergeDevices(tx, target, [source]);
        return true;
    });
}

/** Record one address on a device, widening the time it was seen there. One
 *  statement, so a write racing it on the same address widens it instead of
 *  failing; a device already gone records nothing. */
async function keepAddress(
    tx: Tx,
    deviceId: string,
    address: {
        ip: string;
        country?: string | null;
        movedFrom?: string | null;
        firstSeenAt: Date;
        lastSeenAt: Date;
    }
): Promise<void> {
    const movedFrom =
        address.movedFrom && address.movedFrom !== address.ip ? address.movedFrom : null;
    const written = await tx.$queryRaw<{ inserted: boolean }[]>`
        INSERT INTO "SessionDeviceAddress" ("id", "deviceId", "ip", "country", "movedFrom", "firstSeenAt", "lastSeenAt")
        SELECT ${randomUUID()}::uuid, device."id", ${address.ip}, ${address.country ?? null}, ${movedFrom}, ${address.firstSeenAt}, ${address.lastSeenAt}
        FROM "SessionDevice" AS device
        WHERE device."id" = ${deviceId}::uuid
        ON CONFLICT ("deviceId", "ip") DO UPDATE SET
            "firstSeenAt" = LEAST("SessionDeviceAddress"."firstSeenAt", EXCLUDED."firstSeenAt"),
            "lastSeenAt" = GREATEST("SessionDeviceAddress"."lastSeenAt", EXCLUDED."lastSeenAt"),
            "country" = COALESCE("SessionDeviceAddress"."country", EXCLUDED."country"),
            "movedFrom" = COALESCE("SessionDeviceAddress"."movedFrom", EXCLUDED."movedFrom")
        WHERE EXCLUDED."firstSeenAt" < "SessionDeviceAddress"."firstSeenAt"
            OR EXCLUDED."lastSeenAt" > "SessionDeviceAddress"."lastSeenAt"
            OR ("SessionDeviceAddress"."country" IS NULL AND EXCLUDED."country" IS NOT NULL)
            OR ("SessionDeviceAddress"."movedFrom" IS NULL AND EXCLUDED."movedFrom" IS NOT NULL)
        RETURNING (xmax = 0) AS inserted`;
    if (!written[0]?.inserted) return;
    const count = await tx.sessionDeviceAddress.count({ where: { deviceId } });
    if (count > ADDRESSES_KEPT) {
        const stale = await tx.sessionDeviceAddress.findMany({
            where: { deviceId },
            orderBy: [{ lastSeenAt: "asc" }, { id: "asc" }],
            take: count - ADDRESSES_KEPT,
            select: { id: true }
        });
        await tx.sessionDeviceAddress.deleteMany({
            where: { id: { in: stale.map((row) => row.id) } }
        });
    }
}

/**
 * Write the devices these rows are on. With `whole`, the rows are everything
 * the account has signed in, so any other device on record is no longer live.
 * Returns the device id of every row, by row id.
 */
async function settle(
    tx: Tx,
    userId: string,
    rows: readonly DeviceRowFacts[],
    whole: boolean
): Promise<Map<string, string>> {
    await lockAccount(tx, userId);
    const allProofs = unionDevices(rows, new Map()).flatMap((component) => component.proofs);
    const known = await recordedProofs(tx, userId, allProofs);
    const components = unionDevices(rows, known);
    const placed = new Map<string, string>();
    const live: string[] = [];
    for (const component of components) {
        const summary = summarizeDevice(component.rows);
        const facts = {
            osVersion: summary.osVersion,
            hostname: summary.label,
            apps: summary.appVersions
        } satisfies Prisma.InputJsonObject;
        const searchText = [
            summary.label,
            summary.os,
            summary.osVersion,
            ...summary.browsers,
            ...summary.apps,
            ...summary.countries,
            ...component.rows.map((row) => row.ip)
        ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
        const columns = {
            label: summary.label,
            os: summary.os,
            osVersion: summary.osVersion,
            browsers: wordColumn(summary.browsers),
            apps: wordColumn(summary.apps),
            facts,
            live: true,
            lastSeenAt: summary.lastSeenAt
        };
        let target = component.known[0];
        if (!target) {
            const created = await tx.sessionDevice.create({
                data: {
                    userId,
                    ...columns,
                    countries: wordColumn(summary.countries),
                    search: searchText,
                    firstSeenAt: summary.lastSeenAt
                },
                select: { id: true }
            });
            target = created.id;
        } else {
            await mergeDevices(tx, target, component.known.slice(1));
            const held = await tx.sessionDevice.findUnique({
                where: { id: target },
                select: { countries: true, search: true, lastSeenAt: true }
            });
            // Countries and the search text keep what the device was seen with
            // before, so an address it left is still found by its history.
            const countries = new Set([
                ...(held?.countries ?? "").trim().split(/\s+/).filter(Boolean),
                ...summary.countries.map((code) => code.toLowerCase())
            ]);
            const words = new Set([
                ...(held?.search ?? "").split(" ").filter(Boolean),
                ...searchText.split(" ").filter(Boolean)
            ]);
            await tx.sessionDevice.update({
                where: { id: target },
                data: {
                    ...columns,
                    lastSeenAt:
                        held && held.lastSeenAt > summary.lastSeenAt
                            ? held.lastSeenAt
                            : summary.lastSeenAt,
                    countries: wordColumn([...countries]),
                    search: [...words].join(" ").slice(0, 4000)
                }
            });
        }
        const missing = component.proofs.filter((proof) => known.get(proofKey(proof)) !== target);
        if (missing.length > 0) {
            // A proof recorded against a device just folded into this one was
            // moved by the merge; the rest are new.
            await tx.sessionDeviceProof.createMany({
                data: missing.map((proof) => ({
                    userId,
                    kind: proof.kind,
                    value: proof.value,
                    deviceId: target
                })),
                skipDuplicates: true
            });
        }
        const sessions = component.rows
            .filter((row) => row.kind === "session")
            .map((row) => row.id);
        if (sessions.length > 0) {
            await tx.sessionState.updateMany({
                where: {
                    userId,
                    sessionId: { in: sessions },
                    OR: [{ deviceId: null }, { deviceId: { not: target } }]
                },
                data: { deviceId: target }
            });
        }
        for (const row of component.rows) {
            placed.set(row.id, target);
            if (row.ip) {
                await keepAddress(tx, target, {
                    ip: row.ip,
                    country: row.country,
                    firstSeenAt:
                        row.since && row.since < row.lastSeenAt ? row.since : row.lastSeenAt,
                    lastSeenAt: row.lastSeenAt
                });
            }
        }
        live.push(target);
    }
    if (whole) {
        await tx.sessionDevice.updateMany({
            where: { userId, live: true, id: { notIn: live } },
            data: { live: false }
        });
        // A device known only by rows of its own can never be recognized again
        // once they are gone, so it is not kept: only one with a browser,
        // machine, device or phone proof has a history worth continuing.
        await tx.sessionDevice.deleteMany({
            where: { userId, live: false, proofs: { every: { kind: { in: [...ROW_PROOFS] } } } }
        });
    }
    return placed;
}

/**
 * Bring the account's devices in step with everything it has signed in right
 * now: the sessions list calls this before reading its first page. Also the
 * backfill - a session from before devices were recorded is placed here.
 */
export async function syncAccountDevices(
    userId: string,
    rows: readonly DeviceRowFacts[]
): Promise<Map<string, string>> {
    return prisma.$transaction((tx) => settle(tx, userId, rows, true), { timeout: 20_000 });
}

/**
 * Place one session on its device, for the guard: when the session is new, and
 * again when what proves its device changes. Never awaited by the guard, never
 * thrown.
 */
export async function settleSessionDevice(userId: string, row: DeviceRowFacts): Promise<void> {
    try {
        await prisma.$transaction((tx) => settle(tx, userId, [row], false));
    } catch (error) {
        console.error("polaris: session device not recorded:", error);
    }
}

/**
 * A session on a known device seen at a new address: kept on the device's
 * history with where it moved from. Never awaited by the guard, never thrown.
 */
export async function noteDeviceAddress(input: {
    userId: string;
    deviceId: string;
    from: string | null;
    to: string;
    country?: string | null;
}): Promise<void> {
    try {
        const now = new Date();
        await prisma.$transaction(async (tx) => {
            await lockAccount(tx, input.userId);
            await keepAddress(tx, input.deviceId, {
                ip: input.to,
                country: input.country ?? null,
                movedFrom: input.from,
                firstSeenAt: now,
                lastSeenAt: now
            });
        });
    } catch (error) {
        console.error("polaris: device address not recorded:", error);
    }
}
