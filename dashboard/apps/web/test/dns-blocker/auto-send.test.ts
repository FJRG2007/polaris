/**
 * The pass that sends devices to the filter on its own: once per router, again
 * after a failure, and not at all when told to leave DNS alone or while the
 * filter does not answer. Addresses are the documentation ranges.
 */

import { describe, expect, it, vi } from "vitest";
import { IpRefusal } from "@/lib/router/equipment/ros-ip-service";
import {
    forgetSends,
    RETRY_AFTER_MS,
    sendDevicesToFilter,
    type AutoSendSteps,
    type SendRecords
} from "@/lib/dns-blocker/auto-send";

function world(filter: string | null = "192.0.2.5") {
    const state = {
        records: {} as SendRecords,
        now: Date.parse("2026-01-01T00:00:00Z"),
        address: filter,
        keep: false
    };
    const send = vi.fn(async (_routerId: string, _address: string) => {});
    const steps: AutoSendSteps = {
        filter: async () => state.address,
        keep: async () => state.keep,
        routers: async () => ["r1"],
        read: async () => state.records,
        update: async (change) => {
            state.records = change(state.records);
        },
        send,
        now: () => state.now
    };
    return { state, send, steps, run: () => sendDevicesToFilter({}, steps) };
}

describe("sendDevicesToFilter", () => {
    it("sends a router once", async () => {
        const { run, send, state } = world();
        await run();
        await run();
        expect(send.mock.calls).toEqual([["r1", "192.0.2.5"]]);
        expect(state.records.r1?.failure).toBeNull();
    });

    it("sends again after a network is applied or the filter moves", async () => {
        const { run, send, state, steps } = world();
        await run();
        await forgetSends("r1", steps.update);
        await run();
        state.address = "192.0.2.6";
        await run();
        expect(send).toHaveBeenCalledTimes(3);
    });

    it("tries a failed router again later, and at once when asked", async () => {
        const { run, send, state, steps } = world();
        send.mockRejectedValue(new IpRefusal("filterNeedsUpdate"));
        await run();
        expect(state.records.r1?.failure).toBe("needsUpdate");
        await run();
        expect(send).toHaveBeenCalledTimes(1);
        state.now += RETRY_AFTER_MS;
        await run();
        send.mockResolvedValue(undefined);
        await sendDevicesToFilter({ retry: true }, steps);
        expect(send).toHaveBeenCalledTimes(3);
        expect(state.records.r1?.failure).toBeNull();
    });

    it("leaves DNS alone when told to, and forgets what was sent", async () => {
        const { run, send, state } = world();
        await run();
        state.keep = true;
        await run();
        expect(send).toHaveBeenCalledTimes(1);
        expect(state.records).toEqual({});
    });

    it("moves nobody while the filter does not answer", async () => {
        const { run, send, state } = world(null);
        await run();
        expect(send).not.toHaveBeenCalled();
        expect(state.records).toEqual({});
    });
});
