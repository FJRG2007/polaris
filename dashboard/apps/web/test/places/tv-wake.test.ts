import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tvControl = vi.hoisted(() => ({
    tvPower: vi.fn(),
    tvRead: vi.fn(),
    tvWake: vi.fn()
}));

vi.mock("@polaris/app-host", () => ({ host: { tvControl } }));

import { resetFollowing, withAddresses } from "../../../places/src/lib/driver-addresses";
import { useLocateNetwork } from "../../../places/src/lib/integrations/mac-locate";
import { DriverError } from "../../../places/src/lib/drivers/contract";
import { TV_STAYED_OFF, androidTvDriver } from "../../../places/src/lib/drivers/tv";

const credentials = { host: "192.168.1.20", cert: "c", key: "k" };
const target = [{ mac: "AA:BB:CC:DD:EE:FF", address: "192.168.1.20" }];
const quiet = () => new DriverError("The TV did not answer.", "unreachable");

afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
});

describe("switching on a TV that does not answer", () => {
    it("wakes it and sends the switch-on again", async () => {
        vi.useFakeTimers();
        tvControl.tvWake.mockResolvedValue(true);
        const retry = vi.fn().mockRejectedValueOnce(quiet()).mockResolvedValue(undefined);
        const done = androidTvDriver.wake!(target, retry);
        await vi.advanceTimersByTimeAsync(6_000);
        await done;
        expect(tvControl.tvWake).toHaveBeenCalledWith("192.168.1.20", "AA:BB:CC:DD:EE:FF");
        expect(retry).toHaveBeenCalledTimes(2);
    });

    it("says what to set on the TV when no packet can be sent", async () => {
        vi.useFakeTimers();
        tvControl.tvWake.mockResolvedValue(false);
        const retry = vi.fn().mockRejectedValue(quiet());
        for (const targets of [target, []]) {
            const done = expect(androidTvDriver.wake!(targets, retry)).rejects.toThrow(
                TV_STAYED_OFF
            );
            await vi.advanceTimersByTimeAsync(3_000);
            await done;
        }
        // Asked once more each time: the first press may have switched it on.
        expect(retry).toHaveBeenCalledTimes(2);
    });

    it("is done when the second ask finds it on, with no packet sent", async () => {
        vi.useFakeTimers();
        tvControl.tvWake.mockResolvedValue(false);
        const retry = vi.fn().mockResolvedValue(undefined);
        const done = androidTvDriver.wake!([], retry);
        await vi.advanceTimersByTimeAsync(3_000);
        await expect(done).resolves.toBeUndefined();
    });
});

describe("the power button of a TV that is off", () => {
    const press = (stored: Record<string, string>, action: "turn-on" | "turn-off" = "turn-on") =>
        withAddresses(androidTvDriver).act(
            { ...credentials, ...stored },
            { externalId: "tv", kind: "tv" },
            action
        );
    const refusal = (kind: string) => Object.assign(new Error("The TV did not answer."), { kind });
    const stored = { "host@mac": "AA:BB:CC:DD:EE:FF" };

    beforeEach(() => {
        resetFollowing();
        useLocateNetwork({
            neighbours: async () => new Map(),
            knock: async () => undefined,
            subnet: async () => [],
            settleMs: 0
        });
    });

    it("wakes it at the hardware address stored beside its IP", async () => {
        vi.useFakeTimers();
        tvControl.tvWake.mockResolvedValue(true);
        tvControl.tvPower
            .mockRejectedValueOnce(refusal("unreachable"))
            .mockResolvedValue(undefined);
        const done = press(stored);
        await vi.advanceTimersByTimeAsync(4_000);
        await done;
        expect(tvControl.tvWake).toHaveBeenCalledWith("192.168.1.20", "AA:BB:CC:DD:EE:FF");
        expect(tvControl.tvPower).toHaveBeenCalledTimes(2);
    });

    it("wakes one that was connected by its hardware address", async () => {
        vi.useFakeTimers();
        tvControl.tvWake.mockResolvedValue(false);
        const done = expect(press({ host: "AA:BB:CC:DD:EE:FF" })).rejects.toThrow(TV_STAYED_OFF);
        await vi.advanceTimersByTimeAsync(3_000);
        await done;
        expect(tvControl.tvWake).toHaveBeenCalledWith("", "AA:BB:CC:DD:EE:FF");
    });

    it("wakes nothing to switch off, or when the TV refused", async () => {
        vi.useFakeTimers();
        tvControl.tvPower.mockRejectedValueOnce(refusal("unreachable"));
        const off = expect(press(stored, "turn-off")).rejects.toMatchObject({ kind: "unreachable" });
        await vi.advanceTimersByTimeAsync(2_000);
        await off;
        tvControl.tvPower.mockRejectedValueOnce(refusal("refused"));
        const on = expect(press(stored)).rejects.toMatchObject({ kind: "refused" });
        await vi.advanceTimersByTimeAsync(2_000);
        await on;
        expect(tvControl.tvWake).not.toHaveBeenCalled();
    });
});

it("still says its silence means off once it is wrapped to follow addresses", () => {
    expect(withAddresses(androidTvDriver).silentWhenOff).toBe(true);
});

describe("a power press that fails while the TV switches anyway", () => {
    const press = (action: "turn-on" | "turn-off") =>
        androidTvDriver.act(credentials, { externalId: "tv", kind: "tv" }, action);
    const refusal = (kind: string) => Object.assign(new Error("The TV closed the connection."), { kind });

    it("is a success when the TV, read back, is in the state it was told", async () => {
        vi.useFakeTimers();
        tvControl.tvPower.mockRejectedValue(refusal("refused"));
        tvControl.tvRead.mockResolvedValue({ on: true });
        const done = press("turn-on");
        await vi.advanceTimersByTimeAsync(2_000);
        await expect(done).resolves.toBeUndefined();
    });

    it("counts a switch-off that dropped the line once the TV reads as off", async () => {
        vi.useFakeTimers();
        tvControl.tvPower.mockRejectedValue(refusal("unreachable"));
        tvControl.tvRead.mockResolvedValue({ on: false });
        const done = press("turn-off");
        await vi.advanceTimersByTimeAsync(2_000);
        await expect(done).resolves.toBeUndefined();
    });

    it("still fails when the TV, read back, did not switch", async () => {
        vi.useFakeTimers();
        tvControl.tvPower.mockRejectedValue(refusal("refused"));
        tvControl.tvRead.mockResolvedValue({ on: false });
        const done = expect(press("turn-on")).rejects.toThrow("The TV closed the connection.");
        await vi.advanceTimersByTimeAsync(2_000);
        await done;
    });

    it("leaves a switch-on that reached nothing to the wake, without waiting", async () => {
        tvControl.tvPower.mockRejectedValue(refusal("unreachable"));
        await expect(press("turn-on")).rejects.toMatchObject({ kind: "unreachable" });
        expect(tvControl.tvRead).not.toHaveBeenCalled();
    });
});
