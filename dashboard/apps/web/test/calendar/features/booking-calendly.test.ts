/**
 * Booking pages at Calendly parity: several lengths, guests, seats left, the
 * details a redirect is handed, single-use links that book once, round-robin
 * and collective hosts, and follow-up emails after the meeting.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", async () => (await import("./fixtures/scheduling-db")).dbModule);
vi.mock("@polaris/app-host", async () => (await import("../fixtures/fake-host")).hostModule);
vi.mock("@polaris/auth", () => ({ userHasPermission: async () => false }));

import * as world from "../fixtures/world";
import { scheduling } from "./fixtures/scheduling-db";
import { addUser, fake, host } from "../fixtures/fake-host";
import * as booking from "@polaris-app/calendar/src/lib/booking";
import {
    DEFAULT_RULES,
    type BookingPageInput,
    type BookingRules
} from "@polaris-app/calendar/src/lib/scheduling-schemas";

const ZONE = "Europe/Madrid";
const TUESDAY = "2026-10-06";
const day = {
    from: new Date(`${TUESDAY}T00:00:00+02:00`),
    to: new Date(`${TUESDAY}T23:59:00+02:00`)
};
const madrid = (time: string) => new Date(`${TUESDAY}T${time}:00+02:00`).toISOString();
const closed: never[] = [];

function pageInput(calendarId: string, conflictIds: string[], rules: Partial<BookingRules> = {}): BookingPageInput {
    return {
        title: "Consultation",
        description: "",
        location: "Office",
        visibility: "public",
        calendarId,
        conflictIds,
        durationMinutes: 30,
        slotMinutes: 30,
        bufferBefore: 0,
        bufferAfter: 0,
        noticeMinutes: 0,
        maxPerDay: null,
        horizonDays: 30,
        timezone: ZONE,
        availability: {
            weekly: {
                "0": closed,
                "1": closed,
                "2": [{ from: "09:00", to: "12:00" }],
                "3": closed,
                "4": closed,
                "5": closed,
                "6": closed
            },
            overrides: {}
        },
        questions: [{ id: "topic1", label: "Topic", kind: "short", required: false, options: [] }],
        meetingLink: false,
        enabled: true,
        rules: { ...DEFAULT_RULES, ...rules }
    };
}

describe("booking pages at Calendly parity", () => {
    let alice: ReturnType<typeof addUser>;
    let calendar: string;
    let other: string;
    let granted: Map<string, Map<string, string>>;

    beforeEach(() => {
        world.resetWorld();
        scheduling.reset();
        Object.assign(host, { settingStore: { getSetting: async () => null } });
        granted = new Map();
        Object.assign(host.accessGrants, {
            grantedSubjects: async (userId: string) => granted.get(userId) ?? new Map()
        });
        alice = addUser({ name: "Alice", email: "alice@example.test" });
        calendar = world.addCalendar(alice.id, { timezone: ZONE });
        other = world.addCalendar(alice.id, { name: "Side job" });
        world.storeEvent(other, {
            summary: "Dentist",
            start: world.at(`${TUESDAY}T10:00:00`),
            end: world.at(`${TUESDAY}T11:00:00`)
        });
    });

    async function makePage(rules: Partial<BookingRules> = {}) {
        return booking.createBookingPage(alice as never, pageInput(calendar, [other], rules));
    }

    function request(slug: string, email: string, time: string, extra: Record<string, unknown> = {}) {
        return booking.requestBooking({
            slug,
            start: madrid(time),
            name: "Visitor",
            email,
            note: "",
            answers: { topic1: "Taxes" },
            timezone: ZONE,
            code: "",
            website: "",
            ...extra
        });
    }

    const tokenOf = (email: string) =>
        String(scheduling.rows("calendarBooking").find((row) => row.email === email)!.confirmToken);

    it("offers each length the page lists, and books the one picked", async () => {
        const page = await makePage({ durationOptions: [60] });
        const hour = await booking.publicSlotsWithAccess(page.slug, day, new Date(), "", "", 60);
        expect(Array.isArray(hour) && hour.map((slot) => slot.start)).toEqual([
            madrid("09:00"),
            madrid("11:00")
        ]);
        expect(await booking.publicSlotsWithAccess(page.slug, day, new Date(), "", "", 45)).toBeNull();
        await request(page.slug, "v@outside.test", "11:00", { durationMinutes: 60 });
        const row = scheduling.rows("calendarBooking")[0]!;
        expect((row.end as Date).getTime() - (row.start as Date).getTime()).toBe(60 * 60_000);
        await expect(
            request(page.slug, "w@outside.test", "09:00", { durationMinutes: 45 })
        ).rejects.toThrow(world.en("booking.durationGone"));
    });

    it("moves a booking keeping the length its visitor picked", async () => {
        const page = await makePage({ durationOptions: [60] });
        await request(page.slug, "v@outside.test", "11:00", { durationMinutes: 60 });
        const { manageToken } = await booking.confirmBooking(tokenOf("v@outside.test"));
        const offered = await booking.publicSlotsWithAccess(page.slug, day, new Date(), "", manageToken!, 60);
        expect(Array.isArray(offered) && offered.map((slot) => slot.start)).toEqual([madrid("09:00")]);
        const moved = await booking.rescheduleBooking(manageToken!, madrid("09:00"));
        expect(moved).toEqual({ start: madrid("09:00"), end: madrid("10:00") });
    });

    it("invites the guests a visitor adds, and refuses them where the page takes none", async () => {
        const open = await makePage({ guests: { allowed: true, max: 2 } });
        await request(open.slug, "v@outside.test", "09:00", { guests: ["Friend@Outside.test"] });
        await booking.confirmBooking(tokenOf("v@outside.test"));
        const event = world.eventIn(world.objectsIn(calendar)[0]);
        expect(event.attendees.map((attendee) => attendee.email)).toEqual([
            "v@outside.test",
            "friend@outside.test"
        ]);
        const shut = await makePage();
        await expect(
            request(shut.slug, "w@outside.test", "09:30", { guests: ["x@outside.test"] })
        ).rejects.toThrow(world.en("booking.guestsOff"));
    });

    it("says how many seats are left in a group slot", async () => {
        const page = await makePage({ seats: 3 });
        await request(page.slug, "v@outside.test", "09:00");
        const slots = await booking.publicSlots(page.slug, day);
        expect(slots?.find((slot) => slot.start === madrid("09:00"))?.seatsLeft).toBe(2);
        expect(slots?.find((slot) => slot.start === madrid("09:30"))?.seatsLeft).toBe(3);
    });

    it("hands the redirect the booking's details when the page passes them", async () => {
        const page = await makePage({ redirectUrl: "https://example.test/thanks?src=cal", redirectPassDetails: true });
        await request(page.slug, "v@outside.test", "09:00");
        const managed = await booking.bookingByToken(tokenOf("v@outside.test"));
        const url = new URL(managed!.redirectUrl);
        expect(url.searchParams.get("src")).toBe("cal");
        expect(url.searchParams.get("invitee_full_name")).toBe("Visitor");
        expect(url.searchParams.get("invitee_email")).toBe("v@outside.test");
        expect(url.searchParams.get("event_start_time")).toBe(madrid("09:00"));
        expect(url.searchParams.get("answer_1")).toBe("Taxes");
        expect(url.searchParams.get("assigned_to")).toBe("Alice");
    });

    it("books once through a single-use link, past an access code, then refuses it", async () => {
        const page = await makePage();
        await booking.updateBookingPage(alice as never, page.id, {
            ...pageInput(calendar, [other]),
            accessCode: "secret-code"
        });
        const link = await booking.createBookingLink(alice as never, page.id, "For Ana");
        const token = new URL(link.url).searchParams.get("once")!;
        expect((await booking.publicBookingPage(page.slug, token))?.locked).toBe(false);
        expect((await booking.publicBookingPage(page.slug))?.locked).toBe(true);
        await request(page.slug, "ana@outside.test", "09:00", { once: token });
        // A second hold through the same link waits on the first.
        await expect(request(page.slug, "bo@outside.test", "09:30", { once: token })).rejects.toThrow(
            world.en("booking.linkUsed")
        );
        expect((await booking.confirmBooking(tokenOf("ana@outside.test"))).status).toBe("confirmed");
        expect(scheduling.rows("calendarBookingLink")[0]!.usedAt).toBeInstanceOf(Date);
        expect((await booking.publicBookingPage(page.slug, token))?.once).toBe("used");
        await expect(request(page.slug, "bo@outside.test", "09:30", { once: token })).rejects.toThrow(
            world.en("booking.linkUsed")
        );
        const listed = await booking.listBookingLinks(alice as never, page.id);
        expect(listed[0]?.usedAt).not.toBeNull();
    });

    describe("with a second host", () => {
        let bob: ReturnType<typeof addUser>;

        beforeEach(() => {
            bob = addUser({ name: "Bob", email: "bob@example.test" });
            const own = world.addCalendar(bob.id, { timezone: ZONE });
            world.storeEvent(own, {
                summary: "Gym",
                start: world.at(`${TUESDAY}T09:00:00`),
                end: world.at(`${TUESDAY}T10:00:00`)
            });
        });

        async function teamPage(mode: "collective" | "roundRobin") {
            const page = await makePage();
            granted.set(bob.id, new Map([[page.id, "view"]]));
            return booking.updateBookingPage(
                alice as never,
                page.id,
                pageInput(calendar, [other], { hosts: { mode, userIds: [bob.id] } })
            );
        }

        it("refuses a host the page is not shared with", async () => {
            const page = await makePage();
            await expect(
                booking.updateBookingPage(
                    alice as never,
                    page.id,
                    pageInput(calendar, [other], { hosts: { mode: "collective", userIds: [bob.id] } })
                )
            ).rejects.toThrow(world.en("bookingPage.hostNotCoHost", { name: "Bob" }));
        });

        it("offers a collective page only when every host is free, and invites them all", async () => {
            const page = await teamPage("collective");
            const slots = await booking.publicSlots(page.slug, day);
            expect(slots?.map((slot) => slot.start)).toEqual([madrid("11:00"), madrid("11:30")]);
            await request(page.slug, "v@outside.test", "11:00");
            await booking.confirmBooking(tokenOf("v@outside.test"));
            const event = world.eventIn(world.objectsIn(calendar)[0]);
            expect(event.attendees.map((attendee) => attendee.email)).toContain("bob@example.test");
        });

        it("offers a round-robin time any host is free for, and gives it to that host", async () => {
            const page = await teamPage("roundRobin");
            const slots = await booking.publicSlots(page.slug, day);
            expect(slots?.map((slot) => slot.start)).toEqual([
                madrid("09:00"),
                madrid("09:30"),
                madrid("10:00"),
                madrid("10:30"),
                madrid("11:00"),
                madrid("11:30")
            ]);
            await request(page.slug, "v@outside.test", "10:00");
            expect(scheduling.rows("calendarBooking")[0]!.hostId).toBe(bob.id);
            await request(page.slug, "w@outside.test", "09:00");
            expect(scheduling.rows("calendarBooking")[1]!.hostId).toBeNull();
            // Bob holds 10:00, Alice is at the dentist: nobody is left for it.
            const after = await booking.publicSlots(page.slug, day);
            expect(after?.map((slot) => slot.start)).not.toContain(madrid("10:00"));
            expect(after?.map((slot) => slot.start)).toContain(madrid("10:30"));
            // Once Bob's share is gone he is no longer a host.
            granted.delete(bob.id);
            const alone = await booking.publicSlots(page.slug, day);
            expect(alone?.map((slot) => slot.start)).not.toContain(madrid("10:30"));
        });
    });

    it("sends each follow-up once, some hours after the meeting, filled in", async () => {
        const page = await makePage({
            followUps: [
                {
                    id: "thanks1",
                    afterMinutes: 120,
                    subject: "Thanks {{invitee_name}}",
                    body: "Thanks for {{event_name}} with {{host_name}}."
                }
            ]
        });
        await request(page.slug, "v@outside.test", "09:00");
        await booking.confirmBooking(tokenOf("v@outside.test"));
        expect(await booking.sendBookingFollowUps(new Date(madrid("10:00")))).toBe(0);
        const sent = fake.mails.length;
        expect(await booking.sendBookingFollowUps(new Date(madrid("11:31")))).toBe(1);
        const mail = fake.mails.at(-1)!;
        expect(fake.mails.length).toBe(sent + 1);
        expect(mail.to).toBe("v@outside.test");
        expect(mail.subject).toBe("Thanks Visitor");
        expect(mail.text).toContain("Thanks for Consultation with Alice.");
        expect(await booking.sendBookingFollowUps(new Date(madrid("12:00")))).toBe(0);
    });
});
