/**
 * When a watched job is expected, and what late, missed and hung runs read as.
 */

import { describe, expect, it } from "vitest";
import { checkInput } from "../../src/lib/monitors/schemas";
import {
    checkinOutcome,
    expectation,
    isLate,
    missedSlots,
    type CheckinState
} from "../../src/lib/monitors/checkins";
import { monitorPayload, monitorValues } from "../../src/lib/monitors/form";

const at = (text: string) => new Date(`2026-03-${text}Z`);

/** Every day at 03:00 UTC, ten minutes of grace. */
const nightly = (over: Partial<CheckinState> = {}): CheckinState => ({
    cron: "0 3 * * *",
    timeZone: "UTC",
    intervalSec: 300,
    graceSec: 600,
    armedAt: at("10T00:00:00"),
    lastBeatAt: null,
    beatDown: false,
    runStartedAt: null,
    ...over
});

describe("a scheduled job", () => {
    it("waits for its time, is late within grace, then down", () => {
        expect(checkinOutcome(nightly(), at("10T02:00:00"))).toBeNull();
        expect(checkinOutcome(nightly(), at("10T03:05:00"))).toBeNull();
        expect(expectation(nightly(), at("10T03:05:00")).overdue).toBe("late");
        expect(checkinOutcome(nightly(), at("10T03:11:00"))?.error).toBe("noBeat");
    });

    it("counts a report just before its time for that time", () => {
        const ran = nightly({ lastBeatAt: at("10T02:59:50") });
        expect(checkinOutcome(ran, at("10T12:00:00"))?.ok).toBe(true);
        expect(expectation(ran, at("10T12:00:00")).nextAt).toEqual(at("11T03:00:00"));
    });

    it("follows the schedule's own time zone", () => {
        const state = nightly({ timeZone: "Europe/Madrid" });
        expect(expectation(state, at("10T00:00:00")).nextAt).toEqual(at("10T02:00:00"));
    });

    it("writes down each missed time once", () => {
        const slots = missedSlots(nightly(), null, at("12T04:00:00"));
        expect(slots).toEqual([at("10T03:00:00"), at("11T03:00:00"), at("12T03:00:00")]);
        expect(missedSlots(nightly(), slots[2]!, at("12T05:00:00"))).toEqual([]);
        expect(missedSlots(nightly(), slots[2]!, at("13T04:00:00"))).toEqual([at("13T03:00:00")]);
    });

    it("writes only the latest after a long silence", () => {
        const often = nightly({ cron: "", intervalSec: 60, graceSec: 0 });
        const slots = missedSlots(often, null, at("17T00:00:00"));
        expect(slots.length).toBeGreaterThan(15);
        expect(slots[0]!.getTime()).toBeGreaterThan(at("16T23:00:00").getTime());
    });

    it("stays down after a miss until something reports", () => {
        expect(checkinOutcome(nightly(), at("10T23:00:00"))?.ok).toBe(false);
        expect(expectation(nightly(), at("10T23:00:00"))).toEqual({
            nextAt: at("11T03:00:00"),
            overdue: "missed"
        });
        expect(isLate(nightly(), at("10T23:00:00"))).toBe(true);
        expect(isLate(nightly(), at("10T03:09:00"))).toBe(false);
    });

    it("is down when a run starts and does not finish within grace", () => {
        const running = nightly({ runStartedAt: at("10T03:00:00") });
        expect(checkinOutcome(running, at("10T03:09:00"))).toBeNull();
        expect(checkinOutcome(running, at("10T03:11:00"))?.error).toBe("noFinish");
        expect(missedSlots(running, null, at("10T05:00:00"))).toEqual([]);
        expect(isLate(running, at("10T05:00:00"))).toBe(false);
    });

    it("says what the job reported", () => {
        const failed = nightly({ lastBeatAt: at("10T03:01:00"), beatDown: true });
        expect(checkinOutcome(failed, at("10T04:00:00"))?.error).toBe("reportedDown");
    });
});

describe("the form", () => {
    const values = {
        ...monitorValues(null, "", "push"),
        name: "Backup",
        schedule: "cron" as const,
        cron: "0 3 * * *",
        timeZone: "Europe/Madrid"
    };

    it("sends a schedule, and refuses a broken one", () => {
        expect(checkInput.parse(monitorPayload(null, values))).toMatchObject({
            cron: "0 3 * * *",
            timeZone: "Europe/Madrid",
            failAfter: 1
        });
        for (const cron of ["61 * * * *", "every day"]) {
            expect(
                checkInput.safeParse(monitorPayload(null, { ...values, cron })).success
            ).toBe(false);
        }
    });

    it("keeps an interval monitor as it was", () => {
        const plain = checkInput.parse(
            monitorPayload(null, { ...values, schedule: "interval" })
        );
        expect(plain).toMatchObject({ kind: "push", cron: "", intervalSec: 300 });
        // What an older screen sends, with neither field.
        expect(
            checkInput.parse({ kind: "push", name: "Backup" })
        ).toMatchObject({ cron: "", timeZone: "UTC" });
    });
});
