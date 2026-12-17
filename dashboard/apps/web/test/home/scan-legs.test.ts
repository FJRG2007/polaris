/**
 * The local scans of Places look through every network Polaris holds a leg on,
 * not only the server's own. The host API is replaced: the server is at
 * 192.168.1.5 and holds a leg at 10.20.0.2/24 (host.networkLegs.legNetworks).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

let lan: string | null = "192.168.1.5";
let legs: Array<{ network: string; address: string }> = [];

vi.mock("@polaris/app-host", () => ({
    host: {
        hostAddress: { getHostLanIp: async () => lan },
        networkLegs: { legNetworks: async () => legs }
    }
}));

const scanned: string[][] = [];
vi.mock("@polaris-app/places/src/lib/integrations/gree-api", async (original) => ({
    ...(await original<object>()),
    scanGree: async (targets: string[]) => {
        scanned.push([...targets]);
        return targets.includes("10.20.0.40")
            ? [{ address: "10.20.0.40", mac: "aabbcc112233", name: "Upstairs", model: "gree" }]
            : [];
    }
}));

const unit = await import("@polaris-app/places/src/lib/integrations/lan-unit");
const gree = await import("@polaris-app/places/src/lib/drivers/gree-local");
const { networkCidr } = await import("@/lib/router/equipment/leg-service");

beforeEach(() => {
    lan = "192.168.1.5";
    legs = [{ network: "10.20.0.0/24", address: "10.20.0.2" }];
    scanned.length = 0;
});

describe("the addresses a scan looks through", () => {
    it("are the server's own /24 and every leg's network, without the server's own addresses", async () => {
        const targets = await unit.subnetTargets();
        expect(targets).toContain("192.168.1.40");
        expect(targets).toContain("10.20.0.40");
        expect(targets).not.toContain("192.168.1.5");
        expect(targets).not.toContain("10.20.0.2");
        expect(targets).toHaveLength(253 + 253);
    });

    it("are the legs alone where the server's LAN address is not known", async () => {
        lan = null;
        expect(await unit.subnetTargets()).toHaveLength(253);
    });

    it("are the own network alone where there are no legs", async () => {
        legs = [];
        expect(await unit.subnetTargets()).toHaveLength(253);
    });

    it("say which leg an address is on, and nothing for the own network", async () => {
        const networkOf = await unit.legNetworkLookup();
        expect(networkOf("10.20.0.40")).toBe("10.20.0.0/24");
        expect(networkOf("192.168.1.40")).toBeNull();
        expect(networkOf("10.20.1.40")).toBeNull();
    });
});

describe("the network a leg is on", () => {
    it("is its address masked by its prefix", () => {
        expect(networkCidr("10.20.0.2", 24)).toBe("10.20.0.0/24");
        expect(networkCidr("172.16.37.9", 20)).toBe("172.16.32.0/20");
        expect(networkCidr("nope", 24)).toBeNull();
        expect(networkCidr("10.20.0.2", 0)).toBeNull();
    });
});

describe("Gree", () => {
    it("finds an air conditioner on another network by scanning that network too", async () => {
        const found = await gree.greeLocalDriver.discover!();
        expect(scanned[0]).toContain("10.20.0.40");
        expect(found).toEqual([
            expect.objectContaining({ name: "Upstairs", address: "10.20.0.40" })
        ]);
    });
});
