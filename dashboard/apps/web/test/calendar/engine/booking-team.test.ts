/**
 * The pure pieces behind booking pages at Calendly parity: round-robin slots
 * across hosts, seats left, the prefill a link carries, the redirect details,
 * embed snippets, follow-up placeholders, the next round-robin host, and where
 * a routing form sends an answer.
 */

import { describe, expect, it } from "vitest";
import * as engine from "@polaris-app/calendar/src/engine";
import {
    durationsOf,
    embedSnippets,
    fillTemplate,
    pickHost,
    prefillOf,
    prefillQuery,
    redirectWithDetails
} from "@polaris-app/calendar/src/lib/booking-links";
import { carriedAnswers, routeFor } from "@polaris-app/calendar/src/lib/routing-model";
import type { BookingQuestion } from "@polaris-app/calendar/src/lib/scheduling-schemas";

const ZONE = "UTC";
const at = (time: string) => new Date(`2026-10-06T${time}:00Z`);
const base = {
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
            "0": [],
            "1": [],
            "2": [{ from: "09:00", to: "11:00" }],
            "3": [],
            "4": [],
            "5": [],
            "6": []
        },
        overrides: {}
    },
    now: at("00:00"),
    from: at("00:00"),
    to: at("23:00")
};

describe("round-robin slots", () => {
    it("offers a time any host is free for and names who", () => {
        const slots = engine.roundRobinSlots(base, [
            { id: "a", busy: [{ start: at("09:00"), end: at("10:00"), type: "BUSY" }], bookings: [] },
            { id: "b", busy: [], bookings: [{ start: at("10:30"), end: at("11:00") }] }
        ]);
        expect(slots.map((slot) => [slot.start.toISOString().slice(11, 16), slot.hosts])).toEqual([
            ["09:00", ["b"]],
            ["09:30", ["b"]],
            ["10:00", ["a", "b"]],
            ["10:30", ["a"]]
        ]);
    });

    it("counts every host's bookings against the page's daily cap", () => {
        const slots = engine.roundRobinSlots({ ...base, maxPerDay: 2 }, [
            { id: "a", busy: [], bookings: [{ start: at("09:00"), end: at("09:30") }] },
            { id: "b", busy: [], bookings: [{ start: at("09:30"), end: at("10:00") }] }
        ]);
        expect(slots).toEqual([]);
    });

    it("says how many seats a group slot has left", () => {
        const slots = engine.bookingSlots({
            ...base,
            seats: 3,
            busy: [],
            bookings: [{ start: at("09:00"), end: at("09:30") }]
        });
        expect(slots[0]).toMatchObject({ seatsLeft: 2 });
        expect(slots[1]).toMatchObject({ seatsLeft: 3 });
        expect(engine.bookingSlots({ ...base, busy: [], bookings: [] })[0]).not.toHaveProperty("seatsLeft");
    });
});

describe("picking the next round-robin host", () => {
    it("takes the host with the fewest bookings, then the one booked longest ago", () => {
        const load = new Map([
            ["a", { count: 2, last: 50 }],
            ["b", { count: 1, last: 90 }],
            ["c", { count: 1, last: 10 }]
        ]);
        expect(pickHost(["a", "b", "c"], load)).toBe("c");
        expect(pickHost(["a", "b"], load)).toBe("b");
        expect(pickHost(["a", "d"], load)).toBe("d");
        expect(pickHost([], load)).toBeNull();
    });
});

const questions: BookingQuestion[] = [
    { id: "topic1", label: "Topic", kind: "short", required: false, options: [] },
    { id: "plan1", label: "Plan", kind: "choice", required: true, options: ["Basic", "Pro"] },
    { id: "extras", label: "Extras", kind: "multi", required: false, options: ["A", "B"] },
    { id: "agree1", label: "Agree", kind: "checkbox", required: false, options: [] }
];

describe("prefill from the address", () => {
    it("reads Calendly's name, email and a1..aN, keeping only what each question accepts", () => {
        const prefill = prefillOf(
            { name: "  ana   lópez ", email: " Ana@Example.TEST ", a1: "Taxes", a2: "Gold", a3: "A,B,Z", a4: "true" },
            questions
        );
        expect(prefill).toEqual({
            name: "Ana López",
            email: "ana@example.test",
            answers: { topic1: "Taxes", extras: "A\nB", agree1: "yes" }
        });
    });

    it("joins first and last name, and drops an email that is not one", () => {
        expect(prefillOf({ first_name: "ana", last_name: "ruiz", email: "nope" }, [])).toEqual({
            name: "Ana Ruiz",
            email: "",
            answers: {}
        });
    });

    it("writes the query a routing form hands on, which reads back the same", () => {
        const query = prefillQuery({ name: "Ana", email: "ana@example.test" }, questions, { plan1: "Pro" });
        const params = Object.fromEntries(new URLSearchParams(query.slice(1)));
        expect(prefillOf(params, questions)).toEqual({
            name: "Ana",
            email: "ana@example.test",
            answers: { plan1: "Pro" }
        });
    });
});

describe("redirect details", () => {
    it("adds Calendly's parameter names and keeps what the address had", () => {
        const url = new URL(
            redirectWithDetails("https://example.test/thanks?utm=x", {
                eventName: "Intro",
                start: "2026-10-06T09:00:00.000Z",
                end: "2026-10-06T09:30:00.000Z",
                inviteeName: "Ana",
                inviteeEmail: "ana@example.test",
                assignedTo: "Bob",
                answers: ["Taxes", ""]
            })
        );
        expect(Object.fromEntries(url.searchParams)).toEqual({
            utm: "x",
            event_type_name: "Intro",
            event_start_time: "2026-10-06T09:00:00.000Z",
            event_end_time: "2026-10-06T09:30:00.000Z",
            assigned_to: "Bob",
            invitee_full_name: "Ana",
            invitee_email: "ana@example.test",
            answer_1: "Taxes"
        });
    });

    it("never turns a non-https address into a redirect", () => {
        const details = { eventName: "", start: "", end: "", inviteeName: "", inviteeEmail: "", assignedTo: "", answers: [] };
        expect(redirectWithDetails("javascript:alert(1)", details)).toBe("javascript:alert(1)");
    });
});

describe("embed snippets", () => {
    it("frames the embed address and escapes every value", () => {
        const { inline, popup } = embedSnippets("https://p.example.test/", "intro-ab12", `A "quoted" <b>`, "Book");
        expect(inline).toContain('src="https://p.example.test/cal/embed/book/intro-ab12"');
        expect(inline).toContain('title="A &quot;quoted&quot; &lt;b&gt;"');
        expect(popup).toContain('data-src="https://p.example.test/cal/embed/book/intro-ab12"');
        expect(popup).not.toContain("<b>");
        expect(popup).toMatch(/>Book<\/button>$/);
    });
});

describe("follow-up placeholders", () => {
    it("fills known fields and leaves anything else as written", () => {
        expect(
            fillTemplate("Hi {{ invitee_name }}, {{event_name}} {{unknown}}", {
                invitee_name: "Ana",
                event_name: "Intro",
                event_date: "",
                event_time: "",
                host_name: ""
            })
        ).toBe("Hi Ana, Intro {{unknown}}");
    });
});

describe("page lengths", () => {
    it("lists the page's own length with the extra ones, shortest first", () => {
        expect(durationsOf({ durationMinutes: 30, rules: { durationOptions: [60, 15, 30] } })).toEqual([15, 30, 60]);
    });
});

describe("routing forms", () => {
    const form = {
        questions,
        routes: [
            { questionId: "plan1", value: "pro", pageId: "page-pro" },
            { questionId: "extras", value: "B", pageId: "page-b" }
        ],
        fallbackPageId: null
    };

    it("sends the answer to the first rule that matches, ignoring case", () => {
        expect(routeFor(form, { plan1: "Pro", extras: "B" })).toEqual({ pageId: "page-pro", matched: true });
        expect(routeFor(form, { plan1: "Basic", extras: "A\nB" })).toEqual({ pageId: "page-b", matched: true });
        expect(routeFor(form, { plan1: "Basic" })).toEqual({ pageId: null, matched: false });
        expect(routeFor({ ...form, fallbackPageId: "page-any" }, {})).toEqual({ pageId: "page-any", matched: false });
    });

    it("hands each answer to the page's question with the same label", () => {
        const page: BookingQuestion[] = [
            { id: "zz11", label: "plan", kind: "short", required: false, options: [] },
            { id: "zz22", label: "Other", kind: "short", required: false, options: [] }
        ];
        expect(carriedAnswers(questions, page, { plan1: "Pro", topic1: "x" })).toEqual({ zz11: "Pro" });
    });
});
