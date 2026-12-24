/**
 * The greeting during the instance's seasonal events: the event's own lines,
 * several of them, picked by the page load's seed so one reader sees one line
 * for the whole visit; the everyday lines outside an event or with the
 * decorations off. Fixture names only.
 */

import { describe, expect, it } from "vitest";
import * as greeting from "@/lib/polar/greeting";

const at = (iso: string) => new Date(iso);
const AUTUMN = at("2026-10-20T10:00:00");

describe("seasonal greetings", () => {
    it("uses the event's lines, plain and named, while it runs", () => {
        expect(greeting.greetingCandidates(AUTUMN, null, "halloween")).toEqual([
            "halloween.plain1",
            "halloween.plain2",
            "halloween.plain3"
        ]);
        expect(greeting.greetingCandidates(AUTUMN, "Fixture Person", "halloween")).toContain(
            "halloween.named2"
        );
        expect(greeting.greetingCandidates(at("2026-12-05T10:00:00"), null, "winter")).toHaveLength(
            3
        );
        expect(
            greeting.greetingCandidates(at("2027-01-10T10:00:00"), null, "lunarNewYear")
        ).toHaveLength(2);
    });

    it("keeps the everyday lines with no event, or one without words of its own", () => {
        for (const season of [null, "newYear", "unknown"]) {
            expect(greeting.greetingCandidates(AUTUMN, null, season)).toContain("any.plain1");
        }
    });

    it("lets Christmas itself speak over the winter event, with several lines", () => {
        const keys = greeting.greetingCandidates(
            at("2026-12-25T10:00:00"),
            "Fixture Person",
            "winter"
        );
        expect(keys).toEqual([
            "christmas.plain1",
            "christmas.plain2",
            "christmas.plain3",
            "christmas.named1",
            "christmas.named2"
        ]);
    });

    it("picks the same line for the same seed, and different seeds reach every line", () => {
        const context = { now: AUTUMN, name: "Fixture Person", seed: 7, season: "halloween" };
        expect(greeting.pickGreeting(context)).toEqual(greeting.pickGreeting(context));
        const seen = new Set(
            Array.from({ length: 10 }, (_, seed) => greeting.pickGreeting({ ...context, seed }).key)
        );
        expect(seen.size).toBe(5);
    });

    it("has every line it can pick in both languages", async () => {
        for (const locale of ["en-US", "es-ES"]) {
            const messages = (await import(`../../../messages/${locale}/polar.json`)).default as {
                greetings: Record<string, Record<string, string>>;
            };
            for (const season of ["halloween", "winter", "lunarNewYear", "christmas"]) {
                for (const key of greeting.greetingCandidates(
                    AUTUMN,
                    "Fixture Person",
                    season === "christmas" ? null : season
                )) {
                    const [group, line] = key.split(".");
                    expect(messages.greetings[group]?.[line], `${locale} ${key}`).toBeTruthy();
                }
            }
            const christmas = greeting.greetingCandidates(
                at("2026-12-25T10:00:00"),
                "Fixture Person"
            );
            for (const key of christmas) {
                const [group, line] = key.split(".");
                expect(messages.greetings[group]?.[line], `${locale} ${key}`).toBeTruthy();
            }
        }
    });
});
