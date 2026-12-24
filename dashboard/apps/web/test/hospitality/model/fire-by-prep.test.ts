/**
 * Fire by prep time: the longest dish of a course starts at once, a shorter one
 * waits the difference, so they finish together. Off by default, a product
 * with no prep time goes at once, and what is released is read from the stored
 * time, so it survives a restart.
 */

import { describe, expect, it } from "vitest";
import {
    fireByPrepAt,
    firesInMinutes,
    readPrepMinutes,
    readStationFire,
    released,
    releaseTimes,
    startedAt,
    MAX_PREP_MINUTES,
    type FireLine
} from "@polaris-app/hospitality/src/model/fire-by-prep";

const SENT = new Date("2026-12-16T20:00:00Z");
const at = (minutes: number) => new Date(SENT.getTime() + minutes * 60_000);
const fire = (id: string, prepMinutes: number | null, course = 1, on = true): FireLine => ({
    id,
    course,
    prepMinutes,
    fire: on
});

function random(seed: number) {
    let state = seed;
    return () => {
        state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
        return state / 4_294_967_296;
    };
}

describe("releaseTimes", () => {
    it("starts the longest at once and holds a shorter one for the difference", () => {
        const times = releaseTimes([fire("steak", 18), fire("salad", 4), fire("fries", 18)], SENT);
        expect(times.get("steak")).toEqual(SENT);
        expect(times.get("fries")).toEqual(SENT);
        expect(times.get("salad")).toEqual(at(14));
    });

    it("sends a line with no prep time at once, and does not count it in the longest", () => {
        const times = releaseTimes([fire("soup", 5), fire("bread", null), fire("steak", 15)], SENT);
        expect(times.get("bread")).toEqual(SENT);
        expect(times.get("soup")).toEqual(at(10));
    });

    it("sends everything at once when the station does not stagger", () => {
        const times = releaseTimes([fire("steak", 18, 1, false), fire("salad", 4, 1, false)], SENT);
        expect([...times.values()].every((t) => t.getTime() === SENT.getTime())).toBe(true);
    });

    it("staggers only among the lines taking part: a station that does not is not waited on", () => {
        const times = releaseTimes(
            [fire("pizza", 25, 1, false), fire("salad", 4), fire("soup", 8)],
            SENT
        );
        expect(times.get("soup")).toEqual(SENT);
        expect(times.get("salad")).toEqual(at(4));
        expect(times.get("pizza")).toEqual(SENT);
    });

    it("staggers each course on its own", () => {
        const times = releaseTimes(
            [fire("a", 10, 1), fire("b", 2, 1), fire("c", 6, 2), fire("d", 1, 2)],
            SENT
        );
        expect(times.get("b")).toEqual(at(8));
        expect(times.get("d")).toEqual(at(5));
        expect(times.get("c")).toEqual(SENT);
    });

    it("property: nothing is released before it is sent, the longest of a course goes at once, and every line finishes together", () => {
        for (let seed = 1; seed <= 300; seed++) {
            const next = random(seed);
            const lines = Array.from({ length: 1 + Math.floor(next() * 8) }, (_, i) =>
                fire(
                    `l${i}`,
                    next() < 0.2 ? null : 1 + Math.floor(next() * 40),
                    Math.floor(next() * 3),
                    next() < 0.8
                )
            );
            const times = releaseTimes(lines, SENT);
            expect(times.size).toBe(lines.length);
            for (const l of lines)
                expect(times.get(l.id)!.getTime(), `seed ${seed}`).toBeGreaterThanOrEqual(
                    SENT.getTime()
                );
            for (const course of new Set(lines.map((l) => l.course))) {
                const taking = lines.filter(
                    (l) => l.course === course && l.fire && l.prepMinutes !== null
                );
                if (taking.length === 0) continue;
                const finishes = taking.map(
                    (l) => times.get(l.id)!.getTime() + l.prepMinutes! * 60_000
                );
                expect(new Set(finishes).size, `seed ${seed} course ${course}`).toBe(1);
                const longest = Math.max(...taking.map((l) => l.prepMinutes!));
                expect(
                    taking
                        .filter((l) => l.prepMinutes === longest)
                        .every((l) => times.get(l.id)!.getTime() === SENT.getTime())
                ).toBe(true);
            }
        }
    });
});

describe("what is released", () => {
    it("reads it from the stored time alone, so a restart changes nothing", () => {
        expect(released(null, SENT.getTime())).toBe(true);
        expect(released(at(14), at(13).getTime())).toBe(false);
        expect(released(at(14), at(14).getTime())).toBe(true);
        expect(released(at(14).toISOString(), at(20).getTime())).toBe(true);
    });

    it("says how long a waiting line has left, never zero", () => {
        expect(firesInMinutes(at(14), SENT.getTime())).toBe(14);
        expect(firesInMinutes(at(14), at(13.2).getTime())).toBe(1);
        expect(firesInMinutes(at(14), at(14).getTime() - 1)).toBe(1);
    });

    it("counts a line's cooking from its release, not from the send", () => {
        expect(startedAt(SENT, at(14))).toEqual(at(14));
        expect(startedAt(SENT, null)).toEqual(SENT);
        expect(startedAt(at(5), at(2))).toEqual(at(5));
    });
});

describe("settings", () => {
    it("is off until turned on, and a station's own choice wins over the venue's", () => {
        expect(fireByPrepAt(undefined, false)).toBe(false);
        expect(fireByPrepAt("", true)).toBe(true);
        expect(fireByPrepAt("on", false)).toBe(true);
        expect(fireByPrepAt("off", true)).toBe(false);
    });

    it("reads a stored station choice and prep time safely", () => {
        expect(readStationFire("on")).toBe("on");
        expect(readStationFire("yes")).toBe("");
        expect(readStationFire(null)).toBe("");
        expect(readPrepMinutes(12)).toBe(12);
        expect(readPrepMinutes(12.9)).toBe(12);
        expect(readPrepMinutes(0)).toBeNull();
        expect(readPrepMinutes(-3)).toBeNull();
        expect(readPrepMinutes("9")).toBeNull();
        expect(readPrepMinutes(Number.NaN)).toBeNull();
        expect(readPrepMinutes(10_000)).toBe(MAX_PREP_MINUTES);
    });
});
