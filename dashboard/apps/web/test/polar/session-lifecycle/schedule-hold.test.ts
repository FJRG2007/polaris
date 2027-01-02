import { describe, expect, it } from "vitest";
import { scheduleHold } from "@/lib/agents/session-schedule-input";

const base = { on: true, target: null, previous: null, lastRun: null };

describe("why a scheduled task is held", () => {
    it("names the session in the way", () => {
        const target = { id: "a", state: "waiting", retired: false };
        expect(scheduleHold({ ...base, target })?.reason).toBe("targetWaiting");
        expect(scheduleHold({ ...base, target: { ...target, state: "stopped" } })?.reason).toBe(
            "targetStopped"
        );
        expect(
            scheduleHold({ ...base, target: { ...target, state: "stopped", retired: true } })
        ).toBeNull();
        expect(scheduleHold({ ...base, previous: { id: "b", state: "working" } })).toEqual({
            reason: "previousRunning",
            sessionId: "b",
            detail: ""
        });
    });
    it("says what the last firing said, and nothing when off", () => {
        const lastRun = { status: "failed", error: "Sign in again." };
        expect(scheduleHold({ ...base, lastRun })?.detail).toBe("Sign in again.");
        expect(scheduleHold({ ...base, lastRun, on: false })).toBeNull();
        expect(scheduleHold({ ...base, lastRun: { status: "started", error: null } })).toBeNull();
    });
});
