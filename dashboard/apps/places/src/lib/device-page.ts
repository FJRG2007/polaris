/**
 * The devices screen's reads: one page of cards, and the counts and short lists
 * the rest of the screen is drawn from, so no read grows with the house.
 *
 * Server-only.
 */

import * as rooms from "./rooms";
import * as kinds from "./device-kinds";
import * as page from "./device-page-query";
import { prisma, type Prisma } from "@polaris/db";
import { DEVICE_FIELDS, toView } from "./devices";
import { FAVORITES_TAB, UNASSIGNED_TAB } from "./device-cards";

/** Departed devices are listed this many at a time. */
export const GONE_PAGE = 50;

export interface DeviceSummary {
    /** Devices here now. */
    readonly total: number;
    readonly kinds: kinds.DeviceKind[];
    /** Whether some device here has not been put at a place. */
    readonly unplaced: boolean;
    /** The first of the departed, and how many there are in all. */
    readonly gone: kinds.DeviceView[];
    readonly goneTotal: number;
    /** By account: how many of its devices are here and how many answer. */
    readonly accounts: Record<string, { devices: number; online: number }>;
}

export interface DevicePage {
    readonly items: kinds.DeviceView[];
    readonly next: string | null;
    /** The tab the page is of. */
    readonly tab: string;
}

export interface Reader {
    readonly installedAppId: string;
    readonly placeId: string;
    /** The person's favorites and arrangement, as `<kind>:<id>` keys. */
    readonly favorites: readonly string[];
    readonly order: readonly string[];
    readonly visible: ReadonlyMap<string, string> | true;
    readonly headings: readonly (readonly kinds.DeviceKind[])[];
}

function idsOf(keys: readonly string[]): string[] {
    return keys.flatMap((key) => (key.startsWith("device:") ? [key.slice(7)] : []));
}

function visibleIds(reader: Reader): string[] | null {
    return reader.visible === true ? null : [...reader.visible.keys()];
}

function where(reader: Reader, and: unknown[]): Prisma.PlaceDeviceWhereInput {
    return {
        installedAppId: reader.installedAppId,
        AND: and as Prisma.PlaceDeviceWhereInput[]
    };
}

/** The first tab with something in it: favorites, then the rooms. */
async function openTab(
    reader: Reader,
    scope: page.PageScope,
    occupied: ReadonlySet<string>
): Promise<string> {
    const and = [...page.scopeWhere(scope), { goneAt: null }];
    if (occupied.has(FAVORITES_TAB)) return FAVORITES_TAB;
    if (scope.favoriteIds.length) {
        const found = await prisma.placeDevice.findFirst({
            where: where(reader, [...and, { id: { in: [...scope.favoriteIds] } }]),
            select: { id: true }
        });
        if (found) return FAVORITES_TAB;
    }
    const used = await prisma.placeDevice.groupBy({ by: ["roomId"], where: where(reader, and) });
    const filled = new Set([...used.map((row) => row.roomId), ...occupied]);
    return scope.rooms.find((room) => filled.has(room.id))?.id ?? UNASSIGNED_TAB;
}

/** One page, arranged devices first and then heading by heading. */
export async function readDevicePage(
    reader: Reader,
    ask: page.DevicePageAsk
): Promise<DevicePage> {
    const list = await rooms.listRooms(reader.installedAppId, reader.placeId);
    const scope: page.PageScope = {
        placeId: reader.placeId,
        rooms: list.map((room) => ({ id: room.id, name: room.name })),
        favoriteIds: idsOf(reader.favorites),
        visibleIds: visibleIds(reader)
    };
    const tab = ask.tab ?? (await openTab(reader, scope, new Set(ask.occupied ?? [])));
    const and = page.pageWhere({ ...ask, tab }, scope);
    const size = ask.limit ?? page.DEVICE_SCREEN_PAGE;
    const arranged = idsOf(reader.order);
    const items: kinds.DeviceView[] = [];
    const done = (next: page.PageCursor | null): DevicePage => ({
        items,
        next: next ? page.writeCursor(next) : null,
        tab
    });
    let cursor = page.parseCursor(ask.cursor);
    if ("arranged" in cursor) {
        const rank = new Map(arranged.map((id, index) => [id, index]));
        const found = arranged.length
            ? await prisma.placeDevice.findMany({
                  where: where(reader, [...and, { id: { in: arranged } }]),
                  select: { id: true }
              })
            : [];
        const ordered = found.map((row) => row.id).sort((a, b) => rank.get(a)! - rank.get(b)!);
        const ids = ordered.slice(cursor.arranged, cursor.arranged + size);
        if (ids.length) {
            const rows = await prisma.placeDevice.findMany({
                where: where(reader, [{ id: { in: ids } }]),
                select: DEVICE_FIELDS
            });
            rows.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
            items.push(...rows.map(toView));
        }
        if (cursor.arranged + size < ordered.length)
            return done({ arranged: cursor.arranged + size });
        cursor = { group: 0, after: null };
    }
    let after = cursor.after;
    for (let group = cursor.group; group < reader.headings.length; group += 1) {
        const need = size - items.length;
        if (need <= 0) return done({ group, after: null });
        const rows = await prisma.placeDevice.findMany({
            where: where(reader, [
                ...and,
                page.kindsWhere(reader.headings[group]!),
                ...(arranged.length ? [{ id: { notIn: arranged } }] : [])
            ]),
            orderBy: [...page.DEVICE_PAGE_ORDER],
            select: DEVICE_FIELDS,
            take: need + 1,
            ...(after ? { cursor: { id: after }, skip: 1 } : {})
        });
        items.push(...rows.slice(0, need).map(toView));
        if (rows.length > need) return done({ group, after: rows[need - 1]!.id });
        after = null;
    }
    return done(null);
}

function goneWhere(reader: Reader): Prisma.PlaceDeviceWhereInput {
    const all = page.scopeWhere({ placeId: reader.placeId, visibleIds: visibleIds(reader) });
    return where(reader, [...all, { goneAt: { not: null } }]);
}

/** One page of the departed, by name. */
export async function readGoneDevices(
    reader: Reader,
    after: string | null
): Promise<kinds.DeviceView[]> {
    const rows = await prisma.placeDevice.findMany({
        where: goneWhere(reader),
        orderBy: [{ name: "asc" }, { id: "asc" }],
        select: DEVICE_FIELDS,
        take: GONE_PAGE,
        ...(after ? { cursor: { id: after }, skip: 1 } : {})
    });
    return rows.map(toView);
}

export async function readDeviceSummary(reader: Reader): Promise<DeviceSummary> {
    const all = page.scopeWhere({ placeId: reader.placeId, visibleIds: visibleIds(reader) });
    const here = [...all, { goneAt: null }];
    const [grouped, unplaced, gone, goneTotal] = await Promise.all([
        prisma.placeDevice.groupBy({
            by: ["kind", "accountId", "online"],
            where: where(reader, here),
            _count: { _all: true }
        }),
        prisma.placeDevice.findFirst({
            where: where(reader, [...here, { placeId: null }]),
            select: { id: true }
        }),
        readGoneDevices(reader, null),
        prisma.placeDevice.count({ where: goneWhere(reader) })
    ]);
    const accounts: DeviceSummary["accounts"] = {};
    let total = 0;
    for (const row of grouped) {
        const count = row._count._all;
        total += count;
        if (!row.accountId) continue;
        const account = (accounts[row.accountId] ??= { devices: 0, online: 0 });
        account.devices += count;
        if (row.online) account.online += count;
    }
    return {
        total,
        kinds: [...new Set(grouped.map((row) => kinds.deviceKind(row.kind)))],
        unplaced: unplaced !== null,
        gone,
        goneTotal,
        accounts
    };
}
