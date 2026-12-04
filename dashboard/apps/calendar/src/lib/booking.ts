/**
 * Booking pages (Nextcloud's appointments, Google's appointment schedules): a
 * page with an address where people outside Polaris pick a time with somebody.
 *
 * A visitor never sees the owner's calendars. They are offered slots - the
 * page's weekly hours and date overrides, less minimum notice, horizon, per-day
 * cap, buffers, the busy time of the booking calendar and the conflict
 * calendars, and the other bookings - and a slot they pick is held for them
 * until they confirm their address from the email this sends. A hold nobody
 * confirms lets go of its slot after fifteen minutes and is dropped by
 * `sweepStaleBookings`; one visitor keeps at most three open on a page.
 *
 * Confirming checks the slot again (somebody may have taken it since), then
 * writes the event into the booking calendar through `writeItem` with the
 * visitor as its attendee - so the ordinary invitation path mails them the
 * event - and tells the owner. The visitor's manage link cancels or moves it.
 *
 * Once written, the booking follows its event (`followEvent`): deleted,
 * canceled or declined by the owner, the booking is canceled and the visitor
 * told; moved, the booking moves with it.
 *
 * Server-only.
 */

import "./share-subjects";
import * as engine from "../engine";
import { prisma } from "@polaris/db";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { host } from "@polaris/app-host";
import { calendarBusy } from "./freebusy";
import { CalendarRefusal } from "./errors";
import { isKnownZone } from "./schemas";
import type { SessionUser } from "./access";
import type { ObjectChange } from "./effects";
import { isLocale } from "@polaris/core";
import { readInstanceSettings } from "./instance-settings";
import { calendarT, calendarTFor, calendarTIn, localeOf, visitorFallbackLocale } from "./i18n";
import { callerAddress, newLinkToken, throttle } from "./scheduling-guard";
import { durationsOf, fillTemplate, pickHost, redirectWithDetails } from "./booking-links";
import { itemOf, trashObject, writeItem, type StoredObject } from "./objects";
import { requireCalendar, requireWritableCalendar, reachOf, reaches } from "./access";
import type { z } from "zod";
import {
    answersSchemaFor,
    bookingRequestSchema,
    questionSchema,
    readRules,
    slugSchema,
    type BookingPageInput,
    type BookingQuestion,
    type BookingRequest,
    type BookingRules
} from "./scheduling-schemas";
import type {
    BookingPageView,
    BookingView,
    ManagedBooking,
    PublicBookingPage,
    SlotView,
    BookingLinkView
} from "./scheduling-wire";

const HOUR = 3_600_000;
const DAY = 86_400_000;

/** How long an unconfirmed booking holds its slot. */
export const HOLD_MS = 15 * 60_000;

/** Unconfirmed holds one visitor - by address, and by email - may keep open on
 *  one page at once. */
export const MAX_OPEN_HOLDS = 3;

/** Pages one person may keep. */
const MAX_PAGES = 50;

/** The widest window the public page asks slots for at once. */
export const MAX_SLOT_WINDOW_DAYS = 42;

/** Where a visitor's own note is kept among the answers: a key no question id
 *  can be (they are lowercase letters and digits). */
const NOTE_KEY = "_note";

const OBJECT_COLUMNS = {
    id: true,
    calendarId: true,
    uid: true,
    component: true,
    ics: true,
    href: true,
    etag: true,
    updatedAt: true,
    deletedAt: true
} as const;

type PageRow = Awaited<ReturnType<typeof prisma.calendarBookingPage.findUniqueOrThrow>>;

const CLOSED: engine.Availability = {
    weekly: { "0": [], "1": [], "2": [], "3": [], "4": [], "5": [], "6": [] },
    overrides: {}
};

function readAvailability(raw: string): engine.Availability {
    try {
        const parsed = engine.availabilitySchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : CLOSED;
    } catch {
        return CLOSED;
    }
}

function readQuestions(raw: string): BookingQuestion[] {
    try {
        const list = JSON.parse(raw) as unknown;
        if (!Array.isArray(list)) return [];
        return list.flatMap((entry) => {
            const parsed = questionSchema.safeParse(entry);
            return parsed.success ? [parsed.data] : [];
        });
    } catch {
        return [];
    }
}

function readIds(raw: string): string[] {
    try {
        const list = JSON.parse(raw) as unknown;
        return Array.isArray(list)
            ? list.filter((entry): entry is string => typeof entry === "string")
            : [];
    } catch {
        return [];
    }
}

function readAnswers(raw: string): Record<string, string> {
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== "object") return {};
        return Object.fromEntries(
            Object.entries(parsed).filter(
                (entry): entry is [string, string] => typeof entry[1] === "string"
            )
        );
    } catch {
        return {};
    }
}

function pageView(row: PageRow, upcoming: number): BookingPageView {
    return {
        id: row.id,
        slug: row.slug,
        title: row.title,
        description: row.description,
        location: row.location,
        visibility: row.visibility === "public" ? "public" : "link",
        calendarId: row.calendarId,
        conflictIds: readIds(row.conflictIds),
        durationMinutes: row.durationMinutes,
        slotMinutes: row.slotMinutes,
        bufferBefore: row.bufferBefore,
        bufferAfter: row.bufferAfter,
        noticeMinutes: row.noticeMinutes,
        maxPerDay: row.maxPerDay,
        horizonDays: row.horizonDays,
        timezone: row.timezone,
        availability: readAvailability(row.availability),
        questions: readQuestions(row.questions),
        meetingLink: row.meetingLink,
        enabled: row.enabled,
        rules: readRules(row.rules),
        hasAccessCode: Boolean(row.accessCodeHash),
        updatedAt: row.updatedAt.toISOString(),
        upcoming
    };
}

/** The local dates a page takes bookings between, from its rules: a fixed
 *  range, or none (the horizon, or nothing, bounds it). */
function dateBounds(rules: BookingRules): { firstDate: string | null; lastDate: string | null } {
    return rules.dateRange.kind === "range"
        ? { firstDate: rules.dateRange.from, lastDate: rules.dateRange.to }
        : { firstDate: null, lastDate: null };
}

/** How many days ahead a page offers: its rolling horizon, or - for a fixed
 *  range or no end - as far as a visitor can page (the range still bounds it). */
function horizonOf(row: Pick<PageRow, "horizonDays">, rules: BookingRules): number {
    return rules.dateRange.kind === "rolling" ? row.horizonDays : 3650;
}

/** The owner's photo for a page anybody may open: only when their privacy
 *  settings show it to people who are not signed in. A host that cannot say
 *  (an older dashboard) shows initials. */
async function publicAvatar(ownerId: string): Promise<string | null> {
    try {
        return await host.calendarHost.publicAvatar(ownerId);
    } catch {
        return null;
    }
}

/** A page as a visitor sees it. Behind an access code that was not given,
 *  only its title, length and host: the description and the questions wait. */
async function publicView(
    row: PageRow,
    unlocked = false,
    once: PublicBookingPage["once"] = null
): Promise<PublicBookingPage> {
    const [[owner], avatar] = await Promise.all([
        host.calendarHost.peopleByIds([row.ownerId]),
        publicAvatar(row.ownerId)
    ]);
    const rules = readRules(row.rules);
    const locked = Boolean(row.accessCodeHash) && !unlocked && once !== "open";
    return {
        ...(await visitorRules(row, rules)),
        once,
        slug: row.slug,
        title: row.title,
        description: locked ? "" : row.description,
        location: locked ? "" : row.location,
        durationMinutes: row.durationMinutes,
        timezone: row.timezone,
        horizonDays: horizonOf(row, rules),
        ...dateBounds(rules),
        questions: locked ? [] : readQuestions(row.questions),
        ownerName: owner?.name ?? "",
        ownerAvatar: avatar,
        locked,
        requiresApproval: rules.requiresApproval,
        seats: rules.seats
    };
}

/** Whether the owner can send a text: through their own SMS sender, on a
 *  dashboard new enough to say. An older one sends none. */
async function textsAvailable(ownerId: string): Promise<boolean> {
    const available = (host.calendarHost as { calendarSmsAvailable?: (id: string) => Promise<boolean> })
        .calendarSmsAvailable;
    if (typeof available !== "function") return false;
    try {
        return await available(ownerId);
    } catch {
        return false;
    }
}

/** Send one text through the owner's SMS sender. False when it did not go. */
async function sendText(ownerId: string, to: string, text: string): Promise<boolean> {
    const send = (
        host.calendarHost as {
            sendCalendarSms?: (id: string, to: string, text: string) => Promise<{ error?: string }>;
        }
    ).sendCalendarSms;
    if (typeof send !== "function") return false;
    try {
        const result = await send(ownerId, to, text);
        if (result.error) console.error("polaris: a booking text was not sent:", result.error);
        return !result.error;
    } catch (caught) {
        console.error("polaris: a booking text was not sent:", caught);
        return false;
    }
}

/** The rules a visitor's screen follows, beyond what every page shows. */
async function visitorRules(row: PageRow, rules: BookingRules) {
    return {
        durations: durationsOf({ durationMinutes: row.durationMinutes, rules }),
        guests: rules.guests.allowed ? rules.guests.max : 0,
        showSeatsLeft: rules.seats > 1 && rules.showSeatsLeft,
        lockTimezone: rules.lockTimezone,
        textReminders:
            rules.textReminders && rules.reminders.length > 0 && (await textsAvailable(row.ownerId))
    };
}

// ---------------------------------------------------------------- the owner's side

async function upcomingCounts(pageIds: readonly string[], now: Date): Promise<Map<string, number>> {
    if (pageIds.length === 0) return new Map();
    const rows = await prisma.calendarBooking.groupBy({
        by: ["pageId"],
        where: { pageId: { in: [...pageIds] }, status: "confirmed", start: { gte: now } },
        _count: { _all: true }
    });
    return new Map(rows.map((row) => [row.pageId, row._count._all]));
}

/** The pages other people share with this reader as a co-host, by level. */
async function coHosted(userId: string): Promise<Map<string, "view" | "edit">> {
    const held = await host.accessGrants.grantedSubjects(userId, "calendar.booking");
    const levels = new Map<string, "view" | "edit">();
    for (const [id, capability] of held) {
        if (capability === "edit" || capability === "view") levels.set(id, capability);
    }
    return levels;
}

export async function listBookingPages(
    user: SessionUser,
    now = new Date()
): Promise<BookingPageView[]> {
    const [rows, shared] = await Promise.all([
        prisma.calendarBookingPage.findMany({
            where: { ownerId: user.id },
            orderBy: { createdAt: "asc" }
        }),
        coHosted(user.id)
    ]);
    const others =
        shared.size === 0
            ? []
            : await prisma.calendarBookingPage.findMany({
                  where: { id: { in: [...shared.keys()] }, ownerId: { not: user.id } },
                  orderBy: { createdAt: "asc" }
              });
    const counts = await upcomingCounts(
        [...rows, ...others].map((row) => row.id),
        now
    );
    return [
        ...rows.map((row) => pageView(row, counts.get(row.id) ?? 0)),
        ...others.map((row) => ({
            ...pageView(row, counts.get(row.id) ?? 0),
            shared: shared.get(row.id)!
        }))
    ];
}

async function ownPage(user: SessionUser, id: string): Promise<PageRow> {
    const row = await prisma.calendarBookingPage.findFirst({ where: { id, ownerId: user.id } });
    if (!row) throw new CalendarRefusal((await calendarT())("bookingPage.notFound"));
    return row;
}

/**
 * A page this person owns, or co-hosts at `need` or above. `shared` is the
 * co-host's level, null for the owner. A page shared at "view" is refused
 * where "edit" is asked for, in the same words as a page that is not there.
 */
async function reachablePage(
    user: SessionUser,
    id: string,
    need: "view" | "edit"
): Promise<{ row: PageRow; shared: "view" | "edit" | null }> {
    const row = await prisma.calendarBookingPage.findUnique({ where: { id } });
    if (row && row.ownerId === user.id) return { row, shared: null };
    const level = row ? (await coHosted(user.id)).get(row.id) : undefined;
    if (!row || !level || (need === "edit" && level !== "edit"))
        throw new CalendarRefusal((await calendarT())("bookingPage.notFound"));
    return { row, shared: level };
}

export async function bookingPage(
    user: SessionUser,
    id: string,
    now = new Date()
): Promise<BookingPageView> {
    const { row, shared } = await reachablePage(user, id, "view");
    const view = {
        ...pageView(row, (await upcomingCounts([row.id], now)).get(row.id) ?? 0),
        hosts: await hostNames(row)
    };
    return shared ? { ...view, shared } : view;
}

/** The hosts a page names, with their names, for its editor. */
async function hostNames(row: PageRow): Promise<{ id: string; name: string }[]> {
    const ids = readRules(row.rules).hosts.userIds;
    if (ids.length === 0) return [];
    const people = await host.calendarHost.peopleByIds(ids);
    return people.map((person) => ({ id: person.id, name: person.name }));
}

/** A readable address for a new page: its title in lowercase ASCII and a short
 *  random tail, so two "Consultation" pages never collide. */
function newSlug(title: string): string {
    const base = title
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40)
        .replace(/-+$/, "");
    const tail = newLinkToken()
        .replace(/[^a-z0-9]/gi, "")
        .toLowerCase()
        .slice(0, 6)
        .padEnd(6, "0");
    const slug = base ? `${base}-${tail}` : `book-${tail}`;
    return slugSchema.safeParse(slug).success ? slug : `book-${tail}`;
}

/** The calendars a page names must be the owner's to use: the booking calendar
 *  writable, each conflict calendar at least readable as busy time. */
async function checkCalendars(user: SessionUser, input: BookingPageInput): Promise<void> {
    await requireWritableCalendar(user.id, input.calendarId);
    for (const id of input.conflictIds) await requireCalendar(user.id, id, "freebusy");
}

function columns(input: BookingPageInput) {
    return {
        title: input.title,
        description: input.description,
        location: input.location,
        visibility: input.visibility,
        calendarId: input.calendarId,
        conflictIds: JSON.stringify([
            ...new Set(input.conflictIds.filter((id) => id !== input.calendarId))
        ]),
        durationMinutes: input.durationMinutes,
        slotMinutes: input.slotMinutes,
        bufferBefore: input.bufferBefore,
        bufferAfter: input.bufferAfter,
        noticeMinutes: input.noticeMinutes,
        maxPerDay: input.maxPerDay,
        horizonDays: input.horizonDays,
        timezone: input.timezone,
        availability: JSON.stringify(input.availability),
        questions: JSON.stringify(input.questions),
        meetingLink: input.meetingLink,
        enabled: input.enabled,
        rules: JSON.stringify(input.rules),
        ...(input.accessCode === undefined
            ? {}
            : { accessCodeHash: input.accessCode ? hashCode(input.accessCode) : "" })
    };
}

/** Whether this person co-hosts the page, at any level. */
async function coHosts(userId: string, pageId: string): Promise<boolean> {
    try {
        return (await coHosted(userId)).has(pageId);
    } catch {
        return false;
    }
}

/** The hosts a page names must each co-host it: being a host shows their busy
 *  time through the slots, which they agreed to by taking the page on. */
async function checkHosts(page: PageRow, rules: BookingRules): Promise<void> {
    if (rules.hosts.mode === "single") return;
    const others = rules.hosts.userIds.filter((id) => id !== page.ownerId);
    for (const id of others) {
        if (await coHosts(id, page.id)) continue;
        const [person] = await host.calendarHost.peopleByIds([id]);
        throw new CalendarRefusal(
            (await calendarT())("bookingPage.hostNotCoHost", { name: person?.name ?? "" })
        );
    }
}

/** The hosts a page books with now: the owner first, then each named host who
 *  still co-hosts it. A host whose share was taken away no longer counts. */
async function activeHosts(page: PageRow, rules: BookingRules): Promise<string[]> {
    if (rules.hosts.mode === "single") return [page.ownerId];
    const others: string[] = [];
    for (const id of rules.hosts.userIds) {
        if (id === page.ownerId || others.includes(id)) continue;
        if (await coHosts(id, page.id)) others.push(id);
    }
    return [page.ownerId, ...others];
}

/** An access code as it is kept: scrypt with a salt of its own. */
function hashCode(code: string): string {
    const salt = randomBytes(16);
    return `scrypt$${salt.toString("base64url")}$${scryptSync(code, salt, 32).toString("base64url")}`;
}

/** Whether a typed code is the page's. A page without one takes any. */
export function codeMatches(stored: string, code: string): boolean {
    if (!stored) return true;
    const [kind, salt, hash] = stored.split("$");
    if (kind !== "scrypt" || !salt || !hash) return false;
    const expected = Buffer.from(hash, "base64url");
    const actual = scryptSync(code.trim(), Buffer.from(salt, "base64url"), expected.length);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Booking pages are an instance-wide switch: while the operator has them off,
 *  nobody makes one or turns one on. */
async function bookingAllowed(): Promise<boolean> {
    return (await readInstanceSettings()).allowBooking;
}

async function requireBookingAllowed(): Promise<void> {
    if (!(await bookingAllowed()))
        throw new CalendarRefusal((await calendarT())("instance.bookingOff"));
}

async function slugFree(slug: string, exceptId: string | null): Promise<void> {
    const taken = await prisma.calendarBookingPage.findUnique({
        where: { slug },
        select: { id: true }
    });
    if (taken && taken.id !== exceptId)
        throw new CalendarRefusal((await calendarT())("bookingPage.slugTaken"));
}

export async function createBookingPage(
    user: SessionUser,
    input: BookingPageInput
): Promise<BookingPageView> {
    await requireBookingAllowed();
    const count = await prisma.calendarBookingPage.count({ where: { ownerId: user.id } });
    if (count >= MAX_PAGES) throw new CalendarRefusal((await calendarT())("bookingPage.tooMany"));
    await checkCalendars(user, input);
    // Hosts are the page's co-hosts, and a page not made yet has none.
    if (input.rules.hosts.mode !== "single")
        throw new CalendarRefusal((await calendarT())("bookingPage.hostsAfterSave"));
    const slug = input.slug ?? newSlug(input.title);
    await slugFree(slug, null);
    const row = await prisma.calendarBookingPage.create({
        data: { ownerId: user.id, slug, ...columns(input) }
    });
    return pageView(row, 0);
}

export async function updateBookingPage(
    user: SessionUser,
    id: string,
    input: BookingPageInput
): Promise<BookingPageView> {
    const { row, shared } = await reachablePage(user, id, "edit");
    if (input.enabled) await requireBookingAllowed();
    // A co-host changes how the page books, never whose calendars it books
    // into: those stay the owner's, as the owner last chose them.
    const settled = shared
        ? { ...input, calendarId: row.calendarId, conflictIds: readIds(row.conflictIds) }
        : input;
    if (!shared) await checkCalendars(user, input);
    await checkHosts(row, input.rules);
    const slug = input.slug ?? row.slug;
    if (slug !== row.slug) await slugFree(slug, row.id);
    const updated = await prisma.calendarBookingPage.update({
        where: { id: row.id },
        data: { slug, ...columns(settled) }
    });
    const view = {
        ...pageView(updated, (await upcomingCounts([row.id], new Date())).get(row.id) ?? 0),
        hosts: await hostNames(updated)
    };
    return shared ? { ...view, shared } : view;
}

/** A copy of a page, switched off until its owner has looked at it. */
export async function duplicateBookingPage(
    user: SessionUser,
    id: string
): Promise<BookingPageView> {
    await requireBookingAllowed();
    const row = await ownPage(user, id);
    const count = await prisma.calendarBookingPage.count({ where: { ownerId: user.id } });
    if (count >= MAX_PAGES) throw new CalendarRefusal((await calendarT())("bookingPage.tooMany"));
    const t = await calendarT();
    const title = t("bookingPage.copyOf", { title: row.title }).slice(0, 120);
    const {
        id: _id,
        slug: _slug,
        createdAt: _created,
        updatedAt: _updated,
        ownerId: _owner,
        title: _title,
        enabled: _enabled,
        ...rest
    } = row;
    const copy = await prisma.calendarBookingPage.create({
        data: { ...rest, ownerId: user.id, title, slug: newSlug(title), enabled: false }
    });
    return pageView(copy, 0);
}

/** Delete a page. Bookings already confirmed stay in the calendar as events. */
export async function deleteBookingPage(user: SessionUser, id: string): Promise<void> {
    const row = await ownPage(user, id);
    await prisma.calendarBookingPage.delete({ where: { id: row.id } });
    // Nobody co-hosts a page that no longer exists.
    await host.accessGrants.dropGrantsFor("calendar.booking", row.id);
}

export async function listBookings(user: SessionUser, pageId: string): Promise<BookingView[]> {
    const { row: page } = await reachablePage(user, pageId, "view");
    const questions = readQuestions(page.questions);
    const rows = await prisma.calendarBooking.findMany({
        where: { pageId: page.id },
        orderBy: { start: "desc" },
        take: 500
    });
    const t = await calendarT();
    const hostIds = [...new Set(rows.flatMap((row) => (row.hostId ? [row.hostId] : [])))];
    const hostNames = new Map(
        (hostIds.length > 0 ? await host.calendarHost.peopleByIds(hostIds) : []).map((person) => [
            person.id,
            person.name
        ])
    );
    return rows.map((row) => {
        const answers = readAnswers(row.answers);
        return {
            id: row.id,
            name: row.name,
            email: row.email,
            start: row.start.toISOString(),
            end: row.end.toISOString(),
            status: viewStatus(row.status),
            timezone: row.timezone,
            answers: [
                ...questions.flatMap((question) =>
                    answers[question.id]
                        ? [{ label: question.label, value: answers[question.id]! }]
                        : []
                ),
                ...(answers[NOTE_KEY]
                    ? [{ label: t("booking.note"), value: answers[NOTE_KEY] }]
                    : [])
            ],
            objectId: row.objectId,
            createdAt: row.createdAt.toISOString(),
            guests: readIds(row.guests),
            hostName: row.hostId ? (hostNames.get(row.hostId) ?? "") : "",
            phone: row.phone
        };
    });
}

function viewStatus(status: string): BookingView["status"] {
    return status === "confirmed" ||
        status === "cancelled" ||
        status === "requested" ||
        status === "declined"
        ? status
        : "pending";
}

// ---------------------------------------------------------------- slots

/** Bookings that hold time: confirmed ones, and holds younger than `HOLD_MS`. */
function holdingWhere(now: Date) {
    return {
        OR: [
            { status: { in: ["confirmed", "requested"] } },
            { status: "pending", createdAt: { gt: new Date(now.getTime() - HOLD_MS) } }
        ]
    };
}

type SlotIgnore = { bookingId?: string; uid?: string; holdsBefore?: Date; noticeFrom?: Date };

/** Who a page books with and when each of them is busy. */
interface Team {
    readonly mode: BookingRules["hosts"]["mode"];
    readonly members: readonly { readonly id: string; readonly busy: engine.BusyInterval[] }[];
}

/** A slot as the server weighs it: the hosts free for it, too. */
type Offered = engine.OfferedSlot & { readonly hosts: readonly string[] };

type Client = Pick<typeof prisma, "calendarBooking" | "calendarBookingPage" | "calendarBookingLink">;

/**
 * The slots a page offers inside a window. `ignore` leaves out one booking and
 * its event - the one being confirmed or moved, which must not block itself;
 * `holdsBefore` counts only holds made before that instant, so of two visitors
 * who raced for one slot the first to ask keeps it; `noticeFrom` counts the
 * minimum notice from that instant rather than from now.
 */
async function slotsFor(
    page: PageRow,
    window: { from: Date; to: Date },
    now: Date,
    ignore: SlotIgnore = {},
    duration = page.durationMinutes
): Promise<Offered[]> {
    const [team, holds] = await Promise.all([
        teamFor(page, window, ignore),
        holdsFor(prisma, page, window, now, ignore)
    ]);
    return slotsAmong(page, window, now, team, holds, duration);
}

/** The busy time of a host other than the owner: the calendars they own. */
async function hostBusy(userId: string, page: PageRow, window: { from: Date; to: Date }, ignore: SlotIgnore) {
    const own = await prisma.calendar.findMany({
        where: { ownerId: userId, trashedAt: null },
        select: { id: true },
        take: 100
    });
    const [person] = await host.calendarHost.peopleByIds([userId]);
    return calendarBusy(
        own.map((calendar) => calendar.id),
        paddedWindow(window),
        {
            selfEmails: person ? [person.email] : [],
            floatingZone: page.timezone,
            ...(ignore.uid ? { skipUid: ignore.uid } : {})
        }
    );
}

/** The page's hosts and their busy time around the window. */
async function teamFor(page: PageRow, window: { from: Date; to: Date }, ignore: SlotIgnore): Promise<Team> {
    const rules = readRules(page.rules);
    const ids = await activeHosts(page, rules);
    const members = await Promise.all(
        ids.map(async (id) => ({
            id,
            busy: id === page.ownerId ? await busyFor(page, window, ignore) : await hostBusy(id, page, window, ignore)
        }))
    );
    return { mode: ids.length > 1 ? rules.hosts.mode : "single", members };
}

function paddedWindow(window: { from: Date; to: Date }): { from: Date; to: Date } {
    return { from: new Date(window.from.getTime() - DAY), to: new Date(window.to.getTime() + DAY) };
}

/** The owner's busy time on the booking calendar and the conflict calendars. */
async function busyFor(page: PageRow, window: { from: Date; to: Date }, ignore: SlotIgnore) {
    const padded = paddedWindow(window);
    const conflictIds = readIds(page.conflictIds);
    const candidates = await prisma.calendar.findMany({
        where: { id: { in: [page.calendarId, ...conflictIds] }, trashedAt: null },
        select: { id: true, ownerId: true, kind: true, trashedAt: true }
    });
    // A calendar the owner no longer reaches says nothing about them any more.
    const reach = await reachOf(page.ownerId, candidates);
    const calendarIds = candidates
        .filter((calendar) => reaches(reach.get(calendar.id) ?? null, "freebusy"))
        .map((calendar) => calendar.id);
    const [owner] = await host.calendarHost.peopleByIds([page.ownerId]);
    return calendarBusy(calendarIds, padded, {
        selfEmails: owner ? [owner.email] : [],
        floatingZone: page.timezone,
        ...(ignore.uid ? { skipUid: ignore.uid } : {})
    });
}

/** The other bookings on the page that hold time around the window. */
async function holdsFor(
    client: Client,
    page: PageRow,
    window: { from: Date; to: Date },
    now: Date,
    ignore: SlotIgnore
) {
    const rules = readRules(page.rules);
    // A weekly or monthly cap counts the bookings of the whole week or month
    // the window touches, not only the ones inside it.
    const reach = rules.maxPerMonth !== null ? 32 * DAY : rules.maxPerWeek !== null ? 8 * DAY : 0;
    const near = paddedWindow(window);
    const padded = {
        from: new Date(near.from.getTime() - reach),
        to: new Date(near.to.getTime() + reach)
    };
    const holding = await client.calendarBooking.findMany({
        where: {
            pageId: page.id,
            start: { lt: padded.to },
            end: { gt: padded.from },
            ...holdingWhere(now),
            ...(ignore.bookingId ? { id: { not: ignore.bookingId } } : {})
        },
        select: { start: true, end: true, status: true, createdAt: true, hostId: true }
    });
    return holding.filter(
        (booking) =>
            booking.status !== "pending" ||
            !ignore.holdsBefore ||
            booking.createdAt < ignore.holdsBefore
    );
}

function slotsAmong(
    page: PageRow,
    window: { from: Date; to: Date },
    now: Date,
    team: Team,
    bookings: Awaited<ReturnType<typeof holdsFor>>,
    duration: number
): Offered[] {
    const rules = readRules(page.rules);
    const input = {
        durationMinutes: duration,
        slotMinutes: page.slotMinutes,
        bufferBefore: page.bufferBefore,
        bufferAfter: page.bufferAfter,
        noticeMinutes: page.noticeMinutes,
        maxPerDay: page.maxPerDay,
        horizonDays: horizonOf(page, rules),
        ...dateBounds(rules),
        excluded: rules.excluded,
        maxPerWeek: rules.maxPerWeek,
        maxPerMonth: rules.maxPerMonth,
        seats: rules.seats,
        timezone: page.timezone,
        availability: readAvailability(page.availability),
        now,
        from: window.from,
        to: window.to
    };
    if (team.mode === "roundRobin") {
        // A booking made before the page had hosts belongs to its owner.
        return engine.roundRobinSlots(
            input,
            team.members.map((member) => ({
                id: member.id,
                busy: member.busy,
                bookings: bookings.filter((booking) => (booking.hostId ?? page.ownerId) === member.id)
            }))
        );
    }
    // One host, or every host at once: a time is offered when all are free.
    const hosts = team.members.map((member) => member.id);
    return engine
        .bookingSlots({ ...input, busy: team.members.flatMap((member) => member.busy), bookings })
        .map((slot) => ({ ...slot, hosts }));
}

/** The calendars among these that are not in the trash: a page whose booking
 *  calendar is there takes no bookings. */
async function liveCalendarIds(ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await prisma.calendar.findMany({
        where: { id: { in: [...new Set(ids)] }, trashedAt: null },
        select: { id: true }
    });
    return new Set(rows.map((row) => row.id));
}

/** Whether a page takes bookings: switched on, its calendar not in the trash,
 *  and booking pages on for the whole instance. */
async function takesBookings(page: PageRow): Promise<boolean> {
    if (!page.enabled) return false;
    const [live, allowed] = await Promise.all([
        liveCalendarIds([page.calendarId]),
        bookingAllowed()
    ]);
    return live.has(page.calendarId) && allowed;
}

/** A single-use link of a page: "open" while it has not booked, "used" once it
 *  has, null when there is no such link on this page. */
async function onceState(pageId: string, token: string | undefined): Promise<"open" | "used" | null> {
    if (!token || !/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
    const link = await prisma.calendarBookingLink.findUnique({
        where: { token },
        select: { pageId: true, usedAt: true }
    });
    if (!link || link.pageId !== pageId) return null;
    return link.usedAt ? "used" : "open";
}

async function openPage(slug: string): Promise<PageRow | null> {
    const parsed = slugSchema.safeParse(slug);
    if (!parsed.success) return null;
    const row = await prisma.calendarBookingPage.findUnique({ where: { slug: parsed.data } });
    return row && (await takesBookings(row)) ? row : null;
}

/** A page as a visitor sees it, or null when there is none or it is off. */
export async function publicBookingPage(
    slug: string,
    once?: string
): Promise<PublicBookingPage | null> {
    const row = await openPage(slug);
    return row ? publicView(row, false, await onceState(row.id, once)) : null;
}

/** Open a page behind an access code. Throttled per address, so the code
 *  cannot be guessed by trying them all. */
export async function unlockBookingPage(slug: string, code: string): Promise<PublicBookingPage> {
    const t = await calendarT();
    await throttle(`calendar.book-code:${await callerAddress()}`, 20, HOUR);
    const row = await openPage(slug);
    if (!row) throw new CalendarRefusal(t("booking.pageGone"));
    if (!codeMatches(row.accessCodeHash, code)) throw new CalendarRefusal(t("booking.wrongCode"));
    return publicView(row, true);
}

/** Whether a manage link belongs to a live booking on this page: its holder
 *  already got past the page's code once, and may pick a new time. */
async function managesPage(pageId: string, manageToken: string): Promise<boolean> {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(manageToken)) return false;
    const found = await prisma.calendarBooking.findUnique({
        where: { manageToken },
        select: { pageId: true, status: true }
    });
    return found?.pageId === pageId && found.status === "confirmed";
}

/** The slots a visitor may pick inside a window. "locked" when the page has an
 *  access code and `code` is not it. */
export async function publicSlotsWithAccess(
    slug: string,
    window: { from: Date; to: Date },
    now = new Date(),
    code = "",
    manageToken = "",
    duration?: number,
    once = ""
): Promise<SlotView[] | null | "locked"> {
    const row = await openPage(slug);
    if (!row) return null;
    const manages = await managesPage(row.id, manageToken);
    if (
        !codeMatches(row.accessCodeHash, code) &&
        (await onceState(row.id, once)) !== "open" &&
        !manages
    )
        return "locked";
    const rules = readRules(row.rules);
    const length = duration ?? row.durationMinutes;
    // A booking being moved keeps its own length, even one the page no longer offers.
    if (!manages && !durationsOf({ durationMinutes: row.durationMinutes, rules }).includes(length))
        return null;
    const show = rules.seats > 1 && rules.showSeatsLeft;
    const slots = await slotsFor(row, window, now, {}, length);
    return slots.map((slot) => ({
        start: slot.start.toISOString(),
        end: slot.end.toISOString(),
        ...(show && slot.seatsLeft !== undefined ? { seatsLeft: slot.seatsLeft } : {})
    }));
}

/** The slots of a page with no access code, or none: what a page behind a
 *  code offers is read through `publicSlotsWithAccess`. */
export async function publicSlots(
    slug: string,
    window: { from: Date; to: Date },
    now = new Date()
): Promise<SlotView[] | null> {
    const found = await publicSlotsWithAccess(slug, window, now);
    return found === "locked" ? null : found;
}

/**
 * Run `write` if the slot starting at `start` is offered, as the given
 * exceptions see it, with every other booking write on the page held back until
 * it is done: two visitors, or a visitor and a move, reaching for one slot at
 * once cannot both get it. Answers null when the slot is not offered.
 */
async function claimSlot<T>(
    page: PageRow,
    start: Date,
    duration: number,
    now: Date,
    ignore: SlotIgnore,
    write: (client: Client, hosts: readonly string[]) => Promise<T>
): Promise<T | null> {
    const window = { from: start, to: new Date(start.getTime() + duration * 60_000) };
    const team = await teamFor(page, window, ignore);
    return prisma.$transaction(async (tx) => {
        // Writing the page's row locks it until the transaction ends.
        const locked = await tx.calendarBookingPage.updateMany({
            where: { id: page.id },
            data: { updatedAt: new Date() }
        });
        if (locked.count === 0) return null;
        const slots = slotsAmong(
            page,
            window,
            ignore.noticeFrom ?? now,
            team,
            await holdsFor(tx, page, window, now, ignore),
            duration
        );
        const slot = slots.find((offered) => offered.start.getTime() === start.getTime());
        if (!slot) return null;
        return write(tx, slot.hosts);
    });
}

// ---------------------------------------------------------------- mail

function whenLine(start: Date, end: Date, zone: string, locale: string): string {
    const day = new Intl.DateTimeFormat(locale, { dateStyle: "full", timeZone: zone }).format(
        start
    );
    const time = new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: zone });
    return `${day}, ${time.format(start)} - ${time.format(end)} (${zone})`;
}

async function mail(to: string, subject: string, lines: readonly string[]): Promise<boolean> {
    const result = await host.calendarHost.sendCalendarEmail({
        to,
        subject,
        text: `${lines.join("\n")}\n`
    });
    if (result.error) console.error("polaris: a booking email was not sent:", result.error);
    return !result.error;
}

// ---------------------------------------------------------------- the visitor's side

/** Who asked for a hold, as the hold keeps it: a hash of the page and the
 *  caller's address. Blank when the address cannot be read, so visitors behind
 *  one unreadable address do not share three holds between them. */
function requesterOf(pageId: string, address: string): string {
    if (address === "unknown") return "";
    return createHash("sha256").update(`${pageId}:${address}`).digest("hex");
}

/** Refuse a new hold when this visitor already keeps `MAX_OPEN_HOLDS` open on
 *  the page, counted by their address and by their email. Expired holds do not
 *  count. Run inside the page's lock, so two requests at once cannot both pass. */
async function refuseExcessHolds(
    client: Client,
    pageId: string,
    requester: string,
    email: string,
    now: Date
): Promise<void> {
    const open = {
        pageId,
        status: "pending",
        createdAt: { gt: new Date(now.getTime() - HOLD_MS) }
    };
    const byRequester = requester
        ? await client.calendarBooking.count({ where: { ...open, requester } })
        : 0;
    const byEmail = await client.calendarBooking.count({ where: { ...open, email } });
    if (byRequester >= MAX_OPEN_HOLDS || byEmail >= MAX_OPEN_HOLDS)
        throw new CalendarRefusal((await calendarT())("booking.tooManyHolds"));
}

/**
 * Hold a slot for a visitor and mail them the link that confirms it. Refused
 * when the slot is no longer offered, the answers do not fit the questions, or
 * this address or this visitor has asked too often.
 */
export async function requestBooking(
    given: z.input<typeof bookingRequestSchema>,
    now = new Date()
): Promise<{ email: string }> {
    // Read again here, so a caller that skipped the action's check still gets
    // every default and normalization the schema gives.
    const input: BookingRequest = bookingRequestSchema.parse(given);
    const t = await calendarT();
    const address = await callerAddress();
    await throttle(`calendar.book:${address}`, 10, HOUR);
    const page = await openPage(input.slug);
    if (!page) throw new CalendarRefusal(t("booking.pageGone"));
    const once = input.once ? await onceState(page.id, input.once) : null;
    if (input.once && once !== "open") throw new CalendarRefusal(t("booking.linkUsed"));
    if (once !== "open" && !codeMatches(page.accessCodeHash, input.code))
        throw new CalendarRefusal(t("booking.wrongCode"));
    await throttle(`calendar.book-email:${input.email}`, 5, HOUR);
    if (!(await bookerAllowed(input.email, address)))
        throw new CalendarRefusal(t("booking.addressRefused"));
    const rules = readRules(page.rules);
    const account = await signedIn();
    const answers = answersSchemaFor(readQuestions(page.questions)).safeParse(input.answers);
    if (!answers.success) throw new CalendarRefusal(t("booking.validation.answerNeeded"));
    const duration = input.durationMinutes ?? page.durationMinutes;
    if (!durationsOf({ durationMinutes: page.durationMinutes, rules }).includes(duration))
        throw new CalendarRefusal(t("booking.durationGone"));
    if (input.guests.length > 0 && (!rules.guests.allowed || input.guests.length > rules.guests.max))
        throw new CalendarRefusal(t("booking.guestsOff"));
    const phone = rules.textReminders ? input.phone : "";
    const link =
        once === "open" && input.once
            ? await prisma.calendarBookingLink.findUnique({
                  where: { token: input.once },
                  select: { id: true }
              })
            : null;
    const start = new Date(input.start);
    const end = new Date(start.getTime() + duration * 60_000);

    // The same visitor asking for the same slot again: send the link again
    // rather than refusing them over their own hold.
    const own = await prisma.calendarBooking.findFirst({
        where: {
            pageId: page.id,
            email: input.email,
            start,
            status: "pending",
            createdAt: { gt: new Date(now.getTime() - HOLD_MS) }
        },
        select: { id: true, confirmToken: true }
    });

    const stored = { ...answers.data, ...(input.note ? { [NOTE_KEY]: input.note } : {}) };
    const locale = await host.i18nRequest.getLocale();
    const requester = requesterOf(page.id, address);
    const booking =
        own ??
        (await claimSlot(page, start, duration, now, {}, async (client, hosts) => {
            await refuseExcessHolds(client, page.id, requester, input.email, now);
            await refuseOverBookerLimit(client, page, rules, input.email, account?.id ?? null, now);
            if (link) {
                // A single-use link books once: a hold already made through it
                // keeps it until that hold is confirmed or lets go.
                const holding = await client.calendarBooking.count({
                    where: { linkId: link.id, ...holdingWhere(now) }
                });
                if (holding > 0) throw new CalendarRefusal(t("booking.linkUsed"));
            }
            const hostId =
                rules.hosts.mode === "roundRobin" && hosts.length > 1
                    ? pickHost(hosts, await hostLoad(client, page.id))
                    : rules.hosts.mode === "roundRobin"
                      ? (hosts[0] ?? null)
                      : null;
            return client.calendarBooking.create({
                data: {
                    pageId: page.id,
                    name: input.name,
                    email: input.email,
                    answers: JSON.stringify(stored),
                    timezone: input.timezone,
                    start,
                    end,
                    confirmToken: newLinkToken(),
                    manageToken: newLinkToken(),
                    requester,
                    locale,
                    userId: account?.id ?? null,
                    guests: JSON.stringify(input.guests),
                    hostId: hostId === page.ownerId ? null : hostId,
                    linkId: link?.id ?? null,
                    phone
                },
                select: { id: true, confirmToken: true }
            });
        }));
    if (!booking) throw new CalendarRefusal(t("booking.slotTaken"));

    const base = await host.domainService.appBaseUrl();
    const sent = await mail(input.email, t("booking.mail.confirmSubject", { title: page.title }), [
        t("booking.mail.confirmIntro", { name: input.name }),
        "",
        page.title,
        whenLine(start, end, input.timezone, locale),
        ...(page.location ? [page.location] : []),
        "",
        t("booking.mail.confirmAction"),
        `${base}/cal/booking/${booking.confirmToken}`,
        "",
        t("booking.mail.confirmExpiry")
    ]);
    if (!sent) {
        if (!own) await prisma.calendarBooking.delete({ where: { id: booking.id } });
        throw new CalendarRefusal(t("booking.mailFailed"));
    }
    return { email: input.email };
}

/** How many bookings each host of a page holds, and when they last got one:
 *  what a round-robin page weighs to take hosts in turn. The owner's are the
 *  ones with no host. Bounded to the latest thousand. */
async function hostLoad(
    client: Client,
    pageId: string
): Promise<Map<string, { count: number; last: number }>> {
    const page = await client.calendarBookingPage.findUnique({
        where: { id: pageId },
        select: { ownerId: true }
    });
    const rows = await client.calendarBooking.findMany({
        where: { pageId, status: { in: ["confirmed", "requested"] } },
        select: { hostId: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: 1000
    });
    const load = new Map<string, { count: number; last: number }>();
    for (const row of rows) {
        const id = row.hostId ?? page?.ownerId ?? "";
        const found = load.get(id) ?? { count: 0, last: 0 };
        load.set(id, {
            count: found.count + 1,
            last: Math.max(found.last, row.createdAt.getTime())
        });
    }
    return load;
}

/** Whether the address a visitor gave, and the address they call from, pass
 *  the instance's reputation checks - the same Dymo checks the other public
 *  forms make. Allowed whenever the check cannot be made. */
async function bookerAllowed(email: string, ip: string): Promise<boolean> {
    try {
        return (
            await host.calendarHost.bookerAllowed(email, ip === "unknown" ? undefined : ip)
        ).allowed;
    } catch {
        return true;
    }
}

/** The Polaris account the visitor is signed in with, if any. */
async function signedIn(): Promise<{ id: string; name: string; email: string } | null> {
    try {
        return await host.calendarHost.signedInPerson();
    } catch {
        return null;
    }
}

/** The start of the period a per-booker limit counts from; null for "ever"
 *  and for "upcoming", which counts by the bookings' own start instead. */
function periodStart(page: PageRow, period: BookingRules["bookerLimit"]["period"], now: Date) {
    const today = engine.localDate(now, page.timezone);
    if (period === "week") return engine.instantAt(engine.weekOf(today), 0, page.timezone);
    if (period === "month") return engine.instantAt(`${today.slice(0, 7)}-01`, 0, page.timezone);
    return null;
}

/** Refuse a booking past the page's limit for one booker, counted by their
 *  address and - when they were signed in - by their account. */
async function refuseOverBookerLimit(
    client: Client,
    page: PageRow,
    rules: BookingRules,
    email: string,
    userId: string | null,
    now: Date
): Promise<void> {
    const { max, period } = rules.bookerLimit;
    if (max === null) return;
    const live = {
        OR: [
            { status: { in: ["confirmed", "requested"] } },
            { status: "pending", createdAt: { gt: new Date(now.getTime() - HOLD_MS) } }
        ]
    };
    const since = periodStart(page, period, now);
    const when =
        period === "upcoming" ? { start: { gt: now } } : since ? { start: { gte: since } } : {};
    const count = await client.calendarBooking.count({
        where: {
            pageId: page.id,
            ...when,
            AND: [live, { OR: [{ email }, ...(userId ? [{ userId }] : [])] }]
        }
    });
    if (count >= max) throw new CalendarRefusal((await calendarT())("booking.bookerLimit"));
}

async function bookingRowByToken(token: string) {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
    const include = { page: true } as const;
    const byConfirm = await prisma.calendarBooking.findUnique({
        where: { confirmToken: token },
        include
    });
    if (byConfirm) return { row: byConfirm, via: "confirm" as const };
    const byManage = await prisma.calendarBooking.findUnique({
        where: { manageToken: token },
        include
    });
    return byManage ? { row: byManage, via: "manage" as const } : null;
}

type BookingRow = NonNullable<Awaited<ReturnType<typeof bookingRowByToken>>>["row"];

function stateOf(row: BookingRow, now: Date): ManagedBooking["state"] {
    if (row.status === "cancelled") return "cancelled";
    if (row.status === "declined") return "declined";
    if (row.status === "requested")
        return row.start.getTime() <= now.getTime() ? "expired" : "requested";
    if (row.status === "pending")
        return row.createdAt.getTime() < now.getTime() - HOLD_MS ? "expired" : "pending";
    return row.end.getTime() < now.getTime() ? "past" : "confirmed";
}

/** A booking as its confirmation or manage link shows it. */
export async function bookingByToken(
    token: string,
    now = new Date()
): Promise<ManagedBooking | null> {
    if (!(await bookingAllowed())) return null;
    const found = await bookingRowByToken(token);
    if (!found) return null;
    const { row, via } = found;
    const rules = readRules(row.page.rules);
    const state = stateOf(row, now);
    const late = changeLate(rules, row.start, now);
    return {
        state,
        via,
        name: row.name,
        start: row.start.toISOString(),
        end: row.end.toISOString(),
        timezone: row.timezone || row.page.timezone,
        page: await publicView(row.page, true),
        canCancel:
            via === "manage" &&
            (state === "requested" || (state === "confirmed" && rules.allowCancel && !late)),
        canReschedule: via === "manage" && state === "confirmed" && rules.allowReschedule && !late,
        cutoffMinutes: rules.changeCutoffMinutes,
        confirmationMessage: rules.confirmationMessage,
        redirectUrl:
            rules.redirectUrl && rules.redirectPassDetails
                ? await detailedRedirect(row, rules.redirectUrl)
                : rules.redirectUrl
    };
}

/** The redirect address with the booking's details, for a page that passes
 *  them: Calendly's names, the answers in the page's question order. */
async function detailedRedirect(row: BookingRow, address: string): Promise<string> {
    const answers = readAnswers(row.answers);
    const [assigned] = await host.calendarHost.peopleByIds([row.hostId ?? row.page.ownerId]);
    return redirectWithDetails(address, {
        eventName: row.page.title,
        start: row.start.toISOString(),
        end: row.end.toISOString(),
        inviteeName: row.name,
        inviteeEmail: row.email,
        assignedTo: assigned?.name ?? "",
        answers: readQuestions(row.page.questions).map((question) => answers[question.id] ?? "")
    });
}

/** A booking's own length: the one its visitor picked. */
function lengthOf(booking: { start: Date; end: Date }): number {
    return Math.round((booking.end.getTime() - booking.start.getTime()) / 60_000);
}

/** The people besides the visitor a booking's event invites: its guests, and
 *  the hosts taking part - every host on a collective page, the one assigned on
 *  a round-robin page. The owner organizes it and is not among them. */
async function companions(page: PageRow, booking: BookingRow): Promise<engine.Attendee[]> {
    const rules = readRules(page.rules);
    const hostIds =
        rules.hosts.mode === "collective"
            ? (await activeHosts(page, rules)).filter((id) => id !== page.ownerId)
            : booking.hostId && booking.hostId !== page.ownerId
              ? [booking.hostId]
              : [];
    const hosts = hostIds.length > 0 ? await host.calendarHost.peopleByIds(hostIds) : [];
    const invite = (email: string, name: string): engine.Attendee => ({
        email: email.toLowerCase(),
        name,
        role: "REQ-PARTICIPANT",
        partstat: "NEEDS-ACTION",
        rsvp: true,
        type: "INDIVIDUAL"
    });
    return [
        ...hosts.map((person) => invite(person.email, person.name)),
        ...readIds(booking.guests)
            .filter((email) => email !== booking.email)
            .map((email) => invite(email, ""))
    ];
}

/** The event a confirmed booking becomes. */
async function bookingEvent(
    page: PageRow,
    booking: BookingRow,
    conference: string
): Promise<engine.CalendarItem> {
    const [owner] = await host.calendarHost.peopleByIds([page.ownerId]);
    const t = calendarTIn(await localeOf(page.ownerId));
    const answers = readAnswers(booking.answers);
    const lines = [
        ...(page.description ? [page.description, ""] : []),
        `${t("booking.bookedBy")}: ${booking.name} <${booking.email}>`,
        ...(readIds(booking.guests).length > 0
            ? [`${t("booking.guestsLine")}: ${readIds(booking.guests).join(", ")}`]
            : []),
        ...readQuestions(page.questions).flatMap((question) =>
            answers[question.id] ? [`${question.label}: ${answers[question.id]}`] : []
        ),
        ...(answers[NOTE_KEY] ? [`${t("booking.note")}: ${answers[NOTE_KEY]}`] : [])
    ];
    const at = (instant: Date) => ({
        dateTime: engine.formatWall(engine.instantToWall(instant, page.timezone)),
        tzid: page.timezone
    });
    return engine.eventItem(
        engine.newEvent({
            summary: t("booking.eventTitle", { title: page.title, name: booking.name }).slice(
                0,
                500
            ),
            description: lines.join("\n"),
            location: page.location,
            start: at(booking.start),
            end: at(booking.end),
            conference,
            organizer: owner ? { email: owner.email.toLowerCase(), name: owner.name } : null,
            attendees: [
                {
                    email: booking.email,
                    name: booking.name,
                    role: "REQ-PARTICIPANT",
                    partstat: "ACCEPTED",
                    rsvp: false,
                    type: "INDIVIDUAL"
                },
                ...(await companions(page, booking))
            ]
        })
    );
}

/** A Polaris meeting for the booking, when the page asks for one. A meeting that
 *  cannot be made leaves the booking without a link rather than failing it. */
async function meetingFor(page: PageRow, start: Date): Promise<string> {
    if (!page.meetingLink) return "";
    try {
        const scheduledAt = start.getTime() - Date.now() < 364 * DAY ? start : null;
        const created = await host.calendarHost.createMeetingLink(page.ownerId, {
            title: page.title,
            scheduledAt
        });
        return "link" in created ? created.link : "";
    } catch (caught) {
        console.error("polaris: a booking's meeting link was not made:", caught);
        return "";
    }
}

async function notifyOwner(
    page: PageRow,
    booking: BookingRow,
    key:
        | "booking.notify.booked"
        | "booking.notify.cancelled"
        | "booking.notify.moved"
        | "booking.notify.requested"
        | "booking.notify.reminder",
    href: string
): Promise<void> {
    const rules = readRules(page.rules);
    const hosts =
        rules.hosts.mode === "collective"
            ? await activeHosts(page, rules)
            : [page.ownerId, ...(booking.hostId && booking.hostId !== page.ownerId ? [booking.hostId] : [])];
    for (const userId of hosts) {
        const t = await calendarTFor(userId);
        const [locale, zone] = await Promise.all([
            localeOf(userId),
            userId === page.ownerId ? ownerZone(page) : zoneOf(userId, page.timezone)
        ]);
        await host.notificationsDispatch
            .notify({
                userId,
                event: "calendar.booking",
                title: t(key, { name: booking.name, title: page.title }),
                body: whenLine(booking.start, booking.end, zone, locale),
                // The owner's own links reach the booking calendar; a host
                // gets the event from their invitation, in their calendar.
                href: userId === page.ownerId ? href : "/calendar"
            })
            .catch((caught: unknown) =>
                console.error("polaris: a booking notice was not sent:", caught)
            );
    }
}

/** The zone a person reads times in, else the fallback. */
async function zoneOf(userId: string, fallback: string): Promise<string> {
    try {
        const zone = await host.calendarHost.displayTimeZone(userId);
        return zone && isKnownZone(zone) ? zone : fallback;
    } catch {
        return fallback;
    }
}

/** The zone the owner reads times in - their own display zone, which may not
 *  be the page's - falling back to the page's. */
async function ownerZone(page: PageRow): Promise<string> {
    try {
        // "auto" (follow the browser) and anything else that is not a zone mean
        // the page's own.
        const zone = await host.calendarHost.displayTimeZone(page.ownerId);
        return zone && isKnownZone(zone) ? zone : page.timezone;
    } catch {
        return page.timezone;
    }
}

/** Whether a booking is inside the window in which the visitor may no longer
 *  cancel or move it. */
function changeLate(rules: BookingRules, start: Date, now: Date): boolean {
    return start.getTime() - now.getTime() < rules.changeCutoffMinutes * 60_000;
}

/**
 * Confirm a held slot from the link mailed to the visitor. The slot is checked
 * again first - between the hold and now the owner may have filled it, or
 * another visitor who asked earlier may have confirmed - and only one of two
 * simultaneous confirmations of one booking gets through.
 */
export async function confirmBooking(
    token: string,
    now = new Date()
): Promise<{
    status: "confirmed" | "requested" | "taken" | "expired" | "cancelled";
    manageToken: string | null;
}> {
    const t = await calendarT();
    await throttle(`calendar.book-confirm:${await callerAddress()}`, 30, HOUR);
    const found = await bookingRowByToken(token);
    if (!found || found.via !== "confirm") throw new CalendarRefusal(t("booking.linkGone"));
    const booking = found.row;
    const page = booking.page;
    if (booking.status === "confirmed")
        return { status: "confirmed", manageToken: booking.manageToken };
    if (booking.status === "requested")
        return { status: "requested", manageToken: booking.manageToken };
    if (booking.status === "cancelled" || booking.status === "declined")
        return { status: "cancelled", manageToken: null };
    if (
        booking.createdAt.getTime() < now.getTime() - HOLD_MS ||
        booking.start.getTime() <= now.getTime()
    ) {
        return { status: "expired", manageToken: null };
    }
    if (!(await takesBookings(page))) throw new CalendarRefusal(t("booking.pageGone"));
    const rules = readRules(page.rules);

    const claimed = await claimSlot(
        page,
        booking.start,
        lengthOf(booking),
        now,
        { bookingId: booking.id, holdsBefore: booking.createdAt, noticeFrom: booking.createdAt },
        async (client, hosts) => {
            if (booking.linkId) {
                const spent = await client.calendarBookingLink.updateMany({
                    where: { id: booking.linkId, usedAt: null },
                    data: { usedAt: now, bookingId: booking.id }
                });
                if (spent.count === 0) return { count: 0, linkUsed: true };
            }
            // A round-robin host busy since the hold: the slot goes to another.
            const hostId =
                rules.hosts.mode === "roundRobin" &&
                !hosts.includes(booking.hostId ?? page.ownerId)
                    ? pickHost(hosts, await hostLoad(client, page.id))
                    : (booking.hostId ?? null);
            const updated = await client.calendarBooking.updateMany({
                where: { id: booking.id, status: "pending" },
                data: {
                    status: rules.requiresApproval ? "requested" : "confirmed",
                    hostId: hostId === page.ownerId ? null : hostId
                }
            });
            booking.hostId = hostId === page.ownerId ? null : hostId;
            return { count: updated.count, linkUsed: false };
        }
    );
    if (!claimed) {
        await prisma.calendarBooking.updateMany({
            where: { id: booking.id, status: "pending" },
            data: { status: "cancelled" }
        });
        return { status: "taken", manageToken: null };
    }
    if (claimed.linkUsed) {
        await prisma.calendarBooking.updateMany({
            where: { id: booking.id, status: "pending" },
            data: { status: "cancelled" }
        });
        throw new CalendarRefusal(t("booking.linkUsed"));
    }
    if (claimed.count === 0) {
        const again = await prisma.calendarBooking.findUnique({
            where: { id: booking.id },
            select: { status: true }
        });
        return again?.status === "confirmed" || again?.status === "requested"
            ? { status: again.status, manageToken: booking.manageToken }
            : { status: "cancelled", manageToken: null };
    }

    const base = await host.domainService.appBaseUrl();
    const locale = await host.i18nRequest.getLocale();
    if (rules.requiresApproval) {
        // Held for the host to approve: no event yet, nothing in anybody's
        // calendar until they say yes.
        await notifyOwner(page, booking, "booking.notify.requested", `/calendar/booking/${page.id}`);
        await mail(booking.email, t("booking.mail.requestedSubject", { title: page.title }), [
            t("booking.mail.requestedIntro", { name: booking.name }),
            "",
            page.title,
            whenLine(booking.start, booking.end, booking.timezone || page.timezone, locale),
            "",
            t("booking.mail.manageAction"),
            `${base}/cal/booking/${booking.manageToken}`
        ]);
        return { status: "requested", manageToken: booking.manageToken };
    }
    await writeConfirmed(page, booking, t);
    return { status: "confirmed", manageToken: booking.manageToken };
}

/** The event a booking that is now confirmed lands in: the one the others in
 *  its slot already share, on a page with seats, or a new one. */
async function placeEvent(page: PageRow, booking: BookingRow): Promise<string> {
    const calendar = await requireWritableCalendar(page.ownerId, page.calendarId);
    if (readRules(page.rules).seats > 1) {
        const mate = await prisma.calendarBooking.findFirst({
            where: {
                pageId: page.id,
                start: booking.start,
                status: "confirmed",
                objectId: { not: null },
                id: { not: booking.id }
            },
            select: { objectId: true }
        });
        const row = await eventRow(mate?.objectId ?? null);
        const item = row && !row.deletedAt ? await itemOf(row).catch(() => null) : null;
        if (row && item?.component === "VEVENT" && item.master) {
            const joined: engine.CalendarItem = {
                ...item,
                master: {
                    ...item.master,
                    attendees: [
                        ...item.master.attendees.filter(
                            (attendee) =>
                                attendee.email.toLowerCase() !== booking.email &&
                                !readIds(booking.guests).includes(attendee.email.toLowerCase())
                        ),
                        ...readIds(booking.guests).map((email) => ({
                            email,
                            name: "",
                            role: "REQ-PARTICIPANT" as const,
                            partstat: "NEEDS-ACTION" as const,
                            rsvp: true,
                            type: "INDIVIDUAL" as const
                        })),
                        {
                            email: booking.email,
                            name: booking.name,
                            role: "REQ-PARTICIPANT",
                            partstat: "ACCEPTED",
                            rsvp: false,
                            type: "INDIVIDUAL"
                        }
                    ],
                    sequence: item.master.sequence + 1
                }
            };
            await writeItem(row.calendarId, row, joined, {
                actor: null,
                floatingZone: page.timezone
            });
            return row.id;
        }
    }
    const item = await bookingEvent(page, booking, await meetingFor(page, booking.start));
    return writeItem(calendar.id, null, item, { actor: null, floatingZone: page.timezone });
}

/** Take a booking out of the event it shares with others in its slot, leaving
 *  the event to them. Answers false when nobody else is in it - the caller
 *  then deals with the event as its own. */
async function leaveSharedEvent(booking: BookingRow): Promise<boolean> {
    if (!booking.objectId) return false;
    const others = await prisma.calendarBooking.count({
        where: { objectId: booking.objectId, status: "confirmed", id: { not: booking.id } }
    });
    if (others === 0) return false;
    const row = await eventRow(booking.objectId);
    const item = row && !row.deletedAt ? await itemOf(row).catch(() => null) : null;
    if (row && item?.component === "VEVENT" && item.master) {
        await writeItem(
            row.calendarId,
            row,
            {
                ...item,
                master: {
                    ...item.master,
                    attendees: item.master.attendees.filter(
                        (attendee) =>
                            attendee.email.toLowerCase() !== booking.email &&
                            !readIds(booking.guests).includes(attendee.email.toLowerCase())
                    ),
                    sequence: item.master.sequence + 1
                }
            },
            { actor: null, floatingZone: booking.page.timezone }
        );
    }
    return true;
}

/** Write a confirmed booking into the calendar, tell the owner, and mail the
 *  visitor their manage link. No event, no booking: a write that fails gives
 *  the slot back. */
async function writeConfirmed(
    page: PageRow,
    booking: BookingRow,
    t: Awaited<ReturnType<typeof calendarT>>,
    mailLocale?: string
): Promise<void> {
    let objectId: string;
    try {
        objectId = await placeEvent(page, booking);
    } catch (caught) {
        // No event, no booking: give the slot back rather than confirm a time
        // nobody will find in their calendar.
        await prisma.calendarBooking.update({
            where: { id: booking.id },
            data: { status: "cancelled" }
        });
        if (caught instanceof CalendarRefusal) throw new CalendarRefusal(t("booking.pageGone"));
        throw caught;
    }
    await prisma.calendarBooking.update({
        where: { id: booking.id },
        data: { objectId, status: "confirmed" }
    });
    await notifyOwner(page, booking, "booking.notify.booked", `/calendar/e/${objectId}`);

    const base = await host.domainService.appBaseUrl();
    const locale = mailLocale ?? (await host.i18nRequest.getLocale());
    const message = readRules(page.rules).confirmationMessage;
    await mail(booking.email, t("booking.mail.confirmedSubject", { title: page.title }), [
        t("booking.mail.confirmedIntro", { name: booking.name }),
        "",
        page.title,
        whenLine(booking.start, booking.end, booking.timezone || page.timezone, locale),
        ...(page.location ? [page.location] : []),
        "",
        ...(message ? ["", message] : []),
        "",
        t("booking.mail.manageAction"),
        `${base}/cal/booking/${booking.manageToken}`
    ]);
}

/** A booking waiting for its host, as the owner or a co-host who may change
 *  the page reaches it. */
async function decidableBooking(user: SessionUser, bookingId: string): Promise<BookingRow> {
    const t = await calendarT();
    const found = await prisma.calendarBooking.findFirst({
        where: { id: bookingId },
        include: { page: true }
    });
    const allowed =
        found &&
        (found.page.ownerId === user.id || (await coHosted(user.id)).get(found.page.id) === "edit");
    if (!found || !allowed) throw new CalendarRefusal(t("booking.notFound"));
    if (found.status !== "requested") throw new CalendarRefusal(t("booking.notRequested"));
    return found;
}

/** The host says yes to a booking that waited for approval: it becomes an
 *  event, and the visitor hears in their own language and zone. */
export async function approveBooking(
    user: SessionUser,
    bookingId: string,
    now = new Date()
): Promise<void> {
    const booking = await decidableBooking(user, bookingId);
    const page = booking.page;
    const locale = isLocale(booking.locale) ? booking.locale : await visitorFallbackLocale();
    const tv = calendarTIn(locale);
    if (booking.start.getTime() <= now.getTime())
        throw new CalendarRefusal((await calendarT())("booking.alreadyPast"));
    const claimed = await prisma.calendarBooking.updateMany({
        where: { id: booking.id, status: "requested" },
        data: { status: "confirmed" }
    });
    if (claimed.count === 0)
        throw new CalendarRefusal((await calendarT())("booking.notRequested"));
    await writeConfirmed(page, { ...booking, status: "confirmed" }, tv, locale);
}

/** The host says no: the slot is free again and the visitor is told. */
export async function declineBooking(user: SessionUser, bookingId: string): Promise<void> {
    const booking = await decidableBooking(user, bookingId);
    const declined = await prisma.calendarBooking.updateMany({
        where: { id: booking.id, status: "requested" },
        data: { status: "declined" }
    });
    if (declined.count === 0) return;
    const page = booking.page;
    const locale = isLocale(booking.locale) ? booking.locale : await visitorFallbackLocale();
    const t = calendarTIn(locale);
    const again = (await takesBookings(page))
        ? [`${await host.domainService.appBaseUrl()}/cal/book/${page.slug}`]
        : [];
    await mail(booking.email, t("booking.mail.declinedSubject", { title: page.title }), [
        t("booking.mail.declinedIntro", { name: booking.name }),
        "",
        page.title,
        whenLine(booking.start, booking.end, booking.timezone || page.timezone, locale),
        ...(again.length > 0 ? ["", t("booking.mail.bookAgain"), ...again] : [])
    ]);
}

async function eventRow(objectId: string | null): Promise<StoredObject | null> {
    if (!objectId) return null;
    return prisma.calendarObject.findUnique({ where: { id: objectId }, select: OBJECT_COLUMNS });
}

/** Cancel a confirmed booking: its event goes to the trash, which mails the
 *  visitor the cancellation, and the owner is told. */
async function cancelConfirmed(booking: BookingRow, byOwner: boolean): Promise<void> {
    await prisma.calendarBooking.update({
        where: { id: booking.id },
        data: { status: "cancelled" }
    });
    const row = (await leaveSharedEvent(booking)) ? null : await eventRow(booking.objectId);
    if (row && !row.deletedAt) {
        const item = await itemOf(row).catch(() => null);
        if (item)
            await trashObject(row, item, { actor: null, floatingZone: booking.page.timezone });
    }
    if (!byOwner)
        await notifyOwner(booking.page, booking, "booking.notify.cancelled", "/calendar/booking");
}

async function managedRow(
    manageToken: string,
    now: Date,
    change: "cancel" | "reschedule"
): Promise<BookingRow> {
    const t = await calendarT();
    await throttle(`calendar.book-manage:${await callerAddress()}`, 30, HOUR);
    const found = await bookingRowByToken(manageToken);
    if (!found || found.via !== "manage") throw new CalendarRefusal(t("booking.linkGone"));
    const state = stateOf(found.row, now);
    if (state === "past") throw new CalendarRefusal(t("booking.alreadyPast"));
    // A request still waiting for the host can always be withdrawn.
    if (state === "requested" && change === "cancel") return found.row;
    if (state !== "confirmed") throw new CalendarRefusal(t("booking.notConfirmed"));
    const rules = readRules(found.row.page.rules);
    if (change === "cancel" ? !rules.allowCancel : !rules.allowReschedule)
        throw new CalendarRefusal(t("booking.changeOff"));
    if (changeLate(rules, found.row.start, now))
        throw new CalendarRefusal(t("booking.changeTooLate"));
    return found.row;
}

/** The visitor cancels from their manage link. */
export async function cancelBooking(manageToken: string, now = new Date()): Promise<void> {
    const booking = await managedRow(manageToken, now, "cancel");
    if (booking.status === "requested") {
        await prisma.calendarBooking.updateMany({
            where: { id: booking.id, status: "requested" },
            data: { status: "cancelled" }
        });
        await notifyOwner(booking.page, booking, "booking.notify.cancelled", "/calendar/booking");
        return;
    }
    await cancelConfirmed(booking, false);
}

/** The visitor moves their booking to another offered slot. */
export async function rescheduleBooking(
    manageToken: string,
    startIso: string,
    now = new Date()
): Promise<{ start: string; end: string }> {
    const t = await calendarT();
    const booking = await managedRow(manageToken, now, "reschedule");
    const page = booking.page;
    if (!(await takesBookings(page))) throw new CalendarRefusal(t("booking.pageGone"));
    const row = await eventRow(booking.objectId);
    const start = new Date(startIso);
    const length = lengthOf(booking);
    const end = new Date(start.getTime() + length * 60_000);
    const rules = readRules(page.rules);
    const before = booking.hostId;
    let after = booking.hostId;
    const moved = await claimSlot(
        page,
        start,
        length,
        now,
        { bookingId: booking.id, ...(row ? { uid: row.uid } : {}) },
        async (client, hosts) => {
            // On a round-robin page the new time may suit another host.
            if (rules.hosts.mode === "roundRobin" && !hosts.includes(before ?? page.ownerId)) {
                const picked = pickHost(hosts, await hostLoad(client, page.id));
                after = picked === page.ownerId ? null : picked;
            }
            return client.calendarBooking.updateMany({
                where: { id: booking.id, status: "confirmed" },
                data: { start, end, hostId: after }
            });
        }
    );
    if (!moved) throw new CalendarRefusal(t("booking.slotTaken"));
    if (moved.count === 0) throw new CalendarRefusal(t("booking.notConfirmed"));
    const seated = readRules(page.rules).seats > 1;
    if (seated) {
        // Others share the old slot's event, or the new slot has one already:
        // leave the old and take a place in the new rather than moving
        // everybody's meeting.
        const shared = await leaveSharedEvent(booking);
        if (!shared && row && !row.deletedAt) {
            const item = await itemOf(row).catch(() => null);
            if (item) await trashObject(row, item, { actor: null, floatingZone: page.timezone });
        }
        const objectId = await placeEvent(page, { ...booking, start, end, objectId: null });
        await prisma.calendarBooking.update({ where: { id: booking.id }, data: { objectId } });
        await notifyOwner(page, { ...booking, start, end }, "booking.notify.moved", `/calendar/e/${objectId}`);
        return { start: start.toISOString(), end: end.toISOString() };
    }
    if (row && !row.deletedAt) {
        const item = await itemOf(row);
        if (item.component === "VEVENT" && item.master) {
            const at = (instant: Date) => ({
                dateTime: engine.formatWall(engine.instantToWall(instant, page.timezone)),
                tzid: page.timezone
            });
            const leaving =
                before !== after && before
                    ? (await host.calendarHost.peopleByIds([before]))[0]?.email.toLowerCase()
                    : undefined;
            const joining =
                before !== after ? await companions(page, { ...booking, hostId: after, guests: "[]" }) : [];
            const moved: engine.CalendarItem = {
                ...item,
                master: {
                    ...item.master,
                    start: at(start),
                    end: at(end),
                    attendees: [
                        ...item.master.attendees.filter(
                            (attendee) => attendee.email.toLowerCase() !== leaving
                        ),
                        ...joining
                    ],
                    sequence: item.master.sequence + 1
                }
            };
            await writeItem(row.calendarId, row, moved, {
                actor: null,
                floatingZone: page.timezone
            });
        }
    }
    await notifyOwner(
        page,
        { ...booking, start, end, hostId: after },
        "booking.notify.moved",
        row ? `/calendar/e/${row.id}` : "/calendar/booking"
    );
    return { start: start.toISOString(), end: end.toISOString() };
}

/** The owner, or a co-host who may change the page, cancels a booking from
 *  its list. */
export async function cancelBookingAsOwner(user: SessionUser, bookingId: string): Promise<void> {
    const found = await prisma.calendarBooking.findFirst({
        where: { id: bookingId },
        include: { page: true }
    });
    const t = await calendarT();
    const booking =
        found &&
        (found.page.ownerId === user.id || (await coHosted(user.id)).get(found.page.id) === "edit")
            ? found
            : null;
    if (!booking) throw new CalendarRefusal(t("booking.notFound"));
    if (booking.status === "cancelled" || booking.status === "declined") return;
    if (booking.status === "pending" || booking.status === "requested") {
        await prisma.calendarBooking.update({
            where: { id: booking.id },
            data: { status: "cancelled" }
        });
        return;
    }
    await cancelConfirmed(booking, true);
}

/** Tell a visitor their booking was canceled from the owner's side, in the
 *  language they booked in, with the page's link when it still takes bookings. */
async function mailCancelled(booking: BookingRow): Promise<void> {
    const page = booking.page;
    const locale = isLocale(booking.locale) ? booking.locale : await visitorFallbackLocale();
    const t = calendarTIn(locale);
    const again = (await takesBookings(page))
        ? [`${await host.domainService.appBaseUrl()}/cal/book/${page.slug}`]
        : [];
    await mail(booking.email, t("booking.mail.cancelledSubject", { title: page.title }), [
        t("booking.mail.cancelledIntro", { name: booking.name }),
        "",
        page.title,
        whenLine(booking.start, booking.end, booking.timezone || page.timezone, locale),
        ...(again.length > 0 ? ["", t("booking.mail.bookAgain"), ...again] : [])
    ]);
}

/** Whether the owner of a page declined this event on their own copy. */
async function declinedByOwner(ownerId: string, event: engine.CalendarEvent): Promise<boolean> {
    const invitations = await import("./invitations");
    const owner = await invitations.ownerAddresses(ownerId);
    return event.attendees.some(
        (attendee) => owner.has(attendee.email.toLowerCase()) && attendee.partstat === "DECLINED"
    );
}

/**
 * Keep the bookings an event was written for in step with it, whichever way it
 * changed - an edit here, the trash, or a pull from the owner's provider. An
 * event deleted, canceled or declined by the owner cancels its booking, which
 * frees the slot and tells the visitor; an event moved moves its booking.
 * Bookings that already took place are left as they were.
 */
export async function followEvent(change: ObjectChange, now = new Date()): Promise<void> {
    if (change.context.moving) return;
    const bookings = await prisma.calendarBooking.findMany({
        where: { objectId: change.objectId, status: "confirmed", end: { gt: now } },
        include: { page: true }
    });
    for (const booking of bookings) {
        const item = change.after;
        const event = item?.component === "VEVENT" ? item.master : null;
        if (item && !event) continue;
        if (
            !item ||
            !event ||
            event.status === "CANCELLED" ||
            (await declinedByOwner(booking.page.ownerId, event))
        ) {
            const cancelled = await prisma.calendarBooking.updateMany({
                where: { id: booking.id, status: "confirmed" },
                data: { status: "cancelled" }
            });
            if (cancelled.count > 0) await mailCancelled(booking);
            continue;
        }
        const bounds = engine.itemBounds(item, booking.page.timezone);
        if (bounds.recurring || !bounds.startsAt || !bounds.endsAt) continue;
        if (
            bounds.startsAt.getTime() === booking.start.getTime() &&
            bounds.endsAt.getTime() === booking.end.getTime()
        )
            continue;
        await prisma.calendarBooking.updateMany({
            where: { id: booking.id, status: "confirmed" },
            data: { start: bounds.startsAt, end: bounds.endsAt }
        });
    }
}

/** Somebody's public booking pages, for their overview page. Null - nobody
 *  there - unless they have at least one page taking bookings, so the address
 *  says nothing about an account that publishes none. */
export async function publicPagesOf(
    userId: string
): Promise<{ ownerName: string; ownerAvatar: string | null; pages: PublicBookingPage[] } | null> {
    if (!/^[0-9a-f-]{36}$/i.test(userId)) return null;
    if (!(await bookingAllowed())) return null;
    const listed = await prisma.calendarBookingPage.findMany({
        where: { ownerId: userId, visibility: "public", enabled: true },
        orderBy: { title: "asc" },
        take: MAX_PAGES
    });
    const live = await liveCalendarIds(listed.map((row) => row.calendarId));
    const rows = listed.filter((row) => live.has(row.calendarId));
    if (rows.length === 0) return null;
    const [[owner], avatar] = await Promise.all([
        host.calendarHost.peopleByIds([userId]),
        publicAvatar(userId)
    ]);
    if (!owner) return null;
    return {
        ownerName: owner.name,
        ownerAvatar: avatar,
        pages: rows.map((row) => {
            const rules = readRules(row.rules);
            const locked = Boolean(row.accessCodeHash);
            return {
                slug: row.slug,
                title: row.title,
                description: locked ? "" : row.description,
                location: locked ? "" : row.location,
                durationMinutes: row.durationMinutes,
                timezone: row.timezone,
                horizonDays: horizonOf(row, rules),
                ...dateBounds(rules),
                questions: [],
                ownerName: owner.name,
                ownerAvatar: avatar,
                locked,
                requiresApproval: rules.requiresApproval,
                seats: rules.seats,
                durations: durationsOf({ durationMinutes: row.durationMinutes, rules }),
                guests: 0,
                showSeatsLeft: false,
                lockTimezone: rules.lockTimezone,
                textReminders: false,
                once: null
            };
        })
    };
}

/** Drop holds nobody confirmed in time. Answers how many went. */
export async function sweepStaleBookings(now = new Date()): Promise<number> {
    const result = await prisma.calendarBooking.deleteMany({
        where: { status: "pending", createdAt: { lt: new Date(now.getTime() - HOLD_MS) } }
    });
    return result.count;
}

/** Bookings one reminder pass looks at, at most. */
const REMINDER_BATCH = 500;

/**
 * Send the reminders pages ask for: to the visitor by mail, in their language
 * and zone, and to the owner in Polaris, in theirs. Each offset is sent once -
 * claimed by a write conditional on what was sent before, so two passes at once
 * cannot both send it - and one that came due while nothing ran is still sent
 * if the booking has not started. Answers how many went.
 */
export async function sendBookingReminders(now = new Date()): Promise<number> {
    const bookings = await prisma.calendarBooking.findMany({
        where: {
            status: "confirmed",
            start: { gt: now, lte: new Date(now.getTime() + 7 * DAY + HOUR) }
        },
        include: { page: true },
        orderBy: { start: "asc" },
        take: REMINDER_BATCH
    });
    let sent = 0;
    for (const booking of bookings) {
        const offsets = readRules(booking.page.rules).reminders;
        if (offsets.length === 0) continue;
        const done = readIds(booking.remindersSent).map(Number);
        const due = offsets.filter(
            (minutes) =>
                !done.includes(minutes) && booking.start.getTime() - minutes * 60_000 <= now.getTime()
        );
        if (due.length === 0) continue;
        // Every offset due now is marked at once: a visitor who booked an hour
        // ahead gets one reminder, not the day-before one as well.
        const claimed = await prisma.calendarBooking.updateMany({
            where: { id: booking.id, remindersSent: booking.remindersSent },
            data: { remindersSent: JSON.stringify([...done, ...due].map(String)) }
        });
        if (claimed.count === 0) continue;
        const page = booking.page;
        const locale = isLocale(booking.locale) ? booking.locale : await visitorFallbackLocale();
        const t = calendarTIn(locale);
        const base = await host.domainService.appBaseUrl();
        await mail(booking.email, t("booking.mail.reminderSubject", { title: page.title }), [
            t("booking.mail.reminderIntro", { name: booking.name }),
            "",
            page.title,
            whenLine(booking.start, booking.end, booking.timezone || page.timezone, locale),
            ...(page.location ? [page.location] : []),
            "",
            t("booking.mail.manageAction"),
            `${base}/cal/booking/${booking.manageToken}`
        ]);
        if (booking.phone && readRules(page.rules).textReminders) {
            await sendText(
                page.ownerId,
                booking.phone,
                t("booking.text.reminder", {
                    title: page.title,
                    when: whenLine(booking.start, booking.end, booking.timezone || page.timezone, locale)
                }).slice(0, 320)
            );
        }
        await notifyOwner(
            page,
            booking,
            "booking.notify.reminder",
            booking.objectId ? `/calendar/e/${booking.objectId}` : "/calendar/booking"
        );
        sent += 1;
    }
    return sent;
}

/**
 * The signed-in visitor's own busy time inside a window, to warn them off a
 * slot that collides with their own calendars. Only instants: nothing about
 * what the time is taken by. Calendars they own, not ones shared with them.
 */
export async function visitorBusy(
    window: { from: Date; to: Date }
): Promise<{ person: { name: string; email: string } | null; busy: SlotView[] }> {
    const person = await signedIn();
    if (!person) return { person: null, busy: [] };
    const own = await prisma.calendar.findMany({
        where: { ownerId: person.id, trashedAt: null },
        select: { id: true },
        take: 100
    });
    const preferred = await host.calendarHost.displayTimeZone(person.id).catch(() => "");
    const zone = preferred && isKnownZone(preferred) ? preferred : "UTC";
    const busy = await calendarBusy(
        own.map((calendar) => calendar.id),
        window,
        { selfEmails: [person.email], floatingZone: zone }
    );
    return {
        person: { name: person.name, email: person.email },
        busy: busy.map((interval) => ({
            start: interval.start.toISOString(),
            end: interval.end.toISOString()
        }))
    };
}

// ---------------------------------------------------------------- follow-ups

/** How long after it came due a follow-up is still sent: one that waited out
 *  a stopped instance goes, one for a meeting long past does not. */
const FOLLOW_UP_GRACE = 2 * DAY;

/**
 * Send the follow-up emails pages ask for, each once per booking: to the
 * visitor, `afterMinutes` after the meeting ended, in their language, with the
 * placeholders filled in. Claimed by a write conditional on what was sent
 * before, as reminders are. Answers how many went.
 */
export async function sendBookingFollowUps(now = new Date()): Promise<number> {
    const bookings = await prisma.calendarBooking.findMany({
        where: {
            status: "confirmed",
            end: { lte: now, gt: new Date(now.getTime() - 30 * DAY - FOLLOW_UP_GRACE) }
        },
        include: { page: true },
        orderBy: { end: "desc" },
        take: REMINDER_BATCH
    });
    let sent = 0;
    for (const booking of bookings) {
        const rules = readRules(booking.page.rules);
        if (rules.followUps.length === 0) continue;
        const done = readIds(booking.followUpsSent);
        const due = rules.followUps.filter((entry) => {
            const at = booking.end.getTime() + entry.afterMinutes * 60_000;
            return !done.includes(entry.id) && at <= now.getTime() && at > now.getTime() - FOLLOW_UP_GRACE;
        });
        if (due.length === 0) continue;
        const claimed = await prisma.calendarBooking.updateMany({
            where: { id: booking.id, followUpsSent: booking.followUpsSent },
            data: { followUpsSent: JSON.stringify([...done, ...due.map((entry) => entry.id)]) }
        });
        if (claimed.count === 0) continue;
        const page = booking.page;
        const locale = isLocale(booking.locale) ? booking.locale : await visitorFallbackLocale();
        const zone = booking.timezone || page.timezone;
        const [owner] = await host.calendarHost.peopleByIds([booking.hostId ?? page.ownerId]);
        const values = {
            invitee_name: booking.name,
            event_name: page.title,
            event_date: new Intl.DateTimeFormat(locale, { dateStyle: "full", timeZone: zone }).format(
                booking.start
            ),
            event_time: new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: zone }).format(
                booking.start
            ),
            host_name: owner?.name ?? ""
        };
        for (const entry of due) {
            if (
                await mail(booking.email, fillTemplate(entry.subject, values).slice(0, 300), [
                    fillTemplate(entry.body, values)
                ])
            )
                sent += 1;
        }
    }
    return sent;
}

// ---------------------------------------------------------------- single-use links

/** Unused links one page may keep at once. */
const MAX_OPEN_LINKS = 200;

/** A page's single-use links, newest first: the open ones and the latest used. */
export async function listBookingLinks(user: SessionUser, pageId: string): Promise<BookingLinkView[]> {
    const { row } = await reachablePage(user, pageId, "edit");
    const links = await prisma.calendarBookingLink.findMany({
        where: { pageId: row.id },
        orderBy: { createdAt: "desc" },
        take: 100
    });
    const base = await host.domainService.appBaseUrl();
    return links.map((link) => ({
        id: link.id,
        label: link.label,
        url: `${base}/cal/book/${row.slug}?once=${link.token}`,
        usedAt: link.usedAt ? link.usedAt.toISOString() : null,
        createdAt: link.createdAt.toISOString()
    }));
}

/** Make a link that books the page once. Owner or a co-host who may change it. */
export async function createBookingLink(
    user: SessionUser,
    pageId: string,
    label: string
): Promise<BookingLinkView> {
    const { row } = await reachablePage(user, pageId, "edit");
    const open = await prisma.calendarBookingLink.count({ where: { pageId: row.id, usedAt: null } });
    if (open >= MAX_OPEN_LINKS)
        throw new CalendarRefusal((await calendarT())("bookingPage.tooManyLinks"));
    const link = await prisma.calendarBookingLink.create({
        data: { pageId: row.id, token: newLinkToken(), label }
    });
    const base = await host.domainService.appBaseUrl();
    return {
        id: link.id,
        label: link.label,
        url: `${base}/cal/book/${row.slug}?once=${link.token}`,
        usedAt: null,
        createdAt: link.createdAt.toISOString()
    };
}

/** Take a link back before anybody books with it. */
export async function deleteBookingLink(user: SessionUser, linkId: string): Promise<void> {
    const link = await prisma.calendarBookingLink.findUnique({
        where: { id: linkId },
        select: { id: true, pageId: true }
    });
    if (!link) return;
    await reachablePage(user, link.pageId, "edit");
    await prisma.calendarBookingLink.delete({ where: { id: link.id } });
}
