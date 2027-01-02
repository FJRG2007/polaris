/** When a machine's time limit warns, ends it, or leaves it alone. */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/setting-store", () => ({ getSetting: async () => null }));
vi.mock("@/lib/agents/session-runtime", () => ({ stopSession: vi.fn() }));
vi.mock("@/lib/agents/agent-notices", () => ({ noticeMachineEnded: vi.fn(), noticeMachineEnding: vi.fn() }));

import { hoursFor, limitStep } from "@/lib/agents/machine/limit";

const START = new Date("2027-01-01T00:00:00Z");
const at = (minutes: number) => new Date(START.getTime() + minutes * 60_000);
const machine = (over: object = {}) => ({ runFrom: START, pausedAt: null, limitWarnedAt: null, ...over });

describe("a machine's time limit", () => {
    it("never applies without one, asleep, or before it came up", () => {
        expect(limitStep(machine(), 0, true, at(10_000))).toBe("none");
        expect(limitStep(machine({ pausedAt: at(30) }), 1, true, at(600))).toBe("none");
        expect(limitStep(machine({ runFrom: null }), 1, true, at(600))).toBe("none");
    });

    it("warns fifteen minutes before, once", () => {
        expect(limitStep(machine(), 1, true, at(44))).toBe("none");
        expect(limitStep(machine(), 1, true, at(45))).toBe("warn");
        expect(limitStep(machine({ limitWarnedAt: at(45) }), 1, true, at(50))).toBe("none");
    });

    it("ends an idle one at the limit, and lets a turn finish for a while", () => {
        const warned = machine({ limitWarnedAt: at(45) });
        expect(limitStep(warned, 1, true, at(60))).toBe("stop");
        expect(limitStep(warned, 1, false, at(61))).toBe("none");
        expect(limitStep(warned, 1, false, at(90))).toBe("stop");
    });

    it("always warns first, even when the limit was set after it had passed", () => {
        expect(limitStep(machine(), 1, true, at(600))).toBe("warn");
        expect(limitStep(machine({ limitWarnedAt: at(600) }), 1, true, at(610))).toBe("none");
        expect(limitStep(machine({ limitWarnedAt: at(600) }), 1, true, at(615))).toBe("stop");
    });

    it("lets an environment ask for less than the administrator allows, never more", () => {
        expect(hoursFor(null, 8)).toBe(8);
        expect(hoursFor(0, 8)).toBe(8);
        expect(hoursFor(4, 8)).toBe(4);
        expect(hoursFor(24, 8)).toBe(8);
        expect(hoursFor(24, 0)).toBe(24);
    });
});
