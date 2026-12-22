/**
 * The TVs of Places offered to one account: all of them to somebody who lives in
 * the house, only the lent ones to a visitor, and the address to who manages it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const devices = vi.fn();
const reach = vi.fn();
const addresses = vi.fn();
let manages = true;

vi.mock("@polaris/db", () => ({ prisma: { placeDevice: { findMany: devices } } }));
vi.mock("../../../places/src/lib/drivers/tv", () => ({
    ANDROID_TV: "androidtv",
    ROKU_TV: "roku"
}));
vi.mock("../../../places/src/lib/access", () => ({
    homeInstall: async () => ({ id: "install" }),
    managesHome: async () => manages
}));
vi.mock("../../../places/src/lib/sharing", () => ({
    placesReach: reach,
    reachesNothing: (one: { everything: boolean; devices: Map<string, string> }) =>
        !one.everything && one.devices.size === 0
}));
vi.mock("../../../places/src/lib/device-accounts", () => ({
    listAccountAddresses: addresses
}));

const { televisions } = await import("../../../places/src/lib/televisions");
const user = { id: "u1" } as never;
const row = {
    id: "d1",
    name: "Living room TV",
    model: "98RM7L",
    placeId: "p1",
    place: { name: "Home" },
    account: { id: "a1", connection: "androidtv" }
};

beforeEach(() => {
    manages = true;
    devices.mockReset().mockResolvedValue([row]);
    addresses
        .mockReset()
        .mockResolvedValue([
            { id: "a1", label: "TV", addresses: [{ value: "192.0.2.7", mac: null }] }
        ]);
    reach.mockReset().mockResolvedValue({ everything: true, devices: new Map() });
});

describe("the TVs of Places", () => {
    it("lists them with their system, place, address and page", async () => {
        expect(await televisions(user)).toEqual([
            {
                id: "d1",
                name: "Living room TV",
                model: "98RM7L",
                platform: "android-tv",
                place: "Home",
                address: "192.0.2.7",
                href: "/places/devices?device=d1&place=p1"
            }
        ]);
        expect(devices.mock.calls[0]![0].where).toEqual({
            installedAppId: "install",
            kind: "tv",
            goneAt: null
        });
    });

    it("opens only the accounts of those TVs, and none when no TV has one", async () => {
        devices.mockResolvedValue([row, { ...row, id: "d2" }, { ...row, id: "d3", account: null }]);
        await televisions(user);
        expect(addresses.mock.calls).toEqual([["install", ["a1"]]]);
        addresses.mockClear();
        devices.mockResolvedValue([{ ...row, account: null }]);
        expect((await televisions(user))[0]!.address).toBeNull();
        expect(addresses).not.toHaveBeenCalled();
    });

    it("asks only for what a visitor was lent, and keeps the address from them", async () => {
        manages = false;
        reach.mockResolvedValue({ everything: false, devices: new Map([["d1", "view"]]) });
        expect((await televisions(user))[0]!.address).toBeNull();
        expect(addresses).not.toHaveBeenCalled();
        expect(devices.mock.calls[0]![0].where.id).toEqual({ in: ["d1"] });
    });

    it("reads nothing for somebody who reaches nothing", async () => {
        reach.mockResolvedValue({ everything: false, devices: new Map() });
        expect(await televisions(user)).toEqual([]);
        expect(devices).not.toHaveBeenCalled();
    });
});
