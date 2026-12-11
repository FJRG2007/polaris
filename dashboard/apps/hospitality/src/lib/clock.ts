/**
 * The staff time clock (registro de jornada): clocking in and out and breaks
 * from any linked device or the dashboard, the month per person and per venue,
 * and a manager's corrections.
 *
 * - A person with a PIN clocks with it (or with their NFC tag); one without
 *   taps their name. Wrong PINs are counted with every other PIN guess of the
 *   same device (`checkStaffPin`).
 * - A clocking carries the id the device made: sent twice (a replay from the
 *   offline queue, a double tap) it is stored once. One kept offline counts at
 *   the device's time, with the time it reached the server beside it; if its
 *   PIN was lost with the tab it is stored unverified and shown to managers.
 * - Nothing is ever changed or deleted (the database refuses it for four
 *   years): a correction is an amendment with its reason and author, and the
 *   audit trail names it too. A person removed from the staff keeps their
 *   records, which are not tied to the staff row.
 * - A linked device only reaches its own venue.
 *
 * Server-only.
 */

import { worksAt } from "../model/staff-venues";
import { createHash } from "node:crypto";
import { prisma, type Prisma } from "@polaris/db";
import { HospitalityRefusal } from "./outcome";
import { checkStaffPin } from "./staff";
import { publishHospitalityChange } from "./live";
import { audit, ownVenue, type Actor } from "./audit";
import { openVenueShelf, venueShelfWhere } from "./shelf";
import { venueZone } from "../model/availability";
import { readStaffMode, type StaffMode } from "../model/staff-mode";
import {
    AMEND_ACTIONS,
    DEFAULT_WEEKLY_MINUTES,
    MISSING_AFTER_MS,
    clockedAt,
    effectiveEvents,
    monthWindow,
    nextState,
    readClockKind,
    stateAt,
    tagKind,
    workSpans,
    workerMonth,
    type AmendAction,
    type AmendmentRow,
    type ClockEventRow,
    type ClockKind,
    type ClockState,
    type WorkerMonth
} from "../model/clock";
import type { AmendInput, BindTagInput, ClockHoursInput, ClockInput, ClockTagInput, MyClockInput } from "../model/clock-schemas";
import type { HospitalityKey } from "../../messages";

/** The people a clock shows; a venue has far fewer. */
const STAFF_CAP = 200;
/** Clockings one month's report reads: 200 people clocking four times a day for five weeks. */
const MONTH_EVENT_CAP = 40_000;
/** How far back the clock looks for where each person stands. */
const BOARD_BACK_MS = MISSING_AFTER_MS + 8 * 3_600_000;
/** A correction may not put a clocking in the future. */
const FUTURE_SLACK_MS = 5 * 60_000;

export interface ClockVenue {
    readonly id: string;
    readonly name: string;
    readonly businessName: string;
    readonly taxId: string;
    readonly zone: string;
    readonly weeklyMinutes: number;
    /** How shared devices pick who is serving: whether a PIN is required when a person is added. */
    readonly staffMode: StaffMode;
}

const VENUE_SELECT = { id: true, name: true, businessName: true, taxId: true, country: true, timeZone: true, clockWeeklyMinutes: true, staffMode: true } as const;

/** The venue whoever is acting may clock at: a device's own, or the one asked for (else the first). */
export async function clockVenue(actor: Actor, venueId: string | null, readerZone?: string | null): Promise<ClockVenue | null> {
    const wanted = actor.device ? (actor.venueId ?? null) : venueId;
    // A person clocks only at a venue of the open workspace; a device's shelf is its own venue.
    const shelf = venueShelfWhere(await openVenueShelf(actor));
    const own = wanted ? await prisma.hospitalityVenue.findFirst({ where: { id: wanted, ...shelf }, select: VENUE_SELECT }) : null;
    const row = own ?? (actor.device ? null : await prisma.hospitalityVenue.findFirst({ where: { archivedAt: null, ...shelf }, select: VENUE_SELECT, orderBy: [{ position: "asc" }, { createdAt: "asc" }] }));
    if (!row) return null;
    ownVenue(actor, row.id);
    return {
        id: row.id,
        name: row.name,
        businessName: row.businessName,
        taxId: row.taxId,
        zone: venueZone(row, readerZone),
        weeklyMinutes: row.clockWeeklyMinutes ?? DEFAULT_WEEKLY_MINUTES,
        staffMode: readStaffMode(row.staffMode)
    };
}

async function venueOrRefuse(actor: Actor, venueId: string | null): Promise<ClockVenue> {
    const venue = await clockVenue(actor, venueId);
    if (!venue) throw new HospitalityRefusal("clock.noVenue");
    return venue;
}

/** Only a hash of a tag's serial is kept, salted with the venue. */
export function tagHash(venueId: string, serial: string): string {
    return createHash("sha256").update(`${venueId}:${serial.toLowerCase().replace(/[^0-9a-f]/g, "")}`).digest("hex");
}

type EventRecord = { id: string; staffId: string; kind: string; at: Date; verified: boolean };
type AmendmentRecord = { id: string; staffId: string; action: string; targetId: string | null; kind: string | null; at: Date | null; createdAt: Date };

function eventRows(rows: readonly EventRecord[]): ClockEventRow[] {
    return rows.flatMap((r) => {
        const kind = readClockKind(r.kind);
        return kind ? [{ id: r.id, staffId: r.staffId, kind, at: r.at.getTime(), verified: r.verified }] : [];
    });
}

function actionOf(raw: string): AmendAction | null {
    return AMEND_ACTIONS.find((a) => a === raw) ?? null;
}

function amendmentRows(rows: readonly AmendmentRecord[]): AmendmentRow[] {
    return rows.flatMap((r) => {
        const action = actionOf(r.action);
        if (!action) return [];
        return [{ id: r.id, staffId: r.staffId, action, targetId: r.targetId, kind: readClockKind(r.kind), at: r.at?.getTime() ?? null, createdAt: r.createdAt.getTime() }];
    });
}

const EVENT_SELECT = { id: true, staffId: true, kind: true, at: true, verified: true } as const;
const AMEND_SELECT = { id: true, staffId: true, action: true, targetId: true, kind: true, at: true, createdAt: true } as const;

/** Clockings and corrections of a venue (or one person) whose time falls in `[from, to)`. */
async function readWindow(db: Prisma.TransactionClient | typeof prisma, venueId: string, from: Date, to: Date, staffId?: string, cap = MONTH_EVENT_CAP) {
    const who = staffId ? { staffId } : {};
    const [events, amendments] = await Promise.all([
        db.hospitalityClockEvent.findMany({ where: { venueId, ...who, at: { gte: from, lt: to } }, select: EVENT_SELECT, orderBy: { at: "asc" }, take: cap }),
        db.hospitalityClockAmendment.findMany({ where: { venueId, ...who, at: { gte: from, lt: to } }, select: AMEND_SELECT, orderBy: { createdAt: "asc" }, take: cap })
    ]);
    return effectiveEvents(eventRows(events), amendmentRows(amendments));
}

export interface ClockPerson {
    readonly id: string;
    readonly name: string;
    readonly color: string;
    readonly role: string;
    readonly hasPin: boolean;
    readonly hasTag: boolean;
    readonly state: ClockState;
    /** When the state began, ISO; null when off. */
    readonly since: string | null;
    readonly spanStart: string | null;
    /** Their last working day was never closed: a manager closes it. */
    readonly forgot: boolean;
}

export interface ClockBoard {
    readonly venueId: string | null;
    readonly people: ClockPerson[];
}

/** Everyone at the venue and where they stand now: who is on shift, on a break or off. */
export async function readClockBoard(actor: Actor, venueId: string | null, now = Date.now()): Promise<ClockBoard> {
    const venue = await clockVenue(actor, venueId);
    if (!venue) return { venueId: null, people: [] };
    const [staff, tags, events] = await Promise.all([
        prisma.hospitalityStaff.findMany({
            where: { ...worksAt(venue.id), active: true },
            orderBy: { name: "asc" },
            select: { id: true, name: true, color: true, role: true, pinHash: true },
            take: STAFF_CAP
        }),
        prisma.hospitalityClockTag.findMany({ where: { venueId: venue.id }, select: { staffId: true }, take: 1000 }),
        readWindow(prisma, venue.id, new Date(now - BOARD_BACK_MS), new Date(now + FUTURE_SLACK_MS), undefined, 10_000)
    ]);
    const tagged = new Set(tags.map((t) => t.staffId));
    const people = staff.map((s): ClockPerson => {
        const standing = stateAt(events.filter((e) => e.staffId === s.id), now);
        return {
            id: s.id,
            name: s.name,
            color: s.color,
            role: s.role,
            hasPin: s.pinHash !== null,
            hasTag: tagged.has(s.id),
            state: standing.state,
            since: standing.since === null ? null : new Date(standing.since).toISOString(),
            spanStart: standing.spanStart === null ? null : new Date(standing.spanStart).toISOString(),
            forgot: standing.stale
        };
    });
    return { venueId: venue.id, people };
}

export interface ClockDone {
    readonly id: string;
    readonly staffId: string;
    readonly name: string;
    readonly kind: ClockKind;
    readonly at: string;
    readonly verified: boolean;
    /** It had already been stored: nothing changed. */
    readonly replayed: boolean;
}

type Person = { id: string; name: string; pinHash: string | null };
type Credential = { method: "pin" | "nfc" | "tap" | "offline"; verified: boolean };

/** What clocking from where the person stands refuses with. */
function refusalFor(state: ClockState, kind: ClockKind): HospitalityKey {
    if (kind === "in") return "clock.refused.alreadyIn";
    if (state === "off") return "clock.refused.notIn";
    if (kind === "breakStart") return "clock.refused.onBreak";
    return "clock.refused.notOnBreak";
}

/**
 * The person's PIN when they have one. Only a clocking that waited in a
 * device's queue may arrive without it (the tab that held it was closed): it is
 * kept, marked unverified, rather than losing the record.
 */
async function credentialOf(actor: Actor, venueId: string, person: Person, pin: string | undefined, queued: boolean): Promise<Credential> {
    if (!person.pinHash) return { method: "tap", verified: true };
    if (pin) {
        await checkStaffPin(actor, venueId, person.pinHash, pin);
        return { method: "pin", verified: true };
    }
    if (queued) return { method: "offline", verified: false };
    throw new HospitalityRefusal("clock.pinNeeded", { name: person.name });
}

function doneOf(row: { id: string; staffId: string; staffName: string; kind: string; at: Date; verified: boolean }, replayed: boolean): ClockDone {
    return { id: row.id, staffId: row.staffId, name: row.staffName, kind: readClockKind(row.kind) ?? "in", at: row.at.toISOString(), verified: row.verified, replayed };
}

/** The same id stored before: answered as it was, at its own venue only. */
async function stored(id: string, venueId: string): Promise<ClockDone | null> {
    const seen = await prisma.hospitalityClockEvent.findUnique({ where: { id } });
    if (!seen) return null;
    if (seen.venueId !== venueId) throw new HospitalityRefusal("orders.gone");
    return doneOf(seen, true);
}

/**
 * Stores one clocking, if it is allowed from where the person stood at its
 * time. One person's clockings are taken one at a time, so two devices
 * clocking the same person in the same second cannot both clock them in.
 */
async function record(
    venue: ClockVenue,
    person: Person,
    wanted: ClockKind | ((state: ClockState) => ClockKind),
    credential: Credential,
    input: { id: string; deviceAt?: number; offlineAt?: number },
    actor: Actor,
    now: number
): Promise<ClockDone> {
    const { at, deviceAt } = clockedAt(now, input.deviceAt, input.offlineAt);
    const made = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${person.id}, 0))`;
        const events = await readWindow(tx, venue.id, new Date(at - BOARD_BACK_MS), new Date(at + 1), person.id, 1000);
        const standing = stateAt(events, at);
        const kind = typeof wanted === "function" ? wanted(standing.state) : wanted;
        if (nextState(standing.state, kind) === null) throw new HospitalityRefusal(refusalFor(standing.state, kind), { name: person.name });
        return tx.hospitalityClockEvent.create({
            data: {
                id: input.id,
                venueId: venue.id,
                staffId: person.id,
                staffName: person.name,
                kind,
                at: new Date(at),
                deviceAt: deviceAt === null ? null : new Date(deviceAt),
                receivedAt: new Date(now),
                method: credential.method,
                verified: credential.verified,
                deviceId: actor.device ? actor.id : null,
                actorName: actor.name,
                actorKind: actor.device ? "device" : "user"
            }
        });
    });
    publishHospitalityChange({ venueId: venue.id, actorId: actor.id, topic: "clock" });
    return doneOf(made, false);
}

async function activePerson(venueId: string, staffId: string): Promise<Person> {
    const person = await prisma.hospitalityStaff.findFirst({ where: { id: staffId, ...worksAt(venueId), active: true }, select: { id: true, name: true, pinHash: true } });
    if (!person) throw new HospitalityRefusal("staff.gone");
    return person;
}

/** Clock in, out, or a break, for a person picked on the screen. */
export async function clock(input: ClockInput, actor: Actor, now = Date.now()): Promise<ClockDone> {
    const venue = await venueOrRefuse(actor, input.venueId);
    const seen = await stored(input.id, venue.id);
    if (seen) return seen;
    const person = await activePerson(venue.id, input.staffId);
    const credential = await credentialOf(actor, venue.id, person, input.pin, input.offlineAt !== undefined);
    return record(venue, person, input.kind, credential, input, actor, now);
}

/** A tag held to the device: its person clocks in, back from a break, or out. */
export async function clockByTag(input: ClockTagInput, actor: Actor, now = Date.now()): Promise<ClockDone> {
    const venue = await venueOrRefuse(actor, input.venueId);
    const seen = await stored(input.id, venue.id);
    if (seen) return seen;
    const tag = await prisma.hospitalityClockTag.findUnique({ where: { venueId_hash: { venueId: venue.id, hash: tagHash(venue.id, input.serial) } }, select: { staffId: true } });
    if (!tag) throw new HospitalityRefusal("clock.unknownTag");
    const person = await activePerson(venue.id, tag.staffId);
    return record(venue, person, tagKind, { method: "nfc", verified: true }, input, actor, now);
}

/** A person links a tag to themselves, with their PIN when they have one. One tag, one person. */
export async function bindTag(input: BindTagInput, actor: Actor): Promise<{ name: string }> {
    const venue = await venueOrRefuse(actor, input.venueId);
    const person = await activePerson(venue.id, input.staffId);
    if (person.pinHash) await checkStaffPin(actor, venue.id, person.pinHash, input.pin);
    const hash = tagHash(venue.id, input.serial);
    const taken = await prisma.hospitalityClockTag.findUnique({ where: { venueId_hash: { venueId: venue.id, hash } }, select: { staffId: true } });
    if (taken && taken.staffId !== person.id) throw new HospitalityRefusal("clock.tagTaken");
    if (taken) return { name: person.name };
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityClockTag.create({ data: { venueId: venue.id, staffId: person.id, hash } });
        await audit(tx, actor, { venueId: venue.id, subjectId: person.id, kind: "clock.tag", payload: { name: person.name } });
    });
    publishHospitalityChange({ venueId: venue.id, actorId: actor.id, topic: "clock" });
    return { name: person.name };
}

/** A manager takes a person's tags away (lost, or handed to someone else). */
export async function removeTags(venueId: string, staffId: string, actor: Actor): Promise<void> {
    await prisma.$transaction(async (tx) => {
        const done = await tx.hospitalityClockTag.deleteMany({ where: { venueId, staffId } });
        if (done.count > 0) await audit(tx, actor, { venueId, subjectId: staffId, kind: "clock.untag" });
    });
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "clock" });
}

export interface AmendmentView {
    readonly id: string;
    readonly staffId: string;
    readonly name: string;
    readonly action: AmendAction;
    readonly kind: ClockKind | null;
    readonly at: string | null;
    readonly reason: string;
    readonly authorName: string;
    readonly createdAt: string;
}

export interface ClockReport {
    readonly venue: ClockVenue;
    readonly month: string;
    readonly workers: WorkerMonth[];
    readonly amendments: AmendmentView[];
    /** The people a manager may set hours for, removed ones included when they have records. */
    readonly staff: ReadonlyArray<{ id: string; name: string; weeklyMinutes: number | null; hasTag: boolean; active: boolean }>;
}

/** A month at a venue (or of one person), as of `now`. */
export async function monthReport(venue: ClockVenue, month: string, staffId?: string, now = Date.now()): Promise<ClockReport> {
    const window = monthWindow(month, venue.zone);
    const who = staffId ? { staffId } : {};
    const [events, amendments, rawAmendments] = await Promise.all([
        prisma.hospitalityClockEvent.findMany({ where: { venueId: venue.id, ...who, at: { gte: window.from, lt: window.to } }, select: { ...EVENT_SELECT, staffName: true }, orderBy: { at: "asc" }, take: MONTH_EVENT_CAP }),
        prisma.hospitalityClockAmendment.findMany({ where: { venueId: venue.id, ...who, at: { gte: window.from, lt: window.to } }, select: AMEND_SELECT, orderBy: { createdAt: "asc" }, take: MONTH_EVENT_CAP }),
        prisma.hospitalityClockAmendment.findMany({
            where: { venueId: venue.id, ...who, at: { gte: window.start, lt: window.end } },
            select: { ...AMEND_SELECT, reason: true, authorName: true },
            orderBy: { createdAt: "asc" },
            take: 2000
        })
    ]);
    const effective = effectiveEvents(eventRows(events), amendmentRows(amendments));
    const ids = [...new Set(effective.map((e) => e.staffId))];
    const staff = await prisma.hospitalityStaff.findMany({
        where: { AND: [worksAt(venue.id), staffId ? { id: staffId } : { OR: [{ active: true }, { id: { in: ids } }] }] },
        select: { id: true, name: true, weeklyMinutes: true, active: true },
        orderBy: { name: "asc" },
        take: STAFF_CAP + ids.length
    });
    const tags = await prisma.hospitalityClockTag.findMany({ where: { venueId: venue.id, ...who }, select: { staffId: true }, take: 1000 });
    const named = new Map(staff.map((s) => [s.id, s]));
    const lastName = new Map(events.map((e) => [e.staffId, e.staffName]));
    const nameOf = (id: string) => named.get(id)?.name ?? lastName.get(id) ?? "";
    const workers = ids
        .map((id) =>
            workerMonth({
                staffId: id,
                name: nameOf(id),
                month,
                zone: venue.zone,
                weeklyMinutes: named.get(id)?.weeklyMinutes ?? venue.weeklyMinutes,
                spans: workSpans(effective.filter((e) => e.staffId === id), now)
            })
        )
        .filter((w) => w.days.length > 0 || w.weeks.some((x) => x.workedMs > 0))
        .sort((a, b) => a.name.localeCompare(b.name));
    const tagged = new Set(tags.map((t) => t.staffId));
    return {
        venue,
        month,
        workers,
        amendments: rawAmendments.map((a) => ({
            id: a.id,
            staffId: a.staffId,
            name: nameOf(a.staffId),
            action: actionOf(a.action) ?? "add",
            kind: readClockKind(a.kind),
            at: a.at?.toISOString() ?? null,
            reason: a.reason,
            authorName: a.authorName,
            createdAt: a.createdAt.toISOString()
        })),
        staff: staff.map((s) => ({ id: s.id, name: s.name, weeklyMinutes: s.weeklyMinutes, hasTag: tagged.has(s.id), active: s.active }))
    };
}

/** A person's own month, read on a shared device after their PIN. A person without one has none to read with. */
export async function readMyClock(input: MyClockInput, actor: Actor, now = Date.now()): Promise<WorkerMonth> {
    const venue = await venueOrRefuse(actor, input.venueId);
    const person = await activePerson(venue.id, input.staffId);
    if (!person.pinHash) throw new HospitalityRefusal("clock.pinToRead", { name: person.name });
    await checkStaffPin(actor, venue.id, person.pinHash, input.pin);
    const report = await monthReport(venue, input.month, person.id, now);
    return (
        report.workers[0] ??
        workerMonth({ staffId: person.id, name: person.name, month: input.month, zone: venue.zone, weeklyMinutes: report.staff[0]?.weeklyMinutes ?? venue.weeklyMinutes, spans: [] })
    );
}

/**
 * A manager's correction: a clocking moved or voided, or one added (a
 * forgotten clock-out closed). The clocking itself never changes; the
 * amendment is stored beside it with the reason and who made it, and the
 * audit trail says so too.
 */
export async function amend(input: AmendInput, actor: Actor, now = Date.now()): Promise<{ id: string }> {
    const venue = await prisma.hospitalityVenue.findUnique({ where: { id: input.venueId }, select: { id: true } });
    if (!venue) throw new HospitalityRefusal("clock.noVenue");
    // A removed person's records can still be corrected.
    const person = await prisma.hospitalityStaff.findFirst({ where: { id: input.staffId, ...worksAt(venue.id) }, select: { id: true, name: true } });
    if (!person) throw new HospitalityRefusal("staff.gone");
    const at = input.at === undefined ? null : Date.parse(input.at);
    if (at !== null && at > now + FUTURE_SLACK_MS) throw new HospitalityRefusal("clock.future");
    let when = at;
    if (input.action !== "add") {
        const target =
            (await prisma.hospitalityClockEvent.findFirst({ where: { id: input.targetId, venueId: venue.id, staffId: person.id }, select: { at: true } })) ??
            (await prisma.hospitalityClockAmendment.findFirst({ where: { id: input.targetId, venueId: venue.id, staffId: person.id, action: "add" }, select: { at: true } }));
        if (!target) throw new HospitalityRefusal("clock.gone");
        // A void is filed at the time of what it takes away, so a month that shows the clocking reads the void too.
        if (input.action === "void") when = target.at?.getTime() ?? null;
    }
    const made = await prisma.$transaction(async (tx) => {
        const row = await tx.hospitalityClockAmendment.create({
            data: {
                venueId: venue.id,
                staffId: person.id,
                action: input.action,
                targetId: input.action === "add" ? null : (input.targetId ?? null),
                kind: input.action === "add" ? (input.kind ?? null) : null,
                at: when === null ? null : new Date(when),
                reason: input.reason,
                authorId: actor.device ? null : actor.id,
                authorName: actor.name
            },
            select: { id: true }
        });
        await audit(tx, actor, {
            venueId: venue.id,
            subjectId: person.id,
            kind: "clock.amend",
            payload: { amendment: row.id, action: input.action, targetId: input.targetId ?? null, kind: input.kind ?? null, at: input.at ?? null, reason: input.reason, name: person.name }
        });
        return row;
    });
    publishHospitalityChange({ venueId: venue.id, actorId: actor.id, topic: "clock" });
    return made;
}

/** Weekly hours overtime is counted against: the venue's (null: 40) or one person's (null: the venue's). */
export async function setWeeklyHours(input: ClockHoursInput, actor: Actor): Promise<void> {
    await prisma.$transaction(async (tx) => {
        if (input.staffId) {
            const done = await tx.hospitalityStaff.updateMany({ where: { id: input.staffId, venueId: input.venueId }, data: { weeklyMinutes: input.minutes } });
            if (done.count === 0) throw new HospitalityRefusal("staff.gone");
        } else {
            const done = await tx.hospitalityVenue.updateMany({ where: { id: input.venueId }, data: { clockWeeklyMinutes: input.minutes } });
            if (done.count === 0) throw new HospitalityRefusal("clock.noVenue");
        }
        await audit(tx, actor, { venueId: input.venueId, subjectId: input.staffId ?? null, kind: "clock.hours", payload: { minutes: input.minutes } });
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "clock" });
}
