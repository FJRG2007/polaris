/** Casting to a TV Places knows, including one in standby that answers no sweep. */

import type { TvUnit } from "@/lib/cast/discovery";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const net = vi.hoisted(() => ({
    discoverUnits: vi.fn(),
    discoverAt: vi.fn(),
    appTvs: vi.fn(),
    powerOnAppTv: vi.fn(),
    load: vi.fn()
}));

vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "k".repeat(64) }) }));
vi.mock("@/lib/mcp/acting-user", () => ({ actingUser: async (id: string) => ({ id }) }));
vi.mock("@/lib/app-extensions/registry", () => ({ appTvs: net.appTvs, powerOnAppTv: net.powerOnAppTv }));
vi.mock("@/lib/app-bundles/code", () => ({
    findAppRoute: () => ({
        params: {},
        load: async () => ({ GET: () => new Response("x", { headers: { "content-type": "video/mp4" } }) })
    })
}));
vi.mock("next/server", () => ({ NextRequest: Request }));
vi.mock("@/lib/cast/discovery", () => ({
    discoverUnits: net.discoverUnits,
    discoverAt: net.discoverAt,
    hostAddresses: async () => [{ address: "192.168.1.2" }],
    pickLocalAddress: () => "192.168.1.2"
}));
vi.mock("@/lib/cast/transports", () => {
    const transport = () => ({ load: net.load, stop: async () => undefined, close: () => undefined });
    return { castTransport: transport, dlnaTransport: transport };
});

const { castDevices, startCast } = await import("@/lib/cast/cast-service");

const viewer = { id: "u1" } as never;
const tv = { id: "d1", name: "Smart TV Pro", address: "192.168.1.20" };
const awake: TvUnit = {
    name: "Google TV",
    model: "Pro",
    manufacturer: "",
    address: tv.address,
    protocols: ["cast", "androidtv"],
    renderer: null
};
const start = (userId = "u1") =>
    startCast({ userId, deviceId: tv.address, title: "Film", source: { kind: "app", path: "/api/places/x", live: false } as never });

beforeEach(() => {
    net.appTvs.mockResolvedValue({ tvs: [tv], network: true });
    net.discoverUnits.mockResolvedValue([]);
    net.discoverAt.mockResolvedValue(awake);
    net.powerOnAppTv.mockResolvedValue({});
    net.load.mockResolvedValue(undefined);
});

afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
});

describe("the list of devices", () => {
    it("holds a Places TV that answered nothing, marked asleep", async () => {
        expect(await castDevices(viewer)).toEqual([
            { id: tv.address, name: tv.name, model: "", transport: null, network: null, asleep: true }
        ]);
        expect(net.appTvs).toHaveBeenCalledWith(viewer);
    });

    it("names an answering one as Places does, once", async () => {
        net.discoverUnits.mockResolvedValue([awake]);
        expect(await castDevices(viewer)).toEqual([
            { id: tv.address, name: tv.name, model: "Pro", transport: "cast", network: null }
        ]);
    });
});

describe("starting on a Places TV", () => {
    it("switches an asleep one on once, waits for it and starts", async () => {
        vi.useFakeTimers();
        net.discoverAt.mockResolvedValueOnce(null).mockResolvedValue(awake);
        const done = start();
        await vi.advanceTimersByTimeAsync(2_000);
        expect((await done).deviceName).toBe(tv.name);
        expect(net.powerOnAppTv).toHaveBeenCalledTimes(1);
        expect(net.powerOnAppTv).toHaveBeenCalledWith({ id: "u1" }, "d1");
        expect(net.discoverAt).toHaveBeenCalledTimes(2);
        expect(net.load).toHaveBeenCalledTimes(1);
    });

    it("never switches on one that already answers", async () => {
        net.discoverUnits.mockResolvedValue([awake]);
        await start("u2");
        expect(net.powerOnAppTv).not.toHaveBeenCalled();
        expect(net.discoverAt).not.toHaveBeenCalled();
    });

    it("refuses when the woken TV offers neither Cast nor DLNA", async () => {
        vi.useFakeTimers();
        net.discoverAt.mockResolvedValue({ ...awake, protocols: ["androidtv"] });
        const done = expect(start()).rejects.toMatchObject({ code: "cannotReceive" });
        await vi.advanceTimersByTimeAsync(30_000);
        await done;
        expect(net.powerOnAppTv).toHaveBeenCalledTimes(1);
        expect(net.load).not.toHaveBeenCalled();
    });

    it("says what Places said when it could not be switched on", async () => {
        net.powerOnAppTv.mockResolvedValue({ error: "The TV did not come on." });
        await expect(start()).rejects.toThrow("The TV did not come on.");
        expect(net.discoverAt).not.toHaveBeenCalled();
    });

    it("refuses when no installed app can switch it on", async () => {
        net.powerOnAppTv.mockResolvedValue(null);
        await expect(start()).rejects.toMatchObject({ code: "cannotTurnOn" });
    });
});
