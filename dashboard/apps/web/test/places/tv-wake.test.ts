import { afterEach, describe, expect, it, vi } from "vitest";

const tvControl = vi.hoisted(() => ({
    tvPower: vi.fn(),
    tvRead: vi.fn(),
    tvWake: vi.fn()
}));

vi.mock("@polaris/app-host", () => ({ host: { tvControl } }));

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
        tvControl.tvWake.mockResolvedValue(false);
        const retry = vi.fn();
        await expect(androidTvDriver.wake!(target, retry)).rejects.toThrow(TV_STAYED_OFF);
        await expect(androidTvDriver.wake!([], retry)).rejects.toThrow(TV_STAYED_OFF);
        expect(retry).not.toHaveBeenCalled();
    });

    it("writes a TV that stopped answering as off", async () => {
        tvControl.tvRead.mockResolvedValueOnce({
            name: "TV",
            model: "",
            on: true,
            volume: null,
            muted: null,
            apps: [],
            app: null,
            playing: null,
            keys: [],
            text: false
        });
        await androidTvDriver.list(credentials);
        tvControl.tvRead.mockRejectedValueOnce(
            Object.assign(new Error("The TV did not answer."), { kind: "unreachable" })
        );
        const failed = await androidTvDriver.list(credentials).catch((error) => error);
        expect(failed.reached).toMatchObject([{ state: "off", name: "TV" }]);
    });
});
