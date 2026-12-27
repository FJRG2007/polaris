/**
 * "This device replaces that one": a lamp that was reset and added again is the
 * same lamp to the house, and everything built on the old entry moves to the
 * new one before the old is removed.
 *
 * Carried over: the name, the area, the place and room, whether it may be
 * operated, its battery line, which readings are kept, its labels (so its
 * groups), the automations and wall panels that name it - Places' own and the
 * central ones - what was lent of it, and its history (events and readings),
 * which is moved rather than lost: a row the new device already has is kept as
 * it is and the old duplicate goes with the old entry.
 *
 * All or nothing: one transaction, so a failure leaves both devices as they were.
 *
 * Server-only.
 */

import * as devices from "./devices";
import * as live from "./device-live";
import { host } from "@polaris/app-host";
import { HomeError } from "./home-error";
import { Prisma, prisma } from "@polaris/db";
import { type DeviceView } from "./device-kinds";
import { mergedLabels, replaceIssue, swapId } from "./device-replace-kinds";

const { dropGrantsFor } = host.accessGrants;

/** The most documents of one table rewritten for one replacement. */
const REWRITE_LIMIT = 500;

const ROW = {
    id: true,
    kind: true,
    name: true,
    zone: true,
    placeId: true,
    roomId: true,
    controllable: true,
    batteryLowPercent: true,
    readingsOff: true,
    goneAt: true,
    online: true,
    labels: { select: { labelId: true } }
} as const;

type Tx = Prisma.TransactionClient;

/** The JSON columns that can name a device, by table. Fixed here, never taken
 *  from input, because they are put into the statement as identifiers. */
const REFERENCES = [
    ["PlaceAutomation", "definition"],
    ["PlacePanel", "cards"],
    ["Automation", "draft"],
    ["AutomationVersion", "graph"]
] as const;

/** The tables that hold a device's history, with the columns that make a row
 *  the same row (what a move must not collide with). */
const HISTORY = [
    [
        "PlaceDeviceEvent",
        `"externalId" IS NOT NULL AND e."externalId" = "PlaceDeviceEvent"."externalId"`
    ],
    [
        "PlaceDeviceReading",
        `e."measure" = "PlaceDeviceReading"."measure" AND e."at" = "PlaceDeviceReading"."at"`
    ],
    [
        "PlaceDeviceReadingHour",
        `e."measure" = "PlaceDeviceReadingHour"."measure" AND e."hour" = "PlaceDeviceReadingHour"."hour"`
    ]
] as const;

/** Move a device's history onto another, additively: nothing is deleted here. */
async function moveHistory(tx: Tx, from: string, to: string): Promise<void> {
    for (const [table, same] of HISTORY) {
        await tx.$executeRaw(
            Prisma.sql`UPDATE ${Prisma.raw(`"${table}"`)} SET "deviceId" = ${to}::uuid WHERE "deviceId" = ${from}::uuid AND NOT EXISTS (SELECT 1 FROM ${Prisma.raw(`"${table}"`)} e WHERE e."deviceId" = ${to}::uuid AND ${Prisma.raw(same)})`
        );
    }
}

/** Point every document of one JSON column that names `from` at `to`. */
async function rewrite(
    tx: Tx,
    [table, column]: (typeof REFERENCES)[number],
    from: string,
    to: string
): Promise<void> {
    const found = await tx.$queryRaw<{ id: string; value: unknown }[]>(
        Prisma.sql`SELECT "id"::text AS "id", ${Prisma.raw(`"${column}"`)} AS "value" FROM ${Prisma.raw(`"${table}"`)} WHERE ${Prisma.raw(`"${column}"`)}::text LIKE ${`%${from}%`} LIMIT ${REWRITE_LIMIT}`
    );
    for (const { id, value } of found) {
        const swapped = swapId(value, from, to);
        if (!swapped.changed) continue;
        await tx.$executeRaw(
            Prisma.sql`UPDATE ${Prisma.raw(`"${table}"`)} SET ${Prisma.raw(`"${column}"`)} = ${JSON.stringify(swapped.value)}::jsonb WHERE "id" = ${id}::uuid`
        );
    }
}

/**
 * Make `newId` stand in for `oldId`, then remove the old one. Refuses, in a
 * sentence, when the two are not the same kind of thing, when the old one still
 * works, or when they are at different places.
 */
export async function replaceDevice(
    installedAppId: string,
    newId: string,
    oldId: string
): Promise<DeviceView> {
    const [next, old] = await Promise.all([
        prisma.placeDevice.findFirst({ where: { id: newId, installedAppId }, select: ROW }),
        prisma.placeDevice.findFirst({ where: { id: oldId, installedAppId }, select: ROW })
    ]);
    if (!next || !old) throw new HomeError("That device is not here");
    const issue = replaceIssue(
        { id: next.id, kind: next.kind, gone: next.goneAt ? "away" : null, placeId: next.placeId },
        {
            id: old.id,
            kind: old.kind,
            gone: old.goneAt ? "away" : null,
            online: old.online,
            placeId: old.placeId
        }
    );
    if (issue) throw new HomeError(issue);

    const placeId = old.placeId ?? next.placeId;
    const samePlace = placeId === old.placeId;
    await prisma.$transaction(async (tx) => {
        await tx.placeDevice.update({
            where: { id: next.id },
            data: {
                name: old.name,
                zone: old.zone ?? next.zone,
                placeId,
                roomId: samePlace ? (old.roomId ?? next.roomId) : next.roomId,
                controllable: old.controllable,
                batteryLowPercent: old.batteryLowPercent ?? next.batteryLowPercent,
                readingsOff: old.readingsOff
            }
        });
        // Labels are a place's: the old one's only come along when it is the
        // place the new device now is at.
        if (samePlace && old.labels.length > 0) {
            const wanted = mergedLabels(
                next.labels.map((label) => label.labelId),
                old.labels.map((label) => label.labelId)
            );
            await tx.placeDeviceLabel.createMany({
                data: wanted.map((labelId) => ({ deviceId: next.id, labelId })),
                skipDuplicates: true
            });
        }
        for (const reference of REFERENCES) await rewrite(tx, reference, old.id, next.id);
        await tx.accessGrant.updateMany({
            where: { subjectType: "place.device", subjectId: old.id },
            data: { subjectId: next.id }
        });
        await moveHistory(tx, old.id, next.id);
        // Whoever kept the old one at the front keeps the new one there; whoever
        // had both ends up with one.
        const [from, to] = [`device:${old.id}`, `device:${next.id}`];
        await tx.placeFavorite.updateMany({
            where: { target: from, user: { placeFavorites: { none: { target: to } } } },
            data: { target: to }
        });
        await tx.placeFavorite.deleteMany({ where: { target: from } });
        // And where each person had put it on their screen.
        const orders = await tx.placeDeviceOrder.findMany({ where: { targets: { has: from } } });
        for (const { userId, installedAppId, placeId, targets } of orders) {
            await tx.placeDeviceOrder.update({
                where: { userId_installedAppId_placeId: { userId, installedAppId, placeId } },
                data: {
                    targets: targets
                        .filter((key) => key !== to)
                        .map((key) => (key === from ? to : key))
                }
            });
        }
        await tx.placeDevice.delete({ where: { id: old.id } });
    });
    // Nothing is left pointing at the old one, but a grant made while this ran
    // would be: dropped rather than left to name a device that is gone.
    await dropGrantsFor("place.device", old.id);
    const view = await devices.getDevice(installedAppId, next.id);
    live.announceDevices(installedAppId, [view], [old.id]);
    return view;
}
