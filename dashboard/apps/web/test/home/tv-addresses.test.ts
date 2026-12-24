/** Which Places TVs an account is told the address of. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { tvsOnNetwork } from "@polaris-app/places/src/lib/tv-addresses";

const findDevices = vi.fn();
const placesReach = vi.fn();
const managesHome = vi.fn();

vi.mock("@polaris/db", () => ({
    prisma: {
        placeDevice: { findMany: (args: unknown) => findDevices(args) },
        placeDeviceAccount: { findMany: async () => [{ id: "a1" }] }
    }
}));
vi.mock("@polaris-app/places/src/lib/drivers/tv", () => ({ ANDROID_TV: "androidtv" }));
vi.mock("@polaris-app/places/src/lib/device-accounts", () => ({
    listAccountAddresses: async () => [
        { id: "a1", label: "TV", addresses: [{ value: "198.51.100.7", mac: null }] },
        { id: "a2", label: "Roku", addresses: [{ value: "198.51.100.9", mac: null }] }
    ]
}));
vi.mock("@polaris-app/places/src/lib/access", () => ({
    homeInstall: async () => ({ id: "i1" }),
    managesHome: () => managesHome()
}));
vi.mock("@polaris-app/places/src/lib/sharing", () => ({
    placesReach: () => placesReach(),
    reachesNothing: (reach: { everything: boolean; devices: Map<string, string> }) =>
        !reach.everything && reach.devices.size === 0
}));

const viewer = { id: "u1" } as never;

beforeEach(() => {
    vi.clearAllMocks();
    managesHome.mockResolvedValue(false);
    findDevices.mockResolvedValue([
        { id: "d1", name: "Living room", accountId: "a1" },
        { id: "d2", name: "Roku", accountId: "a2" }
    ]);
});

describe("tvsOnNetwork", () => {
    it("tells somebody with no reach nothing", async () => {
        placesReach.mockResolvedValue({ everything: false, devices: new Map() });
        expect(await tvsOnNetwork(viewer)).toEqual({ tvs: [], network: false });
        expect(findDevices).not.toHaveBeenCalled();
    });

    it("asks only for the devices a visitor was lent", async () => {
        placesReach.mockResolvedValue({ everything: false, devices: new Map([["d1", "use"]]) });
        await tvsOnNetwork(viewer);
        expect(findDevices.mock.calls[0]![0].where.id).toEqual({ in: ["d1"] });
    });

    it("answers Android TVs only", async () => {
        placesReach.mockResolvedValue({ everything: true, devices: new Map() });
        managesHome.mockResolvedValue(true);
        expect(await tvsOnNetwork(viewer)).toEqual({
            network: true,
            tvs: [{ id: "d1", name: "Living room", address: "198.51.100.7" }]
        });
        expect(findDevices.mock.calls[0]![0].where.id).toBeUndefined();
    });
});
