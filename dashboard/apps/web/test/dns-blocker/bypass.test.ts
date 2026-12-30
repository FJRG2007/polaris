/**
 * Following the routers' watch on the filter: announced once when it stays down,
 * again when it is back, and the rules taken off when the filter is turned off.
 */

import { describe, expect, it, vi } from "vitest";
import {
    ANNOUNCE_AFTER_MS,
    readBypassState,
    watchFilterBypass,
    type BypassRecords,
    type BypassSteps
} from "@/lib/dns-blocker/bypass";

const START = Date.parse("2026-01-01T00:00:00Z");

function world() {
    const state = {
        records: {} as BypassRecords,
        now: START,
        on: true,
        forced: true,
        down: false,
        unreachable: false
    };
    const steps: BypassSteps = {
        read: async () => state.records,
        write: async (records) => void (state.records = records),
        on: async () => state.on,
        routers: async () => [{ id: "r1", name: "Core router" }],
        state: async () => {
            if (state.unreachable) throw new Error("unreachable");
            return { forced: state.forced, watch: { down: state.down, downForMs: 0 } };
        },
        refresh: vi.fn(async () => undefined),
        remove: vi.fn(async () => undefined),
        announce: vi.fn(async () => undefined),
        now: () => state.now
    };
    return { state, steps };
}

describe("following the filter bypass", () => {
    it("announces an outage that lasts once, then the recovery once", async () => {
        const { state, steps } = world();
        state.down = true;
        await watchFilterBypass(steps);
        expect(steps.announce).not.toHaveBeenCalled();
        state.now += ANNOUNCE_AFTER_MS;
        await watchFilterBypass(steps);
        await watchFilterBypass(steps);
        expect(steps.announce).toHaveBeenCalledTimes(1);
        expect(await readBypassState(steps)).toEqual([
            { id: "r1", name: "Core router", since: new Date(START).toISOString() }
        ]);
        // A router that stops answering keeps what was known.
        state.unreachable = true;
        await watchFilterBypass(steps);
        state.unreachable = false;
        state.down = false;
        await watchFilterBypass(steps);
        await watchFilterBypass(steps);
        expect(vi.mocked(steps.announce).mock.calls.map(([kind]) => kind)).toEqual([
            "down",
            "back"
        ]);
        expect(state.records).toEqual({});
    });

    it("says nothing about an outage as short as an update", async () => {
        const { state, steps } = world();
        state.down = true;
        await watchFilterBypass(steps);
        state.down = false;
        await watchFilterBypass(steps);
        expect(steps.announce).not.toHaveBeenCalled();
    });

    it("takes the rules off a router when the filter is turned off", async () => {
        const { state, steps } = world();
        state.on = false;
        state.down = true;
        await watchFilterBypass(steps);
        expect(steps.remove).toHaveBeenCalledWith("r1");
        expect(steps.announce).not.toHaveBeenCalled();
        expect(steps.refresh).not.toHaveBeenCalled();
    });
});
