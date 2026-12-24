/**
 * Booking page rules as stored and as typed: an old page's "{}" reads as the
 * behavior it always had, bad values are refused, and the new question kinds
 * check their answers.
 */

import { describe, expect, it } from "vitest";
import {
    answersSchemaFor,
    bookingRulesSchema,
    DEFAULT_RULES,
    readRules,
    type BookingQuestion
} from "@polaris-app/calendar/src/lib/scheduling-schemas";

describe("booking rules", () => {
    it("reads a page made before the rules as every default", () => {
        expect(readRules("{}")).toEqual(DEFAULT_RULES);
        expect(readRules("not json")).toEqual(DEFAULT_RULES);
        expect(DEFAULT_RULES).toMatchObject({
            requiresApproval: false,
            seats: 1,
            maxPerWeek: null,
            allowCancel: true,
            allowReschedule: true,
            changeCutoffMinutes: 0,
            reminders: []
        });
    });

    it("refuses a range that ends before it starts and a plain-http redirect", () => {
        expect(
            bookingRulesSchema.safeParse({
                dateRange: { kind: "range", from: "2026-07-10", to: "2026-07-01" }
            }).success
        ).toBe(false);
        expect(bookingRulesSchema.safeParse({ redirectUrl: "http://example.test" }).success).toBe(
            false
        );
        expect(bookingRulesSchema.safeParse({ redirectUrl: "javascript:alert(1)" }).success).toBe(
            false
        );
        expect(bookingRulesSchema.safeParse({ redirectUrl: "https://example.test/thanks" }).success).toBe(
            true
        );
    });

    it("keeps only offered reminder times, at most three", () => {
        expect(bookingRulesSchema.safeParse({ reminders: [7] }).success).toBe(false);
        expect(bookingRulesSchema.safeParse({ reminders: [15, 60, 1440, 2880] }).success).toBe(false);
        expect(bookingRulesSchema.parse({ reminders: [60, 1440] }).reminders).toEqual([1440, 60]);
    });
});

describe("booking answers", () => {
    const questions: BookingQuestion[] = [
        { id: "phone001", label: "Phone", kind: "phone", required: true, options: [] },
        { id: "multi001", label: "Topics", kind: "multi", required: false, options: ["A", "B", "C"] },
        { id: "check001", label: "Terms", kind: "checkbox", required: true, options: [] },
        { id: "radio001", label: "Size", kind: "radio", required: false, options: ["S", "M"] }
    ];
    const schema = answersSchemaFor(questions);

    it("accepts well-formed answers and keeps choices in the page's order", () => {
        const parsed = schema.parse({
            phone001: "+34 600 000 000",
            multi001: "C\nA",
            check001: "yes",
            radio001: "M"
        });
        expect(parsed).toEqual({
            phone001: "+34 600 000 000",
            multi001: "A\nC",
            check001: "yes",
            radio001: "M"
        });
    });

    it("refuses a bad phone, an unknown choice and an unticked required box", () => {
        const result = schema.safeParse({ phone001: "call me", multi001: "Z", radio001: "XL" });
        expect(result.success).toBe(false);
        const paths = result.success ? [] : result.error.issues.map((issue) => issue.path[0]);
        expect(paths).toEqual(expect.arrayContaining(["phone001", "multi001", "check001", "radio001"]));
    });
});
