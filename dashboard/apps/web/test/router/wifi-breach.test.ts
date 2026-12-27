/**
 * A leaked Wi-Fi password is refused by the server whatever the screen showed,
 * and an unreachable check service lets the change through exactly as it does
 * for an account password (the range lookup fails open, so it answers "not
 * breached"). The lookup is mocked; no network.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const range = vi.fn<(password: string) => Promise<boolean>>();
vi.mock("@/lib/pwned-passwords", () => ({
    passwordIsBreached: (password: string) => range(password)
}));
vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@polaris/ssh", () => ({ execCommand: vi.fn(), openSshClient: vi.fn() }));
vi.mock("@/lib/deploy/server-edge", () => ({ edgeLauncher: () => "sudo sh" }));
vi.mock("@/lib/setting-store", () => ({
    getSetting: vi.fn(async () => null),
    setSetting: vi.fn()
}));
vi.mock("@/lib/host-service", () => ({ getHostConnection: vi.fn() }));
vi.mock("@/lib/tls/managed-certificates", () => ({
    sealText: (value: string) => value,
    openText: (value: string | null) => value
}));

const { anyWifiPasswordBreached } = await import("@/lib/router/wifi-breach");
const { applyNetworkPlan } = await import("@/lib/router/equipment/network-service");
const { applyRouter, RouterRefusal } = await import("@/lib/router/service");
const { EquipmentRefusal } = await import("@/lib/router/equipment/service");

const ROUTER = "0190f1c2-0000-7000-8000-00000000000a";
const networkPlan = {
    bridge: "bridge",
    trunkPorts: ["ether5"],
    networks: [
        {
            id: "iot1",
            name: "Home automation",
            vlan: 30,
            cidr: "10.30.30.0/24",
            gateway: "10.30.30.1",
            dhcp: true,
            role: "iot",
            internet: false,
            accessPorts: [],
            wifi: { ssid: "Polaris IoT", security: "wpa2" },
            homeAutomation: true
        }
    ]
};

beforeEach(() => range.mockReset());

describe("anyWifiPasswordBreached", () => {
    it("is true when any password is known, asking once per distinct value", async () => {
        range.mockImplementation(async (password) => password === "password1234");
        expect(
            await anyWifiPasswordBreached(["fine-and-long", "password1234", "password1234"])
        ).toBe(true);
        expect(range).toHaveBeenCalledTimes(2);
    });

    it("is false when none is known, or when the service cannot be asked", async () => {
        range.mockResolvedValue(false);
        expect(await anyWifiPasswordBreached(["a-long-passphrase", ""])).toBe(false);
        expect(await anyWifiPasswordBreached([])).toBe(false);
    });
});

describe("applying a network plan", () => {
    it("refuses a leaked new Wi-Fi password before touching the router", async () => {
        range.mockResolvedValue(true);
        const attempt = applyNetworkPlan({
            routerId: ROUTER,
            plan: networkPlan,
            wifiPasswords: { iot1: "password1234" }
        });
        await expect(attempt).rejects.toBeInstanceOf(EquipmentRefusal);
        await expect(attempt).rejects.toMatchObject({ code: "wifiBreached" });
    });

    it("does not ask about a password for a network that does not broadcast", async () => {
        range.mockResolvedValue(true);
        const plan = { ...networkPlan, networks: [{ ...networkPlan.networks[0], wifi: null }] };
        // Gets past the breach check and fails later, on the unknown router.
        await expect(
            applyNetworkPlan({ routerId: ROUTER, plan, wifiPasswords: { iot1: "password1234" } })
        ).rejects.not.toMatchObject({ code: "wifiBreached" });
        expect(range).not.toHaveBeenCalled();
    });
});

describe("applying a host router plan", () => {
    const lan = {
        id: "0190f1c2-0000-7000-8000-000000000001",
        name: "Home",
        interface: "wlan0",
                    vlan: null,
        vlan: null,
        cidr: "10.77.0.0/24",
        address: "10.77.0.1",
        internet: true,
        isolated: false,
        reservations: [],
        wifi: { ssid: "Home", country: "ES", band: "5", password: "password1234" }
    };
    const plan = { wans: [{ interface: "eth0", vlan: null }], lans: [lan], forwards: [] };

    it("refuses a leaked Wi-Fi password", async () => {
        range.mockResolvedValue(true);
        const attempt = applyRouter(ROUTER, "owner", plan);
        await expect(attempt).rejects.toBeInstanceOf(RouterRefusal);
        await expect(attempt).rejects.toMatchObject({ code: "wifiBreached" });
    });
});

describe("the account password rules on a Wi-Fi password", () => {
    const attempt = (password: string) =>
        applyNetworkPlan({ routerId: ROUTER, plan: networkPlan, wifiPasswords: { iot1: password } });
    const machine = (password: string) =>
        applyRouter("host", "owner", {
            wans: [{ interface: "eth0", vlan: null }],
            forwards: [],
            lans: [
                {
                    id: "0190f1c2-0000-7000-8000-00000000000b",
                    name: "Home",
                    interface: "wlan0",
                    vlan: null,
                    cidr: "10.0.0.0/24",
                    address: "10.0.0.1",
                    internet: true,
                    isolated: false,
                    reservations: [],
                    wifi: { ssid: "Lighthouse", password, country: "ES", band: "5" }
                }
            ]
        });

    it.each([
        ["nine-char", "wifiShort"],
        ["polaris-iot-77", "wifiIdentity"]
    ])("refuses %s on network equipment", async (password, code) => {
        range.mockResolvedValue(false);
        await expect(attempt(password)).rejects.toMatchObject({ code });
    });

    it("refuses a short or name-derived one on a Linux router", async () => {
        range.mockResolvedValue(false);
        await expect(machine("nine-char")).rejects.toMatchObject({ code: "wifiShort" });
        await expect(machine("lighthouse-2030")).rejects.toMatchObject({ code: "wifiIdentity" });
    });
});
