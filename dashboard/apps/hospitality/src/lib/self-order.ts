/**
 * Self-order: guests order from their table's QR (`/hospitality-link/t/<token>`)
 * or from the counter's kiosk, and pay at the till. No online payment.
 *
 * - Each table has its own random token, made the first time a manager prints
 *   the room's codes and replaced when they change it. The token is the only
 *   key: it opens that table's ordering page while its venue has the digital
 *   menu and "Guests can order from the table" on, and nothing else.
 * - A round is checked and priced here from the menu as that table's area
 *   sells it now (dine-in, its hours, sold out); what cannot be taken is named
 *   and the rest of the basket stays on the phone. Its id is the phone's, so a
 *   resend stores it once. A table holds a few rounds waiting at most.
 * - The table's check is opened when the first round arrives, so the floor
 *   shows the table as taken. With "need a waiter's OK" (the default) the
 *   round waits on the service screen; accepting it adds exactly its lines and
 *   fires them through the same path as a waiter's Send (`addLines`,
 *   `fireLines`, the station printers, stock, the kitchen's live signal).
 *   Without it, the round does that at once.
 * - A guest only ever reads the rounds their own phone sent.
 *
 * Server-only.
 */

import { hospitalityT } from "./i18n";
import { MESSAGE_MAX } from "../model/kitchen-schemas";
import { readBuffet, tierGroup } from "../model/buffet";
import { sharedGroups } from "./modifier-sets";
import {
    guestGroups,
    setRefsOf,
    withShared,
    type ChoiceContext,
    type ModifierChoiceGroup
} from "../model/modifiers";
import { priceAt, readDayPrices } from "../model/menu-days";
import { businessMonthDay, roomOpen } from "../model/venue-scenarios";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma, inVenueCatalog } from "./catalog-owner";
import { host } from "@polaris/app-host";
import { audit, LIVE, ownVenue, touchOrder, type Actor } from "./audit";
import { HospitalityRefusal } from "./outcome";
import { publishHospitalityChange } from "./live";
import { addLines, fireLines, openOrder } from "./orders";
import { childId } from "./child-id";
import { areaOfTable, itemsInArea, repriceOrder, type AreaPricing } from "./pricing";
import * as printing from "./printing";
import { printNow } from "./print-outbox";
import { guestPicture } from "./public-menu";
import { projectMenu, type PublicMenu } from "../model/public-menu";
import { clockAt, onSaleNow, readSchedule, venueZone, type Channel } from "../model/availability";
import { modifierGroupSchema } from "../model/schemas";
import {
    checkRound,
    guestRoundState,
    MAX_PENDING_ROUNDS,
    PHONE_ID,
    selfOrderable,
    storedLinesSchema,
    TABLE_TOKEN,
    type CatalogItem,
    type GuestCallKind,
    type GuestRoundInput,
    type GuestRoundState
} from "../model/self-order";

function newToken(): string {
    return randomBytes(18).toString("base64url");
}

/** Rounds and calls older than this are a past service: not shown to anybody. */
const RECENT_MS = 12 * 3_600_000;

// ---------------------------------------------------------------------------
// The venue's switches and the tables' links (a manager's).

export interface SelfOrderSettings {
    readonly enabled: boolean;
    readonly approval: boolean;
    /** The digital menu: self-order needs it on. */
    readonly menuEnabled: boolean;
    readonly rooms: Array<{
        id: string;
        name: string;
        tables: Array<{ id: string; name: string; link: string }>;
    }>;
}

async function tableLink(token: string): Promise<string> {
    const base = await host.domainService.appBaseUrl();
    return `${base.replace(/\/+$/, "")}/hospitality-link/t/${token}`;
}

/** The venue's switches and every table's ordering link; a table without one gets it now. */
export async function readSelfOrder(venueId: string): Promise<SelfOrderSettings> {
    const venue = await prisma.hospitalityVenue.findUnique({
        where: { id: venueId },
        select: { selfOrderEnabled: true, selfOrderApproval: true, menuEnabled: true }
    });
    if (!venue) throw new HospitalityRefusal("orders.gone");
    const read = () =>
        prisma.hospitalityRoom.findMany({
            where: { venueId },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            select: {
                id: true,
                name: true,
                tables: {
                    orderBy: { createdAt: "asc" },
                    select: { id: true, name: true, orderToken: true }
                }
            },
            take: 50
        });
    let rooms = await read();
    const missing = rooms.flatMap((r) => r.tables.filter((x) => !x.orderToken).map((x) => x.id));
    if (missing.length > 0) {
        // One each; two managers at once keep whichever landed first.
        for (const id of missing)
            await prisma.hospitalityTable.updateMany({
                where: { id, orderToken: null },
                data: { orderToken: newToken() }
            });
        rooms = await read();
    }
    const base = (await host.domainService.appBaseUrl()).replace(/\/+$/, "");
    return {
        enabled: venue.selfOrderEnabled,
        approval: venue.selfOrderApproval,
        menuEnabled: venue.menuEnabled,
        rooms: rooms.map((r) => ({
            id: r.id,
            name: r.name,
            tables: r.tables.flatMap((x) =>
                x.orderToken
                    ? [
                          {
                              id: x.id,
                              name: x.name,
                              link: `${base}/hospitality-link/t/${x.orderToken}`
                          }
                      ]
                    : []
            )
        }))
    };
}

/** Turns ordering from the table on or off, or the waiter's OK. On needs the digital menu on. */
export async function setSelfOrder(
    venueId: string,
    change: { enabled?: boolean; approval?: boolean },
    actor: Actor
): Promise<SelfOrderSettings> {
    const venue = await prisma.hospitalityVenue.findUnique({
        where: { id: venueId },
        select: { menuEnabled: true }
    });
    if (!venue) throw new HospitalityRefusal("orders.gone");
    if (change.enabled && !venue.menuEnabled) throw new HospitalityRefusal("selfOrder.needsMenu");
    const data = {
        ...(change.enabled === undefined ? {} : { selfOrderEnabled: change.enabled }),
        ...(change.approval === undefined ? {} : { selfOrderApproval: change.approval })
    };
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityVenue.updateMany({ where: { id: venueId }, data });
        await audit(tx, actor, { venueId, kind: "selfOrder.settings", payload: data });
    });
    forgetOrderMenus();
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "menu" });
    return readSelfOrder(venueId);
}

/** A new link for one table: the QR printed for it stops working. */
export async function changeTableLink(
    venueId: string,
    tableId: string,
    actor: Actor
): Promise<string> {
    const token = newToken();
    await prisma.$transaction(async (tx) => {
        const done = await tx.hospitalityTable.updateMany({
            where: { id: tableId, room: { venueId } },
            data: { orderToken: token }
        });
        if (done.count === 0) throw new HospitalityRefusal("orders.tableGone");
        await audit(tx, actor, { venueId, subjectId: tableId, kind: "selfOrder.link" });
    });
    return tableLink(token);
}

// ---------------------------------------------------------------------------
// The table behind a link, and the menu it orders from.

interface Place {
    readonly venue: {
        id: string;
        name: string;
        currency: string;
        country: string;
        timeZone: string;
        menuSlug: string | null;
        menuEnabled: boolean;
        selfOrderEnabled: boolean;
        selfOrderApproval: boolean;
    };
    readonly table: { id: string; name: string } | null;
    readonly area: AreaPricing | null;
    readonly channel: Channel;
    /** The table's room is closed or out of season now: its menu opens, ordering from it does not. */
    readonly roomClosed?: boolean;
}

const VENUE_SELECT = {
    id: true,
    name: true,
    currency: true,
    country: true,
    timeZone: true,
    menuSlug: true,
    menuEnabled: true,
    selfOrderEnabled: true,
    selfOrderApproval: true,
    dayEndsAt: true
} as const;

/** The table and venue of a token, or null for a link that opens nothing (unknown, changed, or the menu off). */
async function placeOf(token: string): Promise<Place | null> {
    if (!TABLE_TOKEN.test(token)) return null;
    const table = await prisma.hospitalityTable.findUnique({
        where: { orderToken: token },
        select: {
            id: true,
            name: true,
            room: { select: { venueId: true, closed: true, seasonFrom: true, seasonTo: true } }
        }
    });
    if (!table) return null;
    const venue = await prisma.hospitalityVenue.findUnique({
        where: { id: table.room.venueId },
        select: VENUE_SELECT
    });
    if (!venue?.menuEnabled || !venue.menuSlug) return null;
    const day = businessMonthDay(Date.now(), venueZone(venue), venue.dayEndsAt);
    return {
        venue,
        table: { id: table.id, name: table.name },
        area: await areaOfTable(prisma, table.id),
        channel: "dineIn",
        roomClosed: !roomOpen(table.room, day)
    };
}

/** A place that takes orders now: its link opens, and the venue has ordering from the table on. */
async function orderingPlace(token: string): Promise<Place | null> {
    const place = await placeOf(token);
    return place?.venue.selfOrderEnabled && !place.roomClosed ? place : null;
}

const FRESH_MS = 5_000;
const KEPT = 200;
const recentMenus = new Map<string, { at: number; menu: PublicMenu }>();

/** Drops every remembered ordering menu: after a switch, and between tests. */
export function forgetOrderMenus(): void {
    recentMenus.clear();
}

/** The menu a place orders from, as its area sells it on its channel now, with each dish's choices. */
async function orderMenu(place: Place, now: number): Promise<PublicMenu> {
    const key = `${place.venue.id}:${place.area?.id ?? ""}:${place.channel}`;
    const kept = recentMenus.get(key);
    if (kept && now - kept.at < FRESH_MS) return kept.menu;
    const [categories, products] = await Promise.all([
        inVenueCatalog(place.venue.id, () => prisma.hospitalityCategory.findMany({
            select: { id: true, name: true, color: true, imageUrl: true, translations: true, schedule: true },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            take: 500
        })),
        inVenueCatalog(place.venue.id, () => prisma.hospitalityProduct.findMany({
            // The shared menu, and the table's own area's dishes.
            // A product priced at sale ("Varios") is typed at the till, never ordered by a guest.
            where: {
                openPrice: false,
                OR: [{ areaId: null }, ...(place.area ? [{ areaId: place.area.id }] : [])]
            },
            select: {
                id: true,
                categoryId: true,
                areaId: true,
                name: true,
                description: true,
                price: true,
                imageUrl: true,
                allergens: true,
                available: true,
                schedule: true,
                translations: true,
                modifiers: true,
                setMenu: true,
                dayPrices: true,
                buffet: true,
                modifierSets: true,
                category: { select: { modifierSets: true } }
            },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            take: 5000
        }))
    ]);
    // Today's price where a product has prices by day, as the till charges it (model/menu-days).
    const clock = clockAt(now, venueZone(place.venue));
    const items = await itemsInArea(
        prisma,
        place.venue.id,
        place.area,
        products.map((p) => ({ ...p, price: priceAt(p.price, readDayPrices(p.dayPrices), clock) }))
    );
    const guest = await guestChoices(place, products);
    const slug = place.venue.menuEnabled ? place.venue.menuSlug : null;
    const menu = projectMenu(
        {
            venue: place.venue,
            categories,
            products,
            overrides: [],
            picture: (url) => (slug ? guestPicture(slug, url) : null),
            item: (p) => items.get(p.id),
            channel: place.channel,
            orderable: true,
            groupsOf: (p, price) => guestGroups(guest.groupsOf(p.id, price), guest.context)
        },
        now
    );
    if (recentMenus.size >= KEPT) recentMenus.delete(recentMenus.keys().next().value as string);
    recentMenus.set(key, { at: now, menu });
    return menu;
}

export interface TablePage {
    readonly venueName: string;
    readonly tableName: string;
    /** Off: the link shows the menu to read, with no ordering. */
    readonly ordering: boolean;
    readonly approval: boolean;
    /** The venue's menu link, for the read-only menu. */
    readonly slug: string;
    readonly menu: PublicMenu;
}

/** What a table's QR opens, or null for a link that opens nothing. */
export async function readTablePage(
    token: string,
    now: number = Date.now()
): Promise<TablePage | null> {
    const place = await placeOf(token);
    if (!place?.venue.menuSlug) return null;
    return {
        venueName: place.venue.name,
        tableName: place.table?.name ?? "",
        ordering: place.venue.selfOrderEnabled,
        approval: place.venue.selfOrderApproval,
        slug: place.venue.menuSlug,
        menu: await orderMenu(place, now)
    };
}

/** The ordering menu behind a table's link, asked again while the page is open; null once it stops taking orders. */
export async function readTableMenu(
    token: string,
    now: number = Date.now()
): Promise<PublicMenu | null> {
    const place = await orderingPlace(token);
    return place ? orderMenu(place, now) : null;
}

const groupsSchema = z.array(modifierGroupSchema).catch([]);

/**
 * A place's option groups the way the till has them (lib/orders `addLines`): a
 * buffet's price per person, the product's own groups and the shared ones it
 * uses, with the venue's sold-out options and the area's, then the venue's,
 * option prices.
 */
async function guestChoices(
    place: Place,
    products: ReadonlyArray<{
        id: string;
        modifiers: unknown;
        modifierSets?: string[] | null;
        category?: { modifierSets?: string[] | null } | null;
        buffet?: unknown;
    }>
) {
    const [library, venue] = await Promise.all([
        inVenueCatalog(place.venue.id, () => sharedGroups(products.flatMap(setRefsOf))),
        prisma.hospitalityVenue.findUnique({
            where: { id: place.venue.id },
            select: { soldOutOptions: true }
        })
    ]);
    const byId = new Map(products.map((p) => [p.id, p]));
    const context: ChoiceContext = {
        soldOut: new Set(venue?.soldOutOptions ?? []),
        priceKeys: [...(place.area ? [place.area.id] : []), place.venue.id]
    };
    const groupsOf = (id: string, price: number): ModifierChoiceGroup[] => {
        const p = byId.get(id);
        if (!p) return [];
        const buffet = readBuffet(p.buffet);
        const tiers = buffet ? tierGroup(buffet, price) : null;
        return [
            ...(tiers ? [tiers] : []),
            ...withShared(groupsSchema.parse(p.modifiers ?? []), setRefsOf(p), library)
        ];
    };
    return { context, groupsOf };
}

/** The products of a round as the place sells them now: one query per layer. */
async function catalogFor(
    place: Place,
    productIds: readonly string[],
    now: number
): Promise<Map<string, CatalogItem>> {
    const products = await inVenueCatalog(place.venue.id, () => prisma.hospitalityProduct.findMany({
        where: { id: { in: [...new Set(productIds)] } },
        select: {
            id: true,
            name: true,
            price: true,
            available: true,
            areaId: true,
            schedule: true,
            category: { select: { schedule: true, modifierSets: true } },
            modifiers: true,
            setMenu: true,
            openPrice: true,
            buffet: true,
            dayPrices: true,
            modifierSets: true
        }
    }));
    const guest = await guestChoices(place, products);
    const clock = clockAt(now, venueZone(place.venue));
    // Today's price where it has prices by day, as the till charges it (model/menu-days).
    const items = await itemsInArea(
        prisma,
        place.venue.id,
        place.area,
        products.map((p) => ({ ...p, price: priceAt(p.price, readDayPrices(p.dayPrices), clock) }))
    );
    return new Map(
        products.map((p) => {
            const item = items.get(p.id);
            const onSale =
                Boolean(item?.listed) &&
                onSaleNow(readSchedule(p.schedule), readSchedule(p.category.schedule), clock, place.channel, item?.hours) &&
                selfOrderable(p);
            const price = item?.price ?? p.price;
            return [
                p.id,
                {
                    id: p.id,
                    name: p.name,
                    price,
                    available: item?.available ?? false,
                    onSale,
                    groups: guest.groupsOf(p.id, price),
                    context: guest.context
                }
            ];
        })
    );
}

// ---------------------------------------------------------------------------
// A round arriving, accepted or rejected.

export interface GuestRoundView {
    readonly id: string;
    readonly state: GuestRoundState;
    readonly reason: string;
    readonly total: number;
    readonly createdAt: string;
    /** A kiosk round's number, called when it is ready; null at a table. */
    readonly pickupNo: number | null;
    /** The ids say which of the phone's basket this is. */
    readonly lines: Array<{ productId: string; modifierIds: string[]; name: string; quantity: number; modifiers: string[]; note: string }>;
}

export type SubmitAnswer =
    | { readonly ok: true; readonly round: GuestRoundView }
    | { readonly ok: false; readonly error: "gone" | "busy" }
    | {
          readonly ok: false;
          readonly error: "soldOut";
          readonly soldOut: string[];
          readonly unavailable: string[];
          readonly invalid: string[];
      };

type RoundRow = {
    id: string;
    status: string;
    reason: string;
    total: number;
    createdAt: Date;
    lines: unknown;
    orderId: string | null;
};

async function roundViews(rows: readonly RoundRow[]): Promise<GuestRoundView[]> {
    const parsed = rows.map((r) => ({ row: r, lines: storedLinesSchema.parse(r.lines) }));
    const ids = parsed.flatMap((p) => p.lines.map((l) => l.id));
    const orderIds = [...new Set(rows.flatMap((r) => (r.orderId ? [r.orderId] : [])))];
    const [stored, orders] = await Promise.all([
        ids.length
            ? prisma.hospitalityOrderLine.findMany({
                  where: { id: { in: ids } },
                  select: { id: true, status: true }
              })
            : Promise.resolve([]),
        orderIds.length
            ? prisma.hospitalityOrder.findMany({
                  where: { id: { in: orderIds } },
                  select: { id: true, pickupNo: true }
              })
            : Promise.resolve([])
    ]);
    const status = new Map(stored.map((l) => [l.id, l.status]));
    const pickup = new Map(orders.map((o) => [o.id, o.pickupNo]));
    return parsed.map(({ row, lines }) => ({
        id: row.id,
        state: guestRoundState(
            row.status,
            lines.flatMap((l) => (status.has(l.id) ? [status.get(l.id) as string] : []))
        ),
        reason: row.reason,
        total: row.total,
        createdAt: row.createdAt.toISOString(),
        pickupNo: row.orderId ? (pickup.get(row.orderId) ?? null) : null,
        lines: lines.map((l) => ({
            productId: l.productId,
            modifierIds: l.modifierIds,
            name: l.name,
            quantity: l.quantity,
            modifiers: l.modifiers.map((m) => m.name),
            note: l.note
        }))
    }));
}

const ROUND_SELECT = {
    id: true,
    status: true,
    reason: true,
    total: true,
    createdAt: true,
    lines: true,
    orderId: true
} as const;

/** Who acts for a guest's phone: no account, its venue only, named by the guest or the QR. */
function guestActor(roundId: string, venueId: string, name: string): Actor {
    return { id: roundId, name: name ? `${name} (QR)` : "QR", device: true, venueId };
}

/**
 * A round from a table's phone or the kiosk: checked, priced, stored once,
 * and sent to the kitchen at once when the venue does not ask for a waiter's OK.
 */
async function submitAt(
    place: Place,
    phoneId: string,
    round: GuestRoundInput,
    opener: Actor,
    now: number
): Promise<SubmitAnswer> {
    const existing = await prisma.hospitalityGuestRound.findUnique({
        where: { id: round.id },
        select: { ...ROUND_SELECT, venueId: true, tableId: true, phoneId: true }
    });
    if (existing) {
        // The same round sent again: the answer it had. Another phone's id answers nothing.
        if (
            existing.venueId !== place.venue.id ||
            existing.tableId !== (place.table?.id ?? null) ||
            existing.phoneId !== phoneId
        )
            return { ok: false, error: "gone" };
        // Accepted with nothing on the check (cut off half way): the guest asking again finishes it.
        if (existing.status === "accepted") await acceptGuestRound(round.id, opener);
        return { ok: true, round: (await roundViews([existing]))[0]! };
    }
    // The cap holds back a table's phones; the kiosk is the venue's own screen, one guest after another.
    const waiting = place.table ? await prisma.hospitalityGuestRound.count({ where: { tableId: place.table.id, status: "pending" } }) : 0;
    if (waiting >= MAX_PENDING_ROUNDS) return { ok: false, error: "busy" };
    const check = checkRound(
        round.lines,
        await catalogFor(
            place,
            round.lines.map((l) => l.productId),
            now
        )
    );
    if (!check.ok)
        return {
            ok: false,
            error: "soldOut", // i18n-ignore: a code the phone reads, not copy
            soldOut: check.soldOut,
            unavailable: check.unavailable,
            invalid: check.invalid
        };

    // The check opens now, so the floor shows the table as taken (a kiosk's gets its pickup number).
    // Made from the round's id, so the same round sent twice at once opens one check.
    const fresh = childId(round.id, "check");
    const orderId = await openOrder(
        {
            id: fresh,
            venueId: place.venue.id,
            tableId: place.table?.id ?? null,
            label: place.table ? "" : round.name,
            covers: 0,
            takeaway: !place.table
        },
        opener
    );
    const lines = check.lines.map((l) => ({ id: randomUUID(), ...l }));
    const made = await prisma.$transaction(async (tx) => {
        const created = await tx.hospitalityGuestRound.createMany({
            data: [
                {
                    id: round.id,
                    venueId: place.venue.id,
                    tableId: place.table?.id ?? null,
                    orderId,
                    openedOrder: orderId === fresh,
                    phoneId,
                    name: round.name,
                    lines,
                    total: check.total
                }
            ],
            skipDuplicates: true
        });
        if (created.count > 0) {
            await audit(tx, opener, {
                venueId: place.venue.id,
                orderId,
                subjectId: round.id,
                kind: "guest.round",
                payload: {
                    tableId: place.table?.id ?? null,
                    lines: lines.length,
                    total: check.total
                }
            });
        }
        return created.count > 0;
    });
    if (made && !place.venue.selfOrderApproval) {
        const accepted = await acceptGuestRound(round.id, opener);
        // Nobody stands at the till for this one: the floor is told when its paper did not come out.
        if (accepted.fired.length > 0 && (!accepted.printed || Object.values(accepted.printed).some((o) => o !== "printed" && o !== "backup")))
            await tellNotPrinted(place, round, accepted.orderId);
    }
    publishHospitalityChange({ venueId: place.venue.id, actorId: opener.id, topic: "orders" });
    const stored = await prisma.hospitalityGuestRound.findUnique({
        where: { id: round.id },
        select: ROUND_SELECT
    });
    return stored
        ? { ok: true, round: (await roundViews([stored]))[0]! }
        : { ok: false, error: "gone" };
}

/** A message on the floor's screens: an order sent with no waiter has no paper. */
async function tellNotPrinted(place: Place, round: GuestRoundInput, orderId: string): Promise<void> {
    const t = await hospitalityT();
    const order = place.table ? null : await prisma.hospitalityOrder.findUnique({ where: { id: orderId }, select: { pickupNo: true } });
    const where = place.table?.name ?? `#${order?.pickupNo ?? ""} ${round.name}`.trim();
    await prisma.hospitalityStationMessage.createMany({
        data: [{ id: childId(round.id, "unprinted"), venueId: place.venue.id, toStation: "floor", fromStation: "kitchen", body: t("selfOrder.notPrinted", { place: where }).slice(0, MESSAGE_MAX), fromName: "QR" }],
        skipDuplicates: true
    });
    publishHospitalityChange({ venueId: place.venue.id, actorId: round.id, topic: "kitchen" });
}

/** A round from a table's QR; `gone` for a link that takes no orders. */
export async function submitTableRound(
    token: string,
    phoneId: string,
    round: GuestRoundInput,
    now: number = Date.now()
): Promise<SubmitAnswer> {
    const place = await orderingPlace(token);
    if (!place || !PHONE_ID.test(phoneId)) return { ok: false, error: "gone" };
    return submitAt(place, phoneId, round, guestActor(round.id, place.venue.id, round.name), now);
}

/**
 * A waiter's OK on a guest's round: its lines go on the check and to the
 * kitchen exactly as a waiter's Send. Two waiters accepting at once fire it
 * once; a dish sold out since is named, and the round waits again.
 */
export async function acceptGuestRound(
    roundId: string,
    actor: Actor
): Promise<{ orderId: string; fired: string[]; printed?: printing.KitchenPrint | null }> {
    const round = await prisma.hospitalityGuestRound.findUnique({ where: { id: roundId } });
    if (!round) throw new HospitalityRefusal("selfOrder.gone");
    ownVenue(actor, round.venueId);
    // Accepted with none of its lines on any check: an accept cut off half way, finished now.
    const unfinished =
        round.status === "accepted" &&
        (await prisma.hospitalityOrderLine.count({
            where: { id: { in: storedLinesSchema.parse(round.lines).map((l) => l.id) } }
        })) === 0;
    if (round.status === "accepted" && !unfinished)
        return { orderId: round.orderId ?? "", fired: [] };
    if (round.status !== "pending" && !unfinished)
        throw new HospitalityRefusal("selfOrder.decided");
    const claim = await prisma.hospitalityGuestRound.updateMany({
        where: { id: roundId, status: round.status },
        data: { status: "accepted", decidedAt: new Date(), decidedByName: actor.name }
    });
    if (claim.count === 0) {
        const now = await prisma.hospitalityGuestRound.findUnique({
            where: { id: roundId },
            select: { status: true, orderId: true }
        });
        if (now?.status === "accepted") return { orderId: now.orderId ?? "", fired: [] };
        throw new HospitalityRefusal("selfOrder.decided");
    }
    const lines = storedLinesSchema.parse(round.lines);
    let orderId: string;
    let fired: string[];
    try {
        orderId = await checkFor(round, actor);
        await addLines(
            {
                orderId,
                lines: lines.map((l) => ({
                    id: l.id,
                    productId: l.productId,
                    quantity: l.quantity,
                    modifierIds: l.modifierIds,
                    note: l.note,
                    course: 0,
                    seat: 0
                }))
            },
            actor
        );
        fired = await fireLines(
            orderId,
            null,
            actor,
            false,
            lines.map((l) => l.id)
        );
    } catch (caught) {
        // Back to waiting, so it can be accepted once the dish is back or rejected with a reason.
        await prisma.hospitalityGuestRound.updateMany({
            where: { id: roundId, status: "accepted" },
            data: { status: "pending", decidedAt: null, decidedByName: "" }
        });
        throw caught;
    }
    await prisma.$transaction(async (tx) => {
        await audit(tx, actor, {
            venueId: round.venueId,
            orderId,
            subjectId: roundId,
            kind: "guest.round.accept",
            payload: { fired: fired.length }
        });
    });
    // The station orders print after the lines are sent; a printer problem never unsends them.
    const printed =
        fired.length > 0
            ? await printing.quietly("guest round", () =>
                  printNow(orderId)
              )
            : {};
    publishHospitalityChange({ venueId: round.venueId, actorId: actor.id, topic: "orders" });
    // What printed goes back to the waiter who accepted it, so a paper that never came out is said.
    return { orderId, fired, printed };
}

/** The live check a round goes on: the one it opened, or the table's current one (opened again if it was closed meanwhile). */
async function checkFor(
    round: { id: string; venueId: string; tableId: string | null; orderId: string | null },
    actor: Actor
): Promise<string> {
    const order = round.orderId
        ? await prisma.hospitalityOrder.findUnique({
              where: { id: round.orderId },
              select: { status: true }
          })
        : null;
    if (round.orderId && order && LIVE.includes(order.status)) return round.orderId;
    // A kiosk's takeaway closed meanwhile: its number is gone, and so is the round.
    if (!round.tableId) throw new HospitalityRefusal("selfOrder.gone");
    const id = await openOrder(
        {
            id: randomUUID(),
            venueId: round.venueId,
            tableId: round.tableId,
            label: "",
            covers: 0,
            takeaway: false
        },
        actor
    );
    await prisma.hospitalityGuestRound.update({ where: { id: round.id }, data: { orderId: id } });
    return id;
}

/**
 * A guest's round turned down, with the reason the guest reads. A check the
 * round opened and nothing else has used yet closes with it, so the table is
 * free again.
 */
export async function rejectGuestRound(
    roundId: string,
    reason: string,
    actor: Actor
): Promise<void> {
    const round = await prisma.hospitalityGuestRound.findUnique({ where: { id: roundId } });
    if (!round) throw new HospitalityRefusal("selfOrder.gone");
    ownVenue(actor, round.venueId);
    if (round.status === "rejected") return;
    if (round.status !== "pending") throw new HospitalityRefusal("selfOrder.decided");
    const done = await prisma.$transaction(async (tx) => {
        const claim = await tx.hospitalityGuestRound.updateMany({
            where: { id: roundId, status: "pending" },
            data: {
                status: "rejected",
                reason: reason.trim(),
                decidedAt: new Date(),
                decidedByName: actor.name
            }
        });
        if (claim.count === 0) return false;
        // Lines an accept cut off half way left unsent go with the rejection, never onto the bill.
        const dropped = await tx.hospitalityOrderLine.deleteMany({
            where: { id: { in: storedLinesSchema.parse(round.lines).map((l) => l.id) }, status: "pending" }
        });
        if (dropped.count > 0 && round.orderId) await repriceOrder(tx, round.orderId);
        await audit(tx, actor, {
            venueId: round.venueId,
            orderId: round.orderId,
            subjectId: roundId,
            kind: "guest.round.reject",
            payload: { reason: reason.trim() }
        });
        if (round.openedOrder && round.orderId)
            await closeIfUnused(tx, round.orderId, round.venueId, actor);
        return true;
    });
    if (!done) {
        const now = await prisma.hospitalityGuestRound.findUnique({
            where: { id: roundId },
            select: { status: true }
        });
        if (now?.status !== "rejected") throw new HospitalityRefusal("selfOrder.decided");
        return;
    }
    publishHospitalityChange({ venueId: round.venueId, actorId: actor.id, topic: "orders" });
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

async function closeIfUnused(
    tx: Tx,
    orderId: string,
    venueId: string,
    actor: Actor
): Promise<void> {
    const [lines, payments, waiting, order] = await Promise.all([
        tx.hospitalityOrderLine.count({ where: { orderId, status: { not: "void" } } }),
        tx.hospitalityPayment.count({ where: { orderId } }),
        tx.hospitalityGuestRound.count({ where: { orderId, status: "pending" } }),
        tx.hospitalityOrder.findUnique({ where: { id: orderId }, select: { status: true } })
    ]);
    if (lines > 0 || payments > 0 || waiting > 0 || !order || !LIVE.includes(order.status)) return;
    await touchOrder(tx, orderId, actor);
    await tx.hospitalityOrder.update({
        where: { id: orderId },
        data: { status: "void", closedAt: new Date() }
    });
    await audit(tx, actor, {
        venueId,
        orderId,
        kind: "order.void",
        payload: { reason: "guest round rejected", lines: 0, fired: 0, approvedBy: null }
    });
}

// ---------------------------------------------------------------------------
// What the guest's phone reads, and their calls.

export interface TableStatus {
    readonly ordering: boolean;
    readonly rounds: GuestRoundView[];
    /** The calls this table has open (anyone's): the buttons say they were heard. */
    readonly calls: { readonly waiter: boolean; readonly bill: boolean };
}

/** This phone's rounds at this table (the last service only), never anybody else's; null for a link that opens nothing. */
export async function readTableStatus(
    token: string,
    phoneId: string,
    now: number = Date.now()
): Promise<TableStatus | null> {
    const place = await placeOf(token);
    if (!place?.table || !PHONE_ID.test(phoneId)) return null;
    const since = new Date(now - RECENT_MS);
    const [rows, calls] = await Promise.all([
        prisma.hospitalityGuestRound.findMany({
            where: { tableId: place.table.id, phoneId, createdAt: { gte: since } },
            orderBy: { createdAt: "desc" },
            select: ROUND_SELECT,
            take: 20
        }),
        prisma.hospitalityGuestCall.findMany({
            where: { tableId: place.table.id, doneAt: null, createdAt: { gte: since } },
            select: { kind: true },
            take: 10
        })
    ]);
    return {
        ordering: place.venue.selfOrderEnabled,
        rounds: await roundViews(rows),
        calls: {
            waiter: calls.some((c) => c.kind === "waiter"),
            bill: calls.some((c) => c.kind === "bill")
        }
    };
}

/**
 * A guest asking for a waiter or the bill from the table. One open call of a
 * kind per table: asking again changes nothing. The bill marks the table's
 * check as asked for, as a waiter's Bill does.
 */
export async function callFromTable(
    token: string,
    phoneId: string,
    kind: GuestCallKind
): Promise<boolean> {
    const place = await orderingPlace(token);
    if (!place?.table || !PHONE_ID.test(phoneId)) return false;
    const table = place.table;
    const venueId = place.venue.id;
    const actor = guestActor(randomUUID(), venueId, "");
    const since = new Date(Date.now() - RECENT_MS);
    const open = await prisma.hospitalityGuestCall.findFirst({
        where: { tableId: table.id, kind, doneAt: null, createdAt: { gte: since } },
        select: { id: true }
    });
    const order =
        kind === "bill"
            ? await prisma.hospitalityOrder.findFirst({
                  where: { tableId: table.id, status: "open" },
                  select: { id: true }
              })
            : null;
    if (!open || order) {
        await prisma.$transaction(async (tx) => {
            if (!open) {
                await tx.hospitalityGuestCall.create({
                    data: { venueId, tableId: table.id, kind }
                });
                await audit(tx, actor, {
                    venueId,
                    subjectId: table.id,
                    kind: `guest.call.${kind}`
                });
            }
            if (order) {
                await touchOrder(tx, order.id, actor);
                await tx.hospitalityOrder.update({
                    where: { id: order.id },
                    data: { status: "billed" }
                });
                await audit(tx, actor, { venueId, orderId: order.id, kind: "order.billed" });
            }
        });
        publishHospitalityChange({ venueId, actorId: actor.id, topic: "orders" });
    }
    return true;
}

/** A waiter saw to a guest's call. Done twice changes nothing. */
export async function closeGuestCall(callId: string, actor: Actor): Promise<void> {
    const call = await prisma.hospitalityGuestCall.findUnique({
        where: { id: callId },
        select: { venueId: true, doneAt: true }
    });
    if (!call) throw new HospitalityRefusal("selfOrder.gone");
    ownVenue(actor, call.venueId);
    if (call.doneAt) return;
    await prisma.hospitalityGuestCall.updateMany({
        where: { id: callId, doneAt: null },
        data: { doneAt: new Date(), doneByName: actor.name }
    });
    publishHospitalityChange({ venueId: call.venueId, actorId: actor.id, topic: "orders" });
}

// ---------------------------------------------------------------------------
// The waiters' side: what guests are waiting for.

export interface GuestQueue {
    readonly rounds: Array<{
        id: string;
        tableId: string | null;
        tableName: string;
        pickupNo: number | null;
        name: string;
        total: number;
        createdAt: string;
        lines: Array<{ name: string; quantity: number; modifiers: string[]; note: string }>;
    }>;
    readonly calls: Array<{
        id: string;
        tableId: string;
        tableName: string;
        kind: GuestCallKind;
        createdAt: string;
    }>;
}

/** The venue's guest rounds waiting for a waiter and the calls nobody saw to yet (this service only). */
export async function readGuestQueue(
    venueId: string,
    now: number = Date.now()
): Promise<GuestQueue> {
    const since = new Date(now - RECENT_MS);
    const [rounds, calls] = await Promise.all([
        prisma.hospitalityGuestRound.findMany({
            where: { venueId, status: "pending", createdAt: { gte: since } },
            orderBy: { createdAt: "asc" },
            take: 50
        }),
        prisma.hospitalityGuestCall.findMany({
            where: { venueId, doneAt: null, createdAt: { gte: since } },
            orderBy: { createdAt: "asc" },
            take: 50
        })
    ]);
    const tableIds = [
        ...new Set([
            ...rounds.flatMap((r) => (r.tableId ? [r.tableId] : [])),
            ...calls.map((c) => c.tableId)
        ])
    ];
    const orderIds = [
        ...new Set(rounds.flatMap((r) => (r.orderId && !r.tableId ? [r.orderId] : [])))
    ];
    const [tables, orders] = await Promise.all([
        tableIds.length
            ? prisma.hospitalityTable.findMany({
                  where: { id: { in: tableIds }, room: { venueId } },
                  select: { id: true, name: true }
              })
            : Promise.resolve([]),
        orderIds.length
            ? prisma.hospitalityOrder.findMany({
                  where: { id: { in: orderIds }, venueId },
                  select: { id: true, pickupNo: true }
              })
            : Promise.resolve([])
    ]);
    const tableName = new Map(tables.map((x) => [x.id, x.name]));
    const pickup = new Map(orders.map((o) => [o.id, o.pickupNo]));
    return {
        rounds: rounds.map((r) => ({
            id: r.id,
            tableId: r.tableId,
            tableName: r.tableId ? (tableName.get(r.tableId) ?? "") : "",
            pickupNo: r.orderId && !r.tableId ? (pickup.get(r.orderId) ?? null) : null,
            name: r.name,
            total: r.total,
            createdAt: r.createdAt.toISOString(),
            lines: storedLinesSchema.parse(r.lines).map((l) => ({
                name: l.name,
                quantity: l.quantity,
                modifiers: l.modifiers.map((m) => m.name),
                note: l.note
            }))
        })),
        calls: calls.map((c) => ({
            id: c.id,
            tableId: c.tableId,
            tableName: tableName.get(c.tableId) ?? "",
            kind: c.kind === "bill" ? "bill" : "waiter",
            createdAt: c.createdAt.toISOString()
        }))
    };
}

// ---------------------------------------------------------------------------
// The kiosk: a linked device at the counter, takeaway with a pickup number.

async function kioskPlace(venueId: string): Promise<Place> {
    const venue = await prisma.hospitalityVenue.findUnique({
        where: { id: venueId },
        select: VENUE_SELECT
    });
    if (!venue) throw new HospitalityRefusal("orders.gone");
    return { venue, table: null, area: null, channel: "takeaway" };
}

export interface KioskView {
    readonly menu: PublicMenu;
    readonly approval: boolean;
}

/** The kiosk's menu: the venue's shared menu sold to take away now. */
export async function readKioskMenu(actor: Actor, now: number = Date.now()): Promise<KioskView> {
    if (!actor.venueId) throw new HospitalityRefusal("orders.gone");
    const place = await kioskPlace(actor.venueId);
    return { menu: await orderMenu(place, now), approval: place.venue.selfOrderApproval };
}

/** A round typed on the kiosk: a takeaway with its pickup number, paid at the till. */
export async function submitKioskRound(
    actor: Actor,
    round: GuestRoundInput,
    now: number = Date.now()
): Promise<SubmitAnswer> {
    if (!actor.venueId) throw new HospitalityRefusal("orders.gone");
    return submitAt(await kioskPlace(actor.venueId), actor.id, round, actor, now);
}

/** The kiosk's own rounds of `ids`, for the number and state it shows after sending. */
export async function readKioskRounds(
    actor: Actor,
    ids: readonly string[]
): Promise<GuestRoundView[]> {
    if (!actor.venueId || ids.length === 0) return [];
    const rows = await prisma.hospitalityGuestRound.findMany({
        where: { id: { in: [...ids] }, venueId: actor.venueId, phoneId: actor.id },
        select: ROUND_SELECT,
        take: 20
    });
    return roundViews(rows);
}
