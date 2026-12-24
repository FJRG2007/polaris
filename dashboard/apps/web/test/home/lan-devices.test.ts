import { describe, expect, it, vi } from "vitest";

const cameras = vi.fn();
const devices = vi.fn();
const accounts = vi.fn();

vi.mock("@polaris/db", () => ({
    prisma: { camera: { findMany: cameras }, placeDevice: { findMany: devices } }
}));
vi.mock("../../../places/src/lib/access", () => ({ homeInstall: async () => ({ id: "install" }) }));
vi.mock("../../../places/src/lib/device-accounts", () => ({ listAccountAddresses: accounts }));

const { lanDevices } = await import("../../../places/src/lib/lan-devices");

const MAC = "CC:32:E5:42:72:D3";
const asked = [{ mac: MAC, ip: "10.77.0.110" }];
const row = { id: "c1", name: "Garage", address: "10.77.0.110", placeId: null };

describe("Places on the network", () => {
    it("matches a camera by hardware address, then by IP, never an IP handed on", async () => {
        accounts.mockResolvedValue([]);
        for (const hardwareAddress of [MAC, null]) {
            cameras.mockResolvedValue([{ ...row, hardwareAddress }]);
            expect(await lanDevices(asked)).toEqual([
                { mac: MAC, name: "Garage", type: "camera", href: "/places/cameras?open=c1" }
            ]);
        }
        cameras.mockResolvedValue([{ ...row, hardwareAddress: "AA:BB:CC:DD:EE:FF" }]);
        expect(await lanDevices(asked)).toEqual([]);
    });

    it("finds a device through its connection's address", async () => {
        cameras.mockResolvedValue([]);
        accounts.mockResolvedValue([
            { id: "a1", label: "Plug", addresses: [{ value: "10.77.0.110", mac: null }] }
        ]);
        devices.mockResolvedValue([
            { id: "d1", name: "Heater", kind: "outlet", accountId: "a1", placeId: "p1" }
        ]);
        expect(await lanDevices(asked)).toEqual([
            { mac: MAC, name: "Heater", type: "plug", href: "/places/devices?device=d1&place=p1" }
        ]);
    });

    it("names a hub after its connection", async () => {
        cameras.mockResolvedValue([]);
        accounts.mockResolvedValue([
            { id: "a1", label: "Hue", addresses: [{ value: MAC, mac: null }] }
        ]);
        devices.mockResolvedValue([
            { id: "d1", name: "A", kind: "light", accountId: "a1", placeId: null },
            { id: "d2", name: "B", kind: "sensor", accountId: "a1", placeId: null }
        ]);
        expect(await lanDevices(asked)).toEqual([
            { mac: MAC, name: "Hue", type: null, href: "/places/devices?account=a1" }
        ]);
    });
});
