import { describe, expect, it } from "vitest";
import { QUIET_MS, StayAwake, UNATTENDED_MS } from "@/main/runner/stay-awake";
import type { RunnerFrame, ServerFrame } from "@/main/runner/connection";

const output = { type: "terminal.output", sessionId: "s1", seq: 0, data: "" } as RunnerFrame;
const started = (permissionMode: string) => ({ type: "session.start", sessionId: "s1", permissionMode }) as ServerFrame;

function bench(battery = false) {
    const state = { now: 0, held: 0, battery, look: () => undefined as void };
    const awake = new StayAwake({
        hold: () => {
            state.held += 1;
            return () => void (state.held -= 1);
        },
        onBattery: () => state.battery,
        now: () => state.now,
        every: (run) => {
            state.look = run;
            return () => undefined;
        }
    });
    const after = (ms: number) => {
        state.now += ms;
        state.look();
        return state.held;
    };
    return { awake, state, after };
}

describe("staying awake", () => {
    it("holds once while an agent works, and lets go when it has been quiet", () => {
        const { awake, state, after } = bench();
        awake.command(started("ask"));
        awake.sent(output);
        expect(state.held).toBe(1);
        expect(after(QUIET_MS - 1)).toBe(1);
        awake.sent(output);
        expect(after(QUIET_MS - 1)).toBe(1);
        expect(after(1)).toBe(0);
        awake.sent(output);
        expect(state.held).toBe(1);
    });

    it("waits out a plan's limit for a session that never asks, on mains power only", () => {
        const mains = bench();
        mains.awake.command(started("full"));
        expect(mains.after(UNATTENDED_MS - 1)).toBe(1);
        expect(mains.after(1)).toBe(0);
        const battery = bench(true);
        battery.awake.command(started("full"));
        expect(battery.after(QUIET_MS)).toBe(0);
    });

    it("lets go as soon as the last session ends or the app leaves", () => {
        const { awake, state } = bench();
        awake.command(started("full"));
        awake.sent({ type: "session.ended", sessionId: "s1", reason: "exited", exitCode: 0 } as RunnerFrame);
        expect(state.held).toBe(0);
        awake.sent(output);
        awake.clear();
        expect(state.held).toBe(0);
    });
});
