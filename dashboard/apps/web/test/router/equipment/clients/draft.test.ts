/** The restriction form: what it accepts is what the server's schema accepts. */

import { describe, expect, it } from "vitest";
import { restrictionSchema } from "@/lib/router/equipment/clients/shapes";
import {
    draftOf,
    limitOf,
    restrictionOf,
    sameLimit,
    sameRestriction
} from "@/app/(app)/router/clients/restriction-draft";

const blank = draftOf(null, null);

describe("restrictionOf", () => {
    it("is nothing at all for no restriction", () => {
        expect(restrictionOf(blank)).toEqual({ ok: true, value: null });
    });

    it("waits, without complaining, for addresses not typed yet", () => {
        expect(restrictionOf({ ...blank, scope: "destinations" })).toEqual({
            ok: false,
            incomplete: true,
            error: null
        });
    });

    it("names what is wrong once something is typed", () => {
        const base = { ...blank, scope: "destinations" as const };
        expect(restrictionOf({ ...base, destinations: "203.0.113.7\nnope" })).toMatchObject({
            error: "badDestination"
        });
        const nine = Array.from({ length: 9 }, (_, index) => `203.0.113.${index}`).join(" ");
        expect(restrictionOf({ ...base, destinations: nine })).toMatchObject({
            error: "tooManyDestinations"
        });
        expect(restrictionOf({ ...base, destinations: "203.0.113.999" })).toMatchObject({
            error: "badDestination"
        });
        const timed = { ...blank, scope: "internet" as const, scheduled: true };
        expect(restrictionOf({ ...timed, days: [] })).toMatchObject({ error: "badDays" });
        expect(restrictionOf({ ...timed, from: "22:00", to: "22:00" })).toMatchObject({
            error: "badTime"
        });
    });

    it("produces what the server takes, from commas, spaces or lines", () => {
        const checked = restrictionOf({
            ...blank,
            scope: "destinations",
            destinations: "203.0.113.7, 198.51.100.0/24\n192.0.2.1"
        });
        expect(checked.ok && restrictionSchema.safeParse(checked.value).success).toBe(true);
        expect(checked.ok && checked.value?.destinations).toEqual([
            "203.0.113.7",
            "198.51.100.0/24",
            "192.0.2.1"
        ]);
    });

    it("round-trips a restriction read back from the router", () => {
        const read = {
            scope: "internet" as const,
            destinations: [],
            schedule: { days: ["mon" as const, "fri" as const], from: "22:00", to: "07:00" }
        };
        const back = restrictionOf(draftOf(read, null));
        expect(back.ok && sameRestriction(back.value, read)).toBe(true);
    });
});

describe("limitOf", () => {
    it("is no cap when both are empty, and incomplete with one", () => {
        expect(limitOf(blank)).toEqual({ ok: true, value: null });
        expect(limitOf({ ...blank, down: "20" })).toMatchObject({ ok: false, incomplete: true });
    });

    it("takes whole megabits in range", () => {
        expect(limitOf({ ...blank, down: "20", up: "5" })).toEqual({
            ok: true,
            value: { down: 20, up: 5 }
        });
        expect(limitOf({ ...blank, down: "0", up: "5" })).toMatchObject({ error: "badLimit" });
        expect(limitOf({ ...blank, down: "20.5", up: "5" })).toMatchObject({ error: "badLimit" });
        expect(limitOf({ ...blank, down: "20", up: "10001" })).toMatchObject({ error: "badLimit" });
    });
});

describe("what counts as a change", () => {
    it("is the speeds and the days, not the order they are written in", () => {
        expect(sameLimit({ down: 20, up: 5 }, { up: 5, down: 20 })).toBe(true);
        expect(sameLimit({ down: 20, up: 5 }, { down: 5, up: 20 })).toBe(false);
        expect(sameLimit(null, null)).toBe(true);
        expect(sameLimit(null, { down: 20, up: 5 })).toBe(false);
        const on = (days: ("mon" | "fri")[]) => ({
            scope: "internet" as const,
            destinations: [],
            schedule: { days, from: "22:00", to: "07:00" }
        });
        expect(sameRestriction(on(["mon", "fri"]), on(["fri", "mon"]))).toBe(true);
        expect(sameRestriction(on(["mon"]), on(["fri"]))).toBe(false);
    });
});
