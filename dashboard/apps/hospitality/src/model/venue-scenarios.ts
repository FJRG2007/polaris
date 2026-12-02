/**
 * How the rooms of a venue live their own lives: a room that serves as a bar
 * while the next one is a dining room, a terrace open only in summer or closed
 * by hand, and a room (or every room: a merge) moved to another venue - a new
 * one with its own fiscal identity and numbering, or one that already exists.
 *
 * A move never moves a sale. Every check, payment, invoice, Z and clocking
 * stays with the venue that made it, on that venue's numbering, so the books
 * of both venues read exactly as they did. What moves is the room, its tables,
 * and what served only that room: its area (with the area's own prices and
 * menu), its stations, the staff and devices that worked only there, and the
 * bookings still to come. The plan of what moved is kept, and Undo puts that
 * back.
 *
 * Pure: the server reads the rows, this decides, the server writes.
 */

import { z } from "zod";

const id = z.string().uuid();

/** "" serves as the venue does; table: a dining room; counter: a bar. */
export const ROOM_SERVICES = ["", "table", "counter"] as const;
export type RoomService = (typeof ROOM_SERVICES)[number];

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** Whether `text` is a day of the year as "MM-DD" (Feb 29 included: a leap year has it). */
export function isMonthDay(text: string): boolean {
    const match = /^(\d{2})-(\d{2})$/.exec(text);
    if (!match) return false;
    const month = Number(match[1]);
    const day = Number(match[2]);
    return month >= 1 && month <= 12 && day >= 1 && day <= (DAYS_IN_MONTH[month - 1] ?? 0);
}

const monthDay = z.string().refine(isMonthDay);

export const roomSettingsInput = z
    .object({
        venueId: id,
        roomId: id,
        service: z.enum(ROOM_SERVICES),
        closed: z.boolean(),
        seasonFrom: monthDay.nullable().default(null),
        seasonTo: monthDay.nullable().default(null)
    })
    .refine((v) => (v.seasonFrom === null) === (v.seasonTo === null), {
        path: ["seasonTo"],
        message: "season"
    });
export type RoomSettingsInput = z.infer<typeof roomSettingsInput>;

/**
 * Whether `day` ("MM-DD") falls in the season from `from` to `to`, both days
 * included. A season that ends before it starts runs across the new year
 * (Nov 15 to Feb 28). No season is all year.
 */
export function inSeason(from: string | null, to: string | null, day: string): boolean {
    if (!from || !to) return true;
    return from <= to ? day >= from && day <= to : day >= from || day <= to;
}

/** The fields of a room that decide whether it is open. */
export interface RoomOpening {
    readonly closed: boolean;
    readonly seasonFrom: string | null;
    readonly seasonTo: string | null;
}

/** Whether a room takes guests on `day`: not closed by hand and in its season. */
export function roomOpen(room: RoomOpening, day: string): boolean {
    return !room.closed && inSeason(room.seasonFrom, room.seasonTo, day);
}

/**
 * The rooms the floor shows on `day`: the open ones, and a closed one while a
 * check is still open on one of its tables - closing a terrace never hides a
 * table somebody has to be charged at.
 */
export function floorRooms<
    R extends RoomOpening & { readonly tables: ReadonlyArray<{ readonly id: string }> }
>(rooms: readonly R[], liveTableIds: ReadonlySet<string>, day: string): R[] {
    return rooms.filter(
        (room) => roomOpen(room, day) || room.tables.some((t) => liveTableIds.has(t.id))
    );
}

/**
 * The business day `now` belongs to in `zone`, as "MM-DD": until the venue's
 * day ends (`dayEndsAt` minutes after midnight) a night's sale counts for the
 * day before, so a terrace whose season ends on Sep 30 still serves at 01:00.
 */
export function businessMonthDay(now: number, zone: string, dayEndsAt: number): string {
    const shifted = new Date(
        now - (Number.isFinite(dayEndsAt) ? Math.max(0, dayEndsAt) : 360) * 60_000
    );
    let format: Intl.DateTimeFormat;
    try {
        format = new Intl.DateTimeFormat("en-US", {
            timeZone: zone || "UTC",
            month: "2-digit",
            day: "2-digit"
        });
    } catch {
        // A zone this runtime does not know: the day in UTC, never a failure that closes the floor.
        format = new Intl.DateTimeFormat("en-US", {
            timeZone: "UTC",
            month: "2-digit",
            day: "2-digit"
        });
    }
    const parts = format.formatToParts(shifted);
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "01";
    return `${part("month")}-${part("day")}`;
}

/**
 * Whether a table paid in a room waits to be cleaned. A bar frees it at once,
 * a dining room waits; a room that says nothing does as its venue does.
 */
export function cleansAfterPaying(
    venueFreesAtOnce: boolean | null | undefined,
    service: string | null | undefined
): boolean {
    if (service === "counter") return false;
    if (service === "table") return true;
    return venueFreesAtOnce !== true;
}

/** A venue's identity as its tickets and invoices carry it. */
export interface SeriesOwner {
    readonly id: string | null;
    readonly taxId: string;
    readonly ticketPrefix: string;
    readonly invoicePrefix: string;
}

/** A tax id compared as the tax office reads it: no spaces, dots or dashes, upper case. */
export function sameTaxId(a: string, b: string): boolean {
    const clean = (s: string) => s.replace(/[\s.\-]/g, "").toUpperCase();
    return clean(a) !== "" && clean(a) === clean(b);
}

function seriesOf(v: SeriesOwner): string[] {
    const invoice = v.invoicePrefix || "F";
    return [v.ticketPrefix || "T", invoice, `${invoice}R`];
}

/**
 * The prefix of `venue` another venue with the same tax id already numbers
 * with, or null. Two venues of one business number on separate series (a
 * series per establishment), never on the same one: both would issue
 * "T2026-000001", and the business would have two invoices with one number.
 * Venues with no tax id yet are not compared.
 */
export function seriesClash(venue: SeriesOwner, others: readonly SeriesOwner[]): string | null {
    const mine = new Set(seriesOf(venue));
    for (const other of others) {
        if (other.id !== null && other.id === venue.id) continue;
        if (!sameTaxId(venue.taxId, other.taxId)) continue;
        const taken = seriesOf(other).find((s) => mine.has(s));
        if (taken) return taken;
    }
    return null;
}

// ---------------------------------------------------------------- moves

/** The source venue as the move reads it. */
export interface MoveSource {
    readonly venueId: string;
    readonly rooms: ReadonlyArray<{
        readonly id: string;
        readonly name: string;
        readonly areaId: string | null;
        readonly tables: ReadonlyArray<{ readonly id: string; readonly name: string }>;
    }>;
    readonly areas: ReadonlyArray<{
        readonly id: string;
        readonly name: string;
        readonly ownTill: boolean;
    }>;
    readonly stations: ReadonlyArray<{
        readonly id: string;
        readonly key: string;
        readonly name: string;
        readonly kind: string;
        readonly areaId: string | null;
        readonly roomIds: readonly string[];
    }>;
    readonly staff: ReadonlyArray<{
        readonly id: string;
        readonly name: string;
        readonly areaIds: readonly string[];
        readonly onClock: boolean;
    }>;
    readonly devices: ReadonlyArray<{
        readonly id: string;
        readonly name: string;
        readonly areaIds: readonly string[];
        readonly stationId: string | null;
        readonly staffId: string | null;
    }>;
    /** Tables with a check still open (open or billed). */
    readonly liveTableIds: readonly string[];
    /** Areas whose own till has a shift open. */
    readonly openTillAreaIds: readonly string[];
    /** Bookings still to come, holding a table or a whole room. */
    readonly bookings: ReadonlyArray<{
        readonly id: string;
        readonly tableId: string | null;
        readonly roomId: string | null;
    }>;
    readonly routings: ReadonlyArray<{
        readonly id: string;
        readonly areaId: string | null;
        readonly stationId: string;
    }>;
}

/** Where the rooms go: a venue made by the move, or one that exists (whose station keys are taken). */
export type MoveTarget =
    | { readonly kind: "new" }
    | {
          readonly kind: "existing";
          readonly venueId: string;
          readonly stationKeys: readonly string[];
      };

export interface MoveChoice {
    readonly roomIds: readonly string[];
    /** The people who go along; absent: the suggestion (those who worked only in what moves). */
    readonly staffIds?: readonly string[] | null;
    /** The devices that go along; absent: the suggestion. */
    readonly deviceIds?: readonly string[] | null;
}

export type MoveBlocker =
    | { readonly kind: "liveCheck"; readonly room: string; readonly table: string }
    | { readonly kind: "openTill"; readonly area: string }
    | { readonly kind: "onClock"; readonly name: string };

/** What a move does, and what Undo needs to put it back. Stored as the move's plan. */
export interface MovePlan {
    readonly roomIds: readonly string[];
    readonly tableCount: number;
    /** Each moved room's area before the move; its area after is the same id when the area moved, null otherwise. */
    readonly roomAreas: Readonly<Record<string, string | null>>;
    readonly areaIds: readonly string[];
    readonly stationIds: readonly string[];
    /** Stations that serve these rooms but stay: shared with rooms that stay, or their name is taken where the rooms go. */
    readonly stationsStaying: ReadonlyArray<{
        readonly id: string;
        readonly name: string;
        readonly reason: "shared" | "keyTaken";
    }>;
    readonly staff: ReadonlyArray<{ readonly id: string; readonly areaIds: readonly string[] }>;
    readonly devices: ReadonlyArray<{
        readonly id: string;
        readonly areaIds: readonly string[];
        readonly stationId: string | null;
        readonly staffId: string | null;
    }>;
    readonly bookingIds: readonly string[];
    readonly routingIds: readonly string[];
    /** Every room of the venue moves into one that exists. */
    readonly merge: boolean;
    readonly suggestedStaffIds: readonly string[];
    readonly suggestedDeviceIds: readonly string[];
    readonly blockers: readonly MoveBlocker[];
}

const within = (ids: readonly string[], set: ReadonlySet<string>) =>
    ids.length > 0 && ids.every((x) => set.has(x));

/** What moving `choice.roomIds` from `source` to `target` moves, and what stops it now. */
export function planMove(source: MoveSource, target: MoveTarget, choice: MoveChoice): MovePlan {
    const rooms = new Set(choice.roomIds.filter((r) => source.rooms.some((x) => x.id === r)));
    const moving = source.rooms.filter((r) => rooms.has(r.id));
    const merge =
        target.kind === "existing" && moving.length === source.rooms.length && moving.length > 0;
    // An area moves when every room it has moves; a room of an area that stays arrives with none.
    const areaIds = source.areas
        .filter((a) => {
            const of = source.rooms.filter((r) => r.areaId === a.id);
            return of.length > 0 && of.every((r) => rooms.has(r.id));
        })
        .map((a) => a.id);
    const areas = new Set(areaIds);
    const roomAreas = Object.fromEntries(moving.map((r) => [r.id, r.areaId]));
    const taken = new Set(target.kind === "existing" ? target.stationKeys : []);
    const stationIds: string[] = [];
    const stationsStaying: Array<MovePlan["stationsStaying"][number]> = [];
    for (const s of source.stations) {
        const serves =
            merge || (s.areaId !== null && areas.has(s.areaId)) || within(s.roomIds, rooms);
        const touches =
            s.roomIds.some((r) => rooms.has(r)) || (s.areaId !== null && areas.has(s.areaId));
        const name = s.name || s.key;
        if (serves && taken.has(s.key))
            stationsStaying.push({ id: s.id, name, reason: "keyTaken" });
        else if (serves) stationIds.push(s.id);
        else if (touches) stationsStaying.push({ id: s.id, name, reason: "shared" });
    }
    const stations = new Set(stationIds);
    const suggestedStaffIds = source.staff
        .filter((p) => merge || within(p.areaIds, areas))
        .map((p) => p.id);
    const suggestedDeviceIds = source.devices
        .filter(
            (d) =>
                merge ||
                within(d.areaIds, areas) ||
                (d.stationId !== null && stations.has(d.stationId))
        )
        .map((d) => d.id);
    const staffIds = new Set(
        (choice.staffIds ?? suggestedStaffIds).filter((x) => source.staff.some((p) => p.id === x))
    );
    const deviceIds = new Set(
        (choice.deviceIds ?? suggestedDeviceIds).filter((x) =>
            source.devices.some((d) => d.id === x)
        )
    );
    const tableIds = new Set(moving.flatMap((r) => r.tables.map((t) => t.id)));
    const blockers: MoveBlocker[] = [];
    const live = new Set(source.liveTableIds);
    for (const r of moving)
        for (const t of r.tables)
            if (live.has(t.id)) blockers.push({ kind: "liveCheck", room: r.name, table: t.name });
    for (const a of source.areas)
        if (areas.has(a.id) && a.ownTill && source.openTillAreaIds.includes(a.id))
            blockers.push({ kind: "openTill", area: a.name });
    for (const p of source.staff)
        if (staffIds.has(p.id) && p.onClock) blockers.push({ kind: "onClock", name: p.name });
    return {
        roomIds: moving.map((r) => r.id),
        tableCount: tableIds.size,
        roomAreas,
        areaIds,
        stationIds,
        stationsStaying,
        staff: source.staff
            .filter((p) => staffIds.has(p.id))
            .map((p) => ({ id: p.id, areaIds: [...p.areaIds] })),
        devices: source.devices
            .filter((d) => deviceIds.has(d.id))
            .map((d) => ({
                id: d.id,
                areaIds: [...d.areaIds],
                stationId: d.stationId,
                staffId: d.staffId
            })),
        bookingIds: source.bookings
            .filter(
                (b) =>
                    (b.tableId !== null && tableIds.has(b.tableId)) ||
                    (b.roomId !== null && rooms.has(b.roomId))
            )
            .map((b) => b.id),
        routingIds: source.routings
            .filter((r) => r.areaId !== null && areas.has(r.areaId) && stations.has(r.stationId))
            .map((r) => r.id),
        merge,
        suggestedStaffIds,
        suggestedDeviceIds,
        blockers
    };
}

/**
 * Where a person or a device that moved works after the move: only in the
 * areas that moved with them (none left: everywhere in the new venue). A
 * device keeps its station when the station moved too.
 */
export function movedAreas(areaIds: readonly string[], plan: Pick<MovePlan, "areaIds">): string[] {
    return areaIds.filter((a) => plan.areaIds.includes(a));
}

/** A stored plan read back (an older or damaged row reads as nothing to undo). */
export function readPlan(raw: unknown): MovePlan | null {
    if (!raw || typeof raw !== "object") return null;
    const plan = raw as Partial<MovePlan>;
    if (
        !Array.isArray(plan.roomIds) ||
        !Array.isArray(plan.areaIds) ||
        !Array.isArray(plan.stationIds)
    )
        return null;
    return {
        tableCount: 0,
        roomAreas: {},
        stationsStaying: [],
        staff: [],
        devices: [],
        bookingIds: [],
        routingIds: [],
        merge: false,
        suggestedStaffIds: [],
        suggestedDeviceIds: [],
        blockers: [],
        ...plan
    } as MovePlan;
}

// ---------------------------------------------------------------- inputs

const prefix = z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{1,4}$/);

/** The venue a move makes: its name and what its tickets say it is. */
export const newVenueFields = z.object({
    name: z.string().trim().min(1).max(80),
    businessName: z.string().trim().max(120).default(""),
    taxId: z.string().trim().toUpperCase().max(20).default(""),
    address: z.string().trim().max(200).default(""),
    ticketPrefix: prefix,
    invoicePrefix: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z0-9]{1,3}$/),
    /** Start with the prices this venue sells at (its own over the menu's); off: the menu's prices. */
    copyPrices: z.boolean().default(true)
});
export type NewVenueFields = z.infer<typeof newVenueFields>;

const target = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("new"), venue: newVenueFields }),
    z.object({ kind: z.literal("existing"), venueId: id })
]);

export const movePreviewInput = z.object({
    venueId: id,
    roomIds: z.array(id).min(1).max(50),
    target,
    staffIds: z.array(id).max(500).nullable().default(null),
    deviceIds: z.array(id).max(500).nullable().default(null)
});
export type MovePreviewInput = z.infer<typeof movePreviewInput>;

/** The same, with the id the screen made for the move (a retried move runs once). */
export const moveInput = movePreviewInput.extend({ id });
export type MoveInput = z.infer<typeof moveInput>;

export const undoMoveInput = z.object({ venueId: id, moveId: id });
export type UndoMoveInput = z.infer<typeof undoMoveInput>;

export const movesInput = z.object({ venueId: id });

/** A venue archived or brought back. */
export const archiveInput = z.object({ venueId: id });
