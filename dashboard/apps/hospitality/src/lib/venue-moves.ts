/**
 * Rooms moved between venues, for managers: a preview of what a move takes
 * along and what stops it, the move itself in one transaction, the list of
 * moves of a venue, and Undo. The decisions are `model/venue-scenarios`;
 * this reads the rows for them and writes what they decide.
 *
 * Sales never move: orders, payments, invoices, shifts, clockings and the
 * audit trail keep the venue that made them, so each venue's numbering and
 * reports stay exactly as they were. Reports find a moved table's and area's
 * name by id, so the old venue's history still names them.
 *
 * Server-only.
 */

import { Prisma } from "@polaris/db";
import { prisma, inVenueCatalog } from "./catalog-owner";
import { HospitalityRefusal } from "./outcome";
import { publishHospitalityChange } from "./live";
import { audit, LIVE, type Actor } from "./audit";
import { venueOnShelf } from "./shelf";
import * as scenarios from "../model/venue-scenarios";

type Db = Prisma.TransactionClient | typeof prisma;

/** The settings a venue made by a move starts with: how the venue it came from works. */
const CARRIED = {
    // A venue split off one keeps its organization, so it stays on the same shelf.
    orgId: true,
    currency: true,
    country: true,
    taxRates: true,
    pricesIncludeTax: true,
    cashRoundingCents: true,
    timeZone: true,
    dayEndsAt: true,
    staffMode: true,
    prepStep: true,
    passStep: true,
    prepMode: true,
    fireByPrep: true,
    freeAfterPaying: true,
    voidReasons: true,
    compReasons: true,
    discountLimits: true,
    serviceBp: true,
    promoStacking: true,
    tenders: true,
    tipsEnabled: true,
    tipPercents: true,
    tipPool: true,
    clockWeeklyMinutes: true,
    footer: true
} as const;

const SERIES = { id: true, taxId: true, ticketPrefix: true, invoicePrefix: true } as const;

/** Reads what a move of `venueId`'s rooms needs to decide. */
async function readSource(db: Db, venueId: string, now: Date): Promise<scenarios.MoveSource> {
    const [rooms, areas, stations, staff, devices, shifts, bookings, routings] = await Promise.all([
        db.hospitalityRoom.findMany({
            where: { venueId },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            select: {
                id: true,
                name: true,
                areaId: true,
                tables: { select: { id: true, name: true }, orderBy: { createdAt: "asc" } }
            },
            take: 50
        }),
        db.hospitalityArea.findMany({
            where: { venueId },
            select: { id: true, name: true, ownTill: true },
            take: 100
        }),
        db.hospitalityStation.findMany({
            where: { venueId },
            select: { id: true, key: true, name: true, kind: true, areaId: true, roomIds: true },
            take: 100
        }),
        db.hospitalityStaff.findMany({
            where: { venueId, active: true },
            select: { id: true, name: true, areaIds: true },
            orderBy: { name: "asc" },
            take: 500
        }),
        db.hospitalityDevice.findMany({
            where: { venueId, revokedAt: null },
            select: { id: true, name: true, areaIds: true, stationId: true, staffId: true },
            orderBy: { name: "asc" },
            take: 500
        }),
        db.hospitalityShift.findMany({
            where: { venueId, closedAt: null, areaId: { not: null } },
            select: { areaId: true },
            take: 100
        }),
        db.hospitalityReservation.findMany({
            where: {
                venueId,
                status: { in: ["booked", "waiting"] },
                OR: [{ tableId: { not: null } }, { roomId: { not: null } }],
                AND: [{ OR: [{ at: null }, { at: { gte: new Date(now.getTime() - 3_600_000) } }] }]
            },
            select: { id: true, tableId: true, roomId: true },
            take: 2000
        }),
        db.hospitalityRouting.findMany({
            where: { venueId },
            select: { id: true, areaId: true, stationId: true },
            take: 2000
        })
    ]);
    const tableIds = rooms.flatMap((r) => r.tables.map((t) => t.id));
    const [live, clock] = await Promise.all([
        tableIds.length
            ? db.hospitalityOrder.findMany({
                  where: { venueId, status: { in: LIVE }, tableId: { in: tableIds } },
                  select: { tableId: true },
                  take: 500
              })
            : [],
        staff.length
            ? onClock(
                  db,
                  staff.map((p) => p.id)
              )
            : new Set<string>()
    ]);
    return {
        venueId,
        rooms,
        areas,
        stations,
        staff: staff.map((p) => ({ ...p, onClock: clock.has(p.id) })),
        devices,
        liveTableIds: live.flatMap((o) => (o.tableId ? [o.tableId] : [])),
        openTillAreaIds: shifts.flatMap((s) => (s.areaId ? [s.areaId] : [])),
        bookings,
        routings
    };
}

/** The people among `staffIds` whose last clocking is not "out": at work or on a break now. */
async function onClock(db: Db, staffIds: readonly string[]): Promise<Set<string>> {
    const last = await db.hospitalityClockEvent.findMany({
        where: { staffId: { in: [...staffIds] } },
        orderBy: [{ staffId: "asc" }, { at: "desc" }],
        distinct: ["staffId"],
        select: { staffId: true, kind: true },
        take: staffIds.length
    });
    return new Set(last.filter((e) => e.kind !== "out").map((e) => e.staffId));
}

async function readTarget(
    db: Db,
    input: scenarios.MovePreviewInput
): Promise<scenarios.MoveTarget> {
    if (input.target.kind === "new") return { kind: "new" };
    if (input.target.venueId === input.venueId) throw new HospitalityRefusal("moves.sameVenue");
    const venue = await db.hospitalityVenue.findUnique({
        where: { id: input.target.venueId },
        select: { id: true, archivedAt: true }
    });
    if (!venue || venue.archivedAt) throw new HospitalityRefusal("moves.venueGone");
    const keys = await db.hospitalityStation.findMany({
        where: { venueId: venue.id },
        select: { key: true },
        take: 100
    });
    return { kind: "existing", venueId: venue.id, stationKeys: keys.map((k) => k.key) };
}

/** The prefix a new venue's numbering would share with another venue of the same business, or null. */
async function newVenueClash(db: Db, input: scenarios.MovePreviewInput): Promise<string | null> {
    if (input.target.kind !== "new") return null;
    const others = await db.hospitalityVenue.findMany({
        where: { taxId: { not: "" } },
        select: SERIES,
        take: 5000
    });
    const v = input.target.venue;
    return scenarios.seriesClash(
        { id: null, taxId: v.taxId, ticketPrefix: v.ticketPrefix, invoicePrefix: v.invoicePrefix },
        others
    );
}

/**
 * How many products the rooms would sell at another price where they go: the
 * venue price (its own over the menu's) of each, here and there. A new venue
 * that copies the prices changes none.
 */
async function priceChanges(
    db: Db,
    from: string,
    input: scenarios.MovePreviewInput
): Promise<number> {
    if (input.target.kind === "new") {
        if (input.target.venue.copyPrices) return 0;
        return db.hospitalityPriceOverride.count({
            where: { venueId: from, price: { not: null } }
        });
    }
    const [here, there] = await Promise.all([
        db.hospitalityPriceOverride.findMany({
            where: { venueId: from, price: { not: null } },
            select: { productId: true, price: true },
            take: 10_000
        }),
        db.hospitalityPriceOverride.findMany({
            where: { venueId: input.target.venueId, price: { not: null } },
            select: { productId: true, price: true },
            take: 10_000
        })
    ]);
    const a = new Map(here.map((o) => [o.productId, o.price]));
    const b = new Map(there.map((o) => [o.productId, o.price]));
    const ids = [...new Set([...a.keys(), ...b.keys()])];
    if (ids.length === 0) return 0;
    const base = new Map(
        (
            await inVenueCatalog(from, () => db.hospitalityProduct.findMany({
                where: { id: { in: ids } },
                select: { id: true, price: true }
            }))
        ).map((p) => [p.id, p.price])
    );
    return ids.filter(
        (id) => base.has(id) && (a.get(id) ?? base.get(id)) !== (b.get(id) ?? base.get(id))
    ).length;
}

export interface MovePreview {
    readonly plan: scenarios.MovePlan;
    readonly rooms: ReadonlyArray<{
        readonly id: string;
        readonly name: string;
        readonly tables: number;
    }>;
    readonly areas: ReadonlyArray<{ readonly id: string; readonly name: string }>;
    readonly stations: ReadonlyArray<{ readonly id: string; readonly name: string }>;
    readonly staff: ReadonlyArray<{
        readonly id: string;
        readonly name: string;
        readonly suggested: boolean;
    }>;
    readonly devices: ReadonlyArray<{
        readonly id: string;
        readonly name: string;
        readonly suggested: boolean;
    }>;
    readonly bookings: number;
    /** Products the moved rooms will sell at another price. */
    readonly priceChanges: number;
    /** A prefix the new venue's numbering shares with another venue of the business. */
    readonly seriesClash: string | null;
}

/** Both ends of a move must be on the open workspace's shelf. */
export async function moveOnShelf(input: scenarios.MovePreviewInput, actor: Actor): Promise<void> {
    await venueOnShelf(actor, input.venueId);
    if (input.target.kind === "existing") await venueOnShelf(actor, input.target.venueId);
}

/** What a move would do, read now. Changes nothing. */
export async function previewMove(input: scenarios.MovePreviewInput): Promise<MovePreview> {
    const [source, target] = await Promise.all([
        readSource(prisma, input.venueId, new Date()),
        readTarget(prisma, input)
    ]);
    if (input.roomIds.some((r) => !source.rooms.some((x) => x.id === r)))
        throw new HospitalityRefusal("floor.roomGone");
    const plan = scenarios.planMove(source, target, input);
    const [changes, clash] = await Promise.all([
        priceChanges(prisma, input.venueId, input),
        newVenueClash(prisma, input)
    ]);
    return {
        plan,
        rooms: source.rooms
            .filter((r) => plan.roomIds.includes(r.id))
            .map((r) => ({ id: r.id, name: r.name, tables: r.tables.length })),
        areas: source.areas
            .filter((a) => plan.areaIds.includes(a.id))
            .map((a) => ({ id: a.id, name: a.name })),
        stations: source.stations
            .filter((s) => plan.stationIds.includes(s.id))
            .map((s) => ({ id: s.id, name: s.name || s.key })),
        staff: source.staff.map((p) => ({
            id: p.id,
            name: p.name,
            suggested: plan.suggestedStaffIds.includes(p.id)
        })),
        devices: source.devices.map((d) => ({
            id: d.id,
            name: d.name,
            suggested: plan.suggestedDeviceIds.includes(d.id)
        })),
        bookings: plan.bookingIds.length,
        priceChanges: changes,
        seriesClash: clash
    };
}

function refuseBlocker(blocker: scenarios.MoveBlocker | undefined): void {
    if (!blocker) return;
    if (blocker.kind === "liveCheck")
        throw new HospitalityRefusal("moves.blockLiveCheck", {
            room: blocker.room,
            table: blocker.table
        });
    if (blocker.kind === "openTill")
        throw new HospitalityRefusal("moves.blockOpenTill", { area: blocker.area });
    throw new HospitalityRefusal("moves.blockOnClock", { name: blocker.name });
}

/** Moves the rooms, and returns the venue they went to. A move already made with this id answers the same. */
export async function moveRooms(
    input: scenarios.MoveInput,
    actor: Actor
): Promise<{ venueId: string }> {
    await moveOnShelf(input, actor);
    const done = await prisma.hospitalityVenueMove.findUnique({
        where: { id: input.id },
        select: { toVenueId: true }
    });
    if (done) return { venueId: done.toVenueId };
    if (input.roomIds.length === 0) throw new HospitalityRefusal("moves.noRooms");
    const result = await prisma.$transaction(
        async (tx) => {
            // Read inside the transaction, right before writing: a check opened meanwhile stops it.
            const source = await readSource(tx, input.venueId, new Date());
            if (input.roomIds.some((r) => !source.rooms.some((x) => x.id === r)))
                throw new HospitalityRefusal("floor.roomGone");
            const target = await readTarget(tx, input);
            const plan = scenarios.planMove(source, target, input);
            refuseBlocker(plan.blockers[0]);
            const clash = await newVenueClash(tx, input);
            if (clash) throw new HospitalityRefusal("moves.seriesTaken", { prefix: clash });
            const toVenueId =
                target.kind === "existing" ? target.venueId : await makeVenue(tx, input);
            await apply(tx, plan, input.venueId, toVenueId);
            await tx.hospitalityVenueMove.create({
                data: {
                    id: input.id,
                    fromVenueId: input.venueId,
                    toVenueId,
                    createdVenue: target.kind === "new",
                    plan: plan as unknown as Prisma.InputJsonValue,
                    byName: actor.name
                },
                select: { id: true }
            });
            const payload = {
                moveId: input.id,
                from: input.venueId,
                to: toVenueId,
                rooms: plan.roomIds,
                areas: plan.areaIds,
                stations: plan.stationIds,
                staff: plan.staff.map((p) => p.id),
                devices: plan.devices.map((d) => d.id),
                merge: plan.merge
            };
            await audit(tx, actor, {
                venueId: input.venueId,
                subjectId: input.id,
                kind: "rooms.moveOut",
                payload
            });
            await audit(tx, actor, {
                venueId: toVenueId,
                subjectId: input.id,
                kind: "rooms.moveIn",
                payload
            });
            return { venueId: toVenueId };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
    for (const venueId of [input.venueId, result.venueId]) {
        publishHospitalityChange({ venueId, actorId: actor.id, topic: "floor" });
        publishHospitalityChange({ venueId, actorId: actor.id, topic: "devices" });
    }
    return result;
}

/** The venue a move makes: the fiscal identity typed for it, how the old one works, its prices if asked. */
async function makeVenue(
    tx: Prisma.TransactionClient,
    input: scenarios.MoveInput
): Promise<string> {
    if (input.target.kind !== "new") throw new HospitalityRefusal("moves.venueGone");
    const fields = input.target.venue;
    const from = await tx.hospitalityVenue.findUnique({
        where: { id: input.venueId },
        select: CARRIED
    });
    if (!from) throw new HospitalityRefusal("moves.venueGone");
    const last = await tx.hospitalityVenue.aggregate({ _max: { position: true } });
    const json = (value: Prisma.JsonValue | null) =>
        value === null ? Prisma.DbNull : (value as Prisma.InputJsonValue);
    const made = await tx.hospitalityVenue.create({
        data: {
            ...from,
            taxRates: json(from.taxRates),
            discountLimits: json(from.discountLimits),
            tenders: json(from.tenders),
            tipPool: json(from.tipPool),
            name: fields.name,
            businessName: fields.businessName,
            taxId: fields.taxId,
            address: fields.address,
            ticketPrefix: fields.ticketPrefix,
            invoicePrefix: fields.invoicePrefix,
            position: (last._max.position ?? 0) + 1
        },
        select: { id: true }
    });
    if (fields.copyPrices) {
        const prices = await tx.hospitalityPriceOverride.findMany({
            where: { venueId: input.venueId },
            select: { productId: true, price: true, available: true },
            take: 10_000
        });
        if (prices.length)
            await tx.hospitalityPriceOverride.createMany({
                data: prices.map((p) => ({ ...p, venueId: made.id })),
                skipDuplicates: true
            });
    }
    return made.id;
}

/** Writes a plan: every row it names goes from `from` to `to`. Undo calls it the other way. */
async function apply(
    tx: Prisma.TransactionClient,
    plan: scenarios.MovePlan,
    from: string,
    to: string,
    undo = false
): Promise<void> {
    for (const roomId of plan.roomIds) {
        const before = plan.roomAreas[roomId] ?? null;
        // Going: its area when the area goes too, none otherwise. Coming back: the area it had.
        const areaId = undo
            ? before
            : before !== null && plan.areaIds.includes(before)
              ? before
              : null;
        await tx.hospitalityRoom.updateMany({
            where: { id: roomId, venueId: from },
            data: { venueId: to, areaId }
        });
    }
    if (plan.areaIds.length)
        await tx.hospitalityArea.updateMany({
            where: { id: { in: [...plan.areaIds] }, venueId: from },
            data: { venueId: to }
        });
    if (plan.stationIds.length)
        await tx.hospitalityStation.updateMany({
            where: { id: { in: [...plan.stationIds] }, venueId: from },
            data: { venueId: to }
        });
    if (plan.routingIds.length)
        await tx.hospitalityRouting.updateMany({
            where: { id: { in: [...plan.routingIds] }, venueId: from },
            data: { venueId: to }
        });
    if (plan.bookingIds.length)
        await tx.hospitalityReservation.updateMany({
            where: { id: { in: [...plan.bookingIds] }, venueId: from },
            data: { venueId: to }
        });
    for (const person of plan.staff) {
        await tx.hospitalityStaff.updateMany({
            where: { id: person.id, venueId: from },
            data: {
                venueId: to,
                areaIds: undo ? [...person.areaIds] : scenarios.movedAreas(person.areaIds, plan)
            }
        });
    }
    const staffIds = new Set(plan.staff.map((p) => p.id));
    for (const device of plan.devices) {
        await tx.hospitalityDevice.updateMany({
            where: { id: device.id, venueId: from },
            data: {
                venueId: to,
                areaIds: undo ? [...device.areaIds] : scenarios.movedAreas(device.areaIds, plan),
                stationId: undo
                    ? device.stationId
                    : device.stationId && plan.stationIds.includes(device.stationId)
                      ? device.stationId
                      : null,
                // Whoever was serving on it goes along only if they moved too; otherwise the next person taps in.
                ...(undo || !device.staffId || !staffIds.has(device.staffId)
                    ? { staffId: null, staffSince: null }
                    : {})
            }
        });
    }
    await carryPrinters(tx, plan, from, to);
}

/** The ticket printers of the stations that move, named on the venue they go to (where it has none of its own for them). */
async function carryPrinters(
    tx: Prisma.TransactionClient,
    plan: scenarios.MovePlan,
    from: string,
    to: string
): Promise<void> {
    if (plan.stationIds.length === 0) return;
    const [stations, venues] = await Promise.all([
        tx.hospitalityStation.findMany({
            where: { id: { in: [...plan.stationIds] } },
            select: { key: true },
            take: 100
        }),
        tx.hospitalityVenue.findMany({
            where: { id: { in: [from, to] } },
            select: { id: true, orgId: true, printers: true }
        })
    ]);
    // Another organization's printer is never named on this one's stations.
    if (new Set(venues.map((v) => v.orgId ?? null)).size > 1) return;
    const map = (id: string) => {
        const raw = venues.find((v) => v.id === id)?.printers;
        return raw && typeof raw === "object" && !Array.isArray(raw)
            ? (raw as Record<string, unknown>)
            : {};
    };
    const record = (value: unknown) =>
        value && typeof value === "object" && !Array.isArray(value)
            ? (value as Record<string, string>)
            : {};
    const source = record(map(from).stations);
    const targetMap = map(to);
    const target = { ...record(targetMap.stations) };
    let changed = false;
    for (const { key } of stations) {
        if (source[key] && !target[key]) {
            target[key] = source[key];
            changed = true;
        }
    }
    if (changed)
        await tx.hospitalityVenue.update({
            where: { id: to },
            data: { printers: { ...targetMap, stations: target } as Prisma.InputJsonValue },
            select: { id: true }
        });
}

export interface MoveView {
    readonly id: string;
    readonly at: string;
    readonly byName: string;
    readonly fromVenueId: string;
    readonly fromName: string;
    readonly toVenueId: string;
    readonly toName: string;
    readonly createdVenue: boolean;
    readonly rooms: readonly string[];
    readonly merge: boolean;
    readonly undoneAt: string | null;
    /** Undo is offered: not undone, and no later move took any of its rooms elsewhere. */
    readonly undoable: boolean;
}

/** The moves in and out of a venue, newest first. */
export async function listMoves(venueId: string): Promise<MoveView[]> {
    const rows = await prisma.hospitalityVenueMove.findMany({
        where: { OR: [{ fromVenueId: venueId }, { toVenueId: venueId }] },
        orderBy: { at: "desc" },
        select: {
            id: true,
            at: true,
            byName: true,
            fromVenueId: true,
            toVenueId: true,
            createdVenue: true,
            plan: true,
            undoneAt: true
        },
        take: 30
    });
    if (rows.length === 0) return [];
    const plans = new Map(rows.map((r) => [r.id, scenarios.readPlan(r.plan)]));
    const roomIds = [...new Set(rows.flatMap((r) => plans.get(r.id)?.roomIds ?? []))];
    const [venues, rooms, later, placed] = await Promise.all([
        prisma.hospitalityVenue.findMany({
            where: { id: { in: [...new Set(rows.flatMap((r) => [r.fromVenueId, r.toVenueId]))] } },
            select: { id: true, name: true }
        }),
        prisma.hospitalityRoom.findMany({
            where: { id: { in: roomIds } },
            select: { id: true, name: true }
        }),
        // Moves of the same rooms from anywhere, to tell which one is the latest for each room.
        prisma.hospitalityVenueMove.findMany({
            where: {
                undoneAt: null,
                fromVenueId: { in: [...new Set(rows.map((r) => r.toVenueId))] },
                at: { gt: rows[rows.length - 1]!.at }
            },
            orderBy: { at: "asc" },
            select: { id: true, at: true, plan: true },
            take: 500
        }),
        prisma.hospitalityRoom.findMany({
            where: { id: { in: roomIds } },
            select: { id: true, venueId: true }
        })
    ]);
    const venueName = new Map(venues.map((v) => [v.id, v.name]));
    const roomName = new Map(rooms.map((r) => [r.id, r.name]));
    const roomVenue = new Map(placed.map((r) => [r.id, r.venueId]));
    return rows.map((r) => {
        const plan = plans.get(r.id);
        const superseded =
            (plan?.roomIds ?? []).some(
                (x) => roomVenue.has(x) && roomVenue.get(x) !== r.toVenueId
            ) ||
            later.some(
                (m) =>
                    m.id !== r.id &&
                    m.at > r.at &&
                    (scenarios.readPlan(m.plan)?.roomIds ?? []).some((x) =>
                        plan?.roomIds.includes(x)
                    )
            );
        return {
            id: r.id,
            at: r.at.toISOString(),
            byName: r.byName,
            fromVenueId: r.fromVenueId,
            fromName: venueName.get(r.fromVenueId) ?? "",
            toVenueId: r.toVenueId,
            toName: venueName.get(r.toVenueId) ?? "",
            createdVenue: r.createdVenue,
            rooms: (plan?.roomIds ?? []).map((x) => roomName.get(x) ?? ""),
            merge: plan?.merge ?? false,
            undoneAt: r.undoneAt?.toISOString() ?? null,
            undoable: r.undoneAt === null && plan !== null && !superseded
        };
    });
}

/** Refuses an undo when the venue the stations return to has given one of their names to a station of its own meanwhile. */
async function refuseStationClash(
    tx: Prisma.TransactionClient,
    plan: scenarios.MovePlan,
    venueId: string
): Promise<void> {
    if (plan.stationIds.length === 0) return;
    const returning = await tx.hospitalityStation.findMany({
        where: { id: { in: [...plan.stationIds] } },
        select: { key: true, name: true },
        take: 100
    });
    if (returning.length === 0) return;
    const clash = await tx.hospitalityStation.findFirst({
        where: {
            venueId,
            key: { in: returning.map((s) => s.key) },
            id: { notIn: [...plan.stationIds] }
        },
        select: { key: true, name: true }
    });
    if (clash)
        throw new HospitalityRefusal("moves.undoStationTaken", { name: clash.name || clash.key });
}

/**
 * Puts a move back: the same rooms, areas, stations, people, devices and
 * bookings return to the venue they came from, where they were. Checks taken
 * meanwhile in the venue they went to stay there, on its numbering. Refused
 * while one of the rooms has a check open, an area that moved has its till
 * open, or a person who moved is at work; and when a later move took one of
 * its rooms on (that one is undone first). A venue the move made stays, with
 * whatever it sold.
 */
export async function undoMove(input: scenarios.UndoMoveInput, actor: Actor): Promise<void> {
    await venueOnShelf(actor, input.venueId);
    const venues = await prisma.$transaction(
        async (tx) => {
            const move = await tx.hospitalityVenueMove.findUnique({
                where: { id: input.moveId },
                select: {
                    id: true,
                    fromVenueId: true,
                    toVenueId: true,
                    plan: true,
                    undoneAt: true,
                    at: true
                }
            });
            if (!move || (move.fromVenueId !== input.venueId && move.toVenueId !== input.venueId))
                throw new HospitalityRefusal("moves.gone");
            if (move.undoneAt) return null;
            const plan = scenarios.readPlan(move.plan);
            if (!plan) throw new HospitalityRefusal("moves.gone");
            const [placed, later] = await Promise.all([
                tx.hospitalityRoom.findMany({
                    where: { id: { in: [...plan.roomIds] } },
                    select: { venueId: true }
                }),
                tx.hospitalityVenueMove.findMany({
                    where: { undoneAt: null, fromVenueId: move.toVenueId, at: { gt: move.at } },
                    orderBy: { at: "asc" },
                    select: { plan: true },
                    take: 500
                })
            ]);
            if (placed.some((r) => r.venueId !== move.toVenueId))
                throw new HospitalityRefusal("moves.laterMove");
            if (
                later.some((m) =>
                    (scenarios.readPlan(m.plan)?.roomIds ?? []).some((r) =>
                        plan.roomIds.includes(r)
                    )
                )
            )
                throw new HospitalityRefusal("moves.laterMove");
            // What blocks a move blocks its undo, read where the rooms are now.
            const source = await readSource(tx, move.toVenueId, new Date());
            const back = scenarios.planMove(
                source,
                { kind: "existing", venueId: move.fromVenueId, stationKeys: [] },
                {
                    roomIds: plan.roomIds,
                    staffIds: plan.staff.map((p) => p.id),
                    deviceIds: plan.devices.map((d) => d.id)
                }
            );
            refuseBlocker(back.blockers[0]);
            await refuseStationClash(tx, plan, move.fromVenueId);
            // Bookings taken for these rooms while they were away return with them.
            const bookingIds = [...new Set([...plan.bookingIds, ...back.bookingIds])];
            await apply(tx, { ...plan, bookingIds }, move.toVenueId, move.fromVenueId, true);
            await tx.hospitalityVenueMove.update({
                where: { id: move.id },
                data: { undoneAt: new Date(), undoneByName: actor.name },
                select: { id: true }
            });
            for (const venueId of [move.fromVenueId, move.toVenueId])
                await audit(tx, actor, {
                    venueId,
                    subjectId: move.id,
                    kind: "rooms.moveUndo",
                    payload: { moveId: move.id, rooms: plan.roomIds }
                });
            return [move.fromVenueId, move.toVenueId];
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
    for (const venueId of venues ?? []) {
        publishHospitalityChange({ venueId, actorId: actor.id, topic: "floor" });
        publishHospitalityChange({ venueId, actorId: actor.id, topic: "devices" });
    }
}

/**
 * Archives a venue left empty (a merge moved every room away): it leaves the
 * pickers and takes no new sale, while its checks, invoices, Z reports and
 * clockings stay readable in the reports. Refused while it still has a room,
 * a check open, a till open or a linked device, and for the last open venue.
 */
export async function archiveVenue(venueId: string, actor: Actor): Promise<void> {
    await venueOnShelf(actor, venueId);
    const done = await prisma.$transaction(
        async (tx) => {
            const venue = await tx.hospitalityVenue.findUnique({
                where: { id: venueId },
                select: { id: true, name: true, archivedAt: true }
            });
            if (!venue) throw new HospitalityRefusal("moves.venueGone");
            if (venue.archivedAt) return false;
            const [rooms, live, tills, devices, open] = await Promise.all([
                tx.hospitalityRoom.count({ where: { venueId } }),
                tx.hospitalityOrder.count({ where: { venueId, status: { in: LIVE } } }),
                tx.hospitalityShift.count({ where: { venueId, closedAt: null } }),
                tx.hospitalityDevice.count({ where: { venueId, revokedAt: null } }),
                tx.hospitalityVenue.count({ where: { archivedAt: null, id: { not: venueId } } })
            ]);
            if (rooms > 0) throw new HospitalityRefusal("venues.archiveRooms", { count: rooms });
            if (live > 0) throw new HospitalityRefusal("venues.archiveChecks", { count: live });
            if (tills > 0) throw new HospitalityRefusal("venues.archiveTill");
            if (devices > 0)
                throw new HospitalityRefusal("venues.archiveDevices", { count: devices });
            if (open === 0) throw new HospitalityRefusal("venues.archiveLast");
            await tx.hospitalityVenue.update({
                where: { id: venueId },
                data: { archivedAt: new Date() },
                select: { id: true }
            });
            await audit(tx, actor, {
                venueId,
                kind: "venue.archive",
                payload: { name: venue.name }
            });
            return true;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
    if (done) publishHospitalityChange({ venueId, actorId: actor.id, topic: "menu" });
}

/** Brings an archived venue back to the pickers and to sales, as it was. */
export async function unarchiveVenue(venueId: string, actor: Actor): Promise<void> {
    await venueOnShelf(actor, venueId);
    const done = await prisma.$transaction(async (tx) => {
        const changed = await tx.hospitalityVenue.updateMany({
            where: { id: venueId, archivedAt: { not: null } },
            data: { archivedAt: null }
        });
        if (changed.count > 0) await audit(tx, actor, { venueId, kind: "venue.unarchive" });
        return changed.count > 0;
    });
    if (done) publishHospitalityChange({ venueId, actorId: actor.id, topic: "menu" });
}

/** The archived venues, newest first, to bring one back. */
export function listArchivedVenues(
    shelf: Prisma.HospitalityVenueWhereInput = {}
): Promise<Array<{ id: string; name: string; archivedAt: Date | null }>> {
    return prisma.hospitalityVenue.findMany({
        where: { AND: [{ archivedAt: { not: null } }, shelf] },
        select: { id: true, name: true, archivedAt: true },
        orderBy: { archivedAt: "desc" },
        take: 100
    });
}
