/**
 * A device account's list takes seconds. A light switched from a key while it
 * was being read must keep the state the command set: the list holds the state
 * from before, and writing it back flipped the key and fired automations on a
 * change that never happened (BUG-0440).
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));

const { overtaken, withoutState } = await import("@polaris-app/places/src/lib/devices");

describe("a list overtaken by a command", () => {
    const listedFrom = new Date("2026-12-21T23:17:03.000Z");

    it("is overtaken when the state was written after the list began", () => {
        expect(overtaken(new Date("2026-12-21T23:17:04.000Z"), listedFrom)).toBe(true);
    });

    it("is not when the state is older, or was never written", () => {
        expect(overtaken(new Date("2026-12-21T23:17:02.000Z"), listedFrom)).toBe(false);
        expect(overtaken(null, listedFrom)).toBe(false);
    });

    it("keeps everything but what a command sets", () => {
        const kept = withoutState({
            state: "off",
            light: null,
            climate: null,
            air: null,
            appliance: null,
            doorState: "none",
            stateAt: listedFrom,
            online: true,
            reach: "local",
            batteryPercent: 80
        });
        expect(kept).toEqual({ online: true, reach: "local", batteryPercent: 80 });
    });
});
