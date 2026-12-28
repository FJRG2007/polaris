/**
 * What the devices screen asks the database for, one page at a time: the tab,
 * the type filter, the search and the account, and where the last page ended.
 *
 * Pure, so the question is asserted in a test without a database. The order is
 * the screen's own: what the person arranged, in their order, then the headings
 * in their order, each by zone and name.
 */

import { z } from "zod";
import * as kinds from "./device-kinds";
import { FAVORITES_TAB, UNASSIGNED_TAB } from "./device-cards";

export const DEVICE_SCREEN_PAGE = 60;
/** The most a refresh reads again in one go. */
export const DEVICE_SCREEN_REFRESH_MAX = 300;

/** `a:<offset>` while in what was arranged, then `g:<heading>:<last id>`. */
const CURSOR = /^(a:\d{1,6}|g:\d{1,3}:([0-9a-f-]{36})?)$/;

export const devicePageSchema = z.object({
    /** A room, favorites, unassigned; null lets the server open one. Ignored
     *  while anything narrows the list. */
    tab: z.union([z.string().uuid(), z.enum([FAVORITES_TAB, UNASSIGNED_TAB])]).nullable(),
    kinds: z.array(z.enum(kinds.DEVICE_KINDS)).max(kinds.DEVICE_KINDS.length),
    /** A type filter is on. One naming only cameras, UPSes or NASes keeps no
     *  device. */
    typed: z.boolean(),
    query: z.string().trim().max(120).catch(""),
    accountId: z.string().uuid().nullable(),
    cursor: z.string().regex(CURSOR).nullable(),
    limit: z.number().int().min(1).max(DEVICE_SCREEN_REFRESH_MAX).optional(),
    /** Tabs the cameras, UPSes and NASes put something in, for which opens. */
    occupied: z.array(z.string().max(40)).max(600).optional()
});
export type DevicePageAsk = z.infer<typeof devicePageSchema>;

export type PageCursor =
    | { readonly arranged: number }
    | { readonly group: number; readonly after: string | null };

export function parseCursor(cursor: string | null): PageCursor {
    if (!cursor) return { arranged: 0 };
    const [mark, first, after] = cursor.split(":");
    return mark === "a"
        ? { arranged: Number(first) }
        : { group: Number(first), after: after || null };
}

export function writeCursor(cursor: PageCursor): string {
    return "arranged" in cursor
        ? `a:${cursor.arranged}`
        : `g:${cursor.group}:${cursor.after ?? ""}`;
}

/** Device kinds under the headings the screen lists, in their order. */
export function kindHeadings(heading: (kind: kinds.DeviceKind) => string): kinds.DeviceKind[][] {
    const found = new Map<string, kinds.DeviceKind[]>();
    for (const kind of kinds.DEVICE_KINDS) {
        const label = heading(kind);
        found.set(label, [...(found.get(label) ?? []), kind]);
    }
    return [...found.values()];
}

/** A stored kind nobody knows reads as a lock, so it goes wherever locks do. */
export function kindsWhere(wanted: readonly kinds.DeviceKind[]) {
    const named = { kind: { in: [...wanted] } };
    return wanted.includes("lock")
        ? { OR: [named, { kind: { notIn: [...kinds.DEVICE_KINDS] } }] }
        : named;
}

export const DEVICE_PAGE_ORDER = [
    { zone: { sort: "asc", nulls: "first" } },
    { name: "asc" },
    { id: "asc" }
] as const;

export interface PageScope {
    readonly placeId: string;
    readonly rooms: readonly { readonly id: string; readonly name: string }[];
    readonly favoriteIds: readonly string[];
    /** The devices this reader was lent; null for all of them. */
    readonly visibleIds: readonly string[] | null;
}

function folded(text: string): string {
    return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Every device of this place the reader may see, gone or not. */
export function scopeWhere(
    scope: Pick<PageScope, "placeId" | "visibleIds">
): Record<string, unknown>[] {
    return [
        { OR: [{ placeId: scope.placeId }, { placeId: null }] },
        ...(scope.visibleIds ? [{ id: { in: [...scope.visibleIds] } }] : [])
    ];
}

/** Whether anything narrows the list, which looks in every tab. */
export function isSearching(ask: Pick<DevicePageAsk, "query" | "typed" | "accountId">): boolean {
    return ask.query !== "" || ask.typed || ask.accountId !== null;
}

/** The conditions a page is read under, all of them holding. */
export function pageWhere(ask: DevicePageAsk, scope: PageScope): Record<string, unknown>[] {
    const and = [...scopeWhere(scope), { goneAt: null }] as Record<string, unknown>[];
    if (ask.typed) and.push(kindsWhere(ask.kinds));
    if (ask.accountId) and.push({ accountId: ask.accountId });
    for (const word of ask.query.split(/\s+/).filter(Boolean)) {
        const contains = { contains: word, mode: "insensitive" as const };
        const named = scope.rooms
            .filter((room) => folded(room.name).includes(folded(word)))
            .map((room) => room.id);
        and.push({
            OR: [
                { name: contains },
                { model: contains },
                { zone: contains },
                ...(named.length ? [{ roomId: { in: named } }] : [])
            ]
        });
    }
    if (!isSearching(ask) && ask.tab) {
        if (ask.tab === FAVORITES_TAB) and.push({ id: { in: [...scope.favoriteIds] } });
        else if (ask.tab === UNASSIGNED_TAB)
            and.push({
                OR: [{ roomId: null }, { roomId: { notIn: scope.rooms.map((room) => room.id) } }]
            });
        else and.push({ roomId: ask.tab });
    }
    return and;
}
