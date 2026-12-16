/**
 * A search asks every address of the host's networks, then looks for
 * controllers only where one can be, and tells a console from the Network
 * application by what each says before sign-in. Nothing real is reached: the
 * network is a fake source.
 */

import { describe, expect, it, vi } from "vitest";
import {
    FACTORY_ADDRESS,
    discoverNetwork,
    type DiscoverySource
} from "@/lib/router/discovery/service";
import type { UbntDevice } from "@/lib/router/discovery/ubnt";

const AP: UbntDevice = {
    mac: "02:00:5e:10:20:30",
    address: "10.0.0.7",
    addresses: ["10.0.0.7"],
    model: "U6-Lite",
    platform: "U6L",
    hostname: null,
    firmware: null,
    factoryDefault: true,
    uptimeSeconds: null
};

function source(overrides: Partial<DiscoverySource> = {}): DiscoverySource {
    return {
        hostNetworks: async () => ({
            networks: ["10.0.0.5/24"],
            gateway: "10.0.0.1",
            hostAddresses: ["10.0.0.5"],
            neighbors: [{ address: "10.0.0.1", mac: "02:00:5e:00:00:01" }]
        }),
        askUbnt: vi.fn(async () => [AP]),
        openPorts: vi.fn(async () => []),
        getText: vi.fn(async () => null),
        ...overrides
    };
}

describe("discoverNetwork", () => {
    it("asks the whole network, the broadcasts and the factory address", async () => {
        const fake = source();
        const result = await discoverNetwork(fake);
        const [targets] = vi.mocked(fake.askUbnt).mock.calls[0]!;
        expect(targets).toContain("10.0.0.7");
        expect(targets).toContain("10.0.0.255");
        expect(targets).toContain("255.255.255.255");
        expect(targets).toContain(FACTORY_ADDRESS);
        expect(targets).not.toContain("10.0.0.5");
        expect(result).toMatchObject({
            gateway: "10.0.0.1",
            gatewayMac: "02:00:5e:00:00:01",
            limited: false,
            controllers: []
        });
        expect(result.devices).toEqual([{ ...AP, isController: false }]);
    });

    it("probes the router, the devices and the host for controllers, and names each kind", async () => {
        const fake = source({
            openPorts: vi.fn(async () => [
                { address: "10.0.0.1", port: 443 },
                { address: "10.0.0.5", port: 8443 },
                { address: "10.0.0.7", port: 443 },
                { address: "10.0.0.9", port: 443 },
                { address: "10.0.0.11", port: 443 }
            ]),
            getText: vi.fn(async (url: string) => {
                if (url === "https://10.0.0.1:443/api/system")
                    return {
                        status: 200,
                        text: '{"name":"Fixture console","hardware":{"shortname":"UDR"}}'
                    };
                if (url === "https://10.0.0.1:443/proxy/network/status")
                    return {
                        status: 200,
                        text: '{"meta":{"rc":"ok","server_version":"9.0.114"}}'
                    };
                // A console that wants a sign-in there may still run it.
                if (url === "https://10.0.0.9:443/api/system")
                    return {
                        status: 200,
                        text: '{"name":"Fixture gateway","hardware":{"shortname":"UDMPRO"}}'
                    };
                if (url === "https://10.0.0.9:443/proxy/network/status")
                    return { status: 401, text: "" };
                // A status with no version is still the Network application.
                if (url === "https://10.0.0.11:443/api/system")
                    return {
                        status: 200,
                        text: '{"name":"Fixture cloud gateway","hardware":{"shortname":"UCGMAX"}}'
                    };
                if (url === "https://10.0.0.11:443/proxy/network/status")
                    return { status: 200, text: '{"meta":{"rc":"ok","up":true}}' };
                // A UNAS answers as a console, and its own web page where the
                // Network application would be: it adopts no access point.
                if (url === "https://10.0.0.7:443/api/system")
                    return {
                        status: 200,
                        text: '{"name":"Fixture storage","hardware":{"shortname":"UNASPRO"}}'
                    };
                if (url === "https://10.0.0.7:443/proxy/network/status")
                    return { status: 200, text: "<!doctype html><title>UniFi OS</title>" };
                if (url === "https://10.0.0.5:8443/status")
                    return {
                        status: 200,
                        text: '{"meta":{"rc":"ok","server_version":"8.0.24"}}'
                    };
                // An access point's own page is not a controller.
                return { status: 404, text: "" };
            })
        });
        const result = await discoverNetwork(fake);
        const [probed] = vi.mocked(fake.openPorts).mock.calls[0]!;
        expect(probed.map(({ address }) => address)).toEqual(
            expect.arrayContaining(["10.0.0.1", "10.0.0.7", "10.0.0.5"])
        );
        expect(result.controllers).toEqual([
            {
                address: "10.0.0.1",
                port: 443,
                kind: "console",
                name: "Fixture console",
                version: "9.0.114",
                network: true
            },
            {
                address: "10.0.0.5",
                port: 8443,
                kind: "application",
                name: null,
                version: "8.0.24",
                network: true
            },
            {
                address: "10.0.0.7",
                port: 443,
                kind: "console",
                name: "Fixture storage",
                version: null,
                network: false
            },
            {
                address: "10.0.0.9",
                port: 443,
                kind: "console",
                name: "Fixture gateway",
                version: null,
                network: true
            },
            {
                address: "10.0.0.11",
                port: 443,
                kind: "console",
                name: "Fixture cloud gateway",
                version: null,
                network: true
            }
        ]);
    });

    it("says it was limited when the host's network is not known", async () => {
        const fake = source({
            hostNetworks: async () => ({
                networks: [],
                gateway: null,
                hostAddresses: [],
                neighbors: []
            }),
            askUbnt: vi.fn(async () => [])
        });
        const result = await discoverNetwork(fake);
        expect(result.limited).toBe(true);
        expect(vi.mocked(fake.askUbnt).mock.calls[0]![0]).toEqual([
            "255.255.255.255",
            FACTORY_ADDRESS
        ]);
    });
});
