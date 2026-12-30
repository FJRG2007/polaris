/**
 * The self-reverting window and the lock around it: a change left unconfirmed
 * keeps the router held until its own undo has had time to run, so a second
 * change cannot race the first one's rollback. Recorded replies only; no
 * hardware.
 */

import * as fx from "./fixtures/replay";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const settings = new Map<string, string>();

vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string | null) => {
        if (value === null) settings.delete(key);
        else settings.set(key, value);
    }
}));
vi.mock("@/lib/tls/managed-certificates", () => ({
    sealText: (value: string) => `sealed:${Buffer.from(value).toString("base64")}`,
    openText: (stored: string | null) =>
        stored?.startsWith("sealed:") ? Buffer.from(stored.slice(7), "base64").toString() : null
}));

const service = await import("@/lib/router/equipment/service");
const { applyNetworkPlan, ROLLBACK_SECONDS } =
    await import("@/lib/router/equipment/network-service");

const PIN = Array.from({ length: 32 }, () => "AB").join(":");

const routerInput = {
    kind: "routeros",
    name: "Core router",
    host: "192.168.88.1",
    port: null,
    scheme: "https",
    username: "admin",
    password: "s3cret pass",
    site: "",
    fingerprint: PIN.toLowerCase()
};

const plan = {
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
const wifiPasswords = { iot1: "a-long-passphrase" };

/** What `addEquipment` itself reads before it keeps the router. */
function addRouterTransport() {
    return fx.replay(
        fx.on("GET", "/rest/system/resource", { body: fx.ROS_RESOURCE }),
        fx.on("GET", "/rest/interface", { body: fx.ROS_INTERFACES }),
        fx.on("GET", "/rest/ip/address", { body: fx.ROS_ADDRESSES }),
        fx.on("GET", "/rest/ip/route", { body: fx.ROS_ROUTES }),
        fx.on("GET", "/rest/ip/dhcp-client", { body: fx.ROS_DHCP_CLIENTS })
    );
}

/** Everything `applyToRouter` needs to see a change through, but a dead confirm read. */
function unconfirmedTransport() {
    return fx.replay(
        fx.on("GET", "/rest/system/resource", {
            status: 500,
            body: { error: 500, message: "Internal Server Error" }
        }),
        fx.on("GET", "/rest/interface/list", { body: [{ ".id": "*2000010", name: "LAN" }] }),
        fx.on("GET", "/rest/interface/bridge", {
            body: [{ ".id": "*20", name: "bridge", "vlan-filtering": "false" }]
        }),
        fx.on("GET", "/rest/interface/bridge/port", {
            body: [{ ".id": "*21", interface: "ether5", bridge: "bridge" }]
        }),
        fx.on("GET", "/rest/ip/dns", { body: { "allow-remote-requests": "true" } }),
        fx.on("GET", "/rest/system/script/job", { body: [{ ".id": "*2F" }] }),
        (request) => (request.method === "GET" ? { body: [] } : undefined),
        fx.on("POST", "/rest/execute", { body: { ret: "*2F" } }),
        (request) =>
            request.method === "PUT" ? { status: 201, body: { ".id": "*99" } } : undefined,
        (request) => (request.method === "PATCH" ? { body: {} } : undefined)
    );
}

/** The same router, but reachable again: the confirm read, and the job's removal, succeed. */
function confirmedTransport() {
    return fx.replay(
        fx.on("GET", "/rest/system/resource", { body: fx.ROS_RESOURCE }),
        fx.on("GET", "/rest/interface/list", { body: [{ ".id": "*2000010", name: "LAN" }] }),
        fx.on("GET", "/rest/interface/bridge", {
            body: [{ ".id": "*20", name: "bridge", "vlan-filtering": "false" }]
        }),
        fx.on("GET", "/rest/interface/bridge/port", {
            body: [{ ".id": "*21", interface: "ether5", bridge: "bridge" }]
        }),
        fx.on("GET", "/rest/ip/dns", { body: { "allow-remote-requests": "true" } }),
        fx.on("GET", "/rest/system/script/job", { body: [{ ".id": "*2F" }] }),
        (request) => (request.method === "GET" ? { body: [] } : undefined),
        fx.on("POST", "/rest/execute", { body: { ret: "*2F" } }),
        fx.on("DELETE", "/rest/system/script/job/*2F", { status: 204 }),
        (request) =>
            request.method === "PUT" ? { status: 201, body: { ".id": "*99" } } : undefined,
        (request) => (request.method === "PATCH" ? { body: {} } : undefined)
    );
}

beforeEach(() => settings.clear());
afterEach(() => vi.useRealTimers());

describe("the hold around a change left unconfirmed", () => {
    it("refuses a second change while the router's own undo is still due, then allows one once it has run", async () => {
        const added = await service.addEquipment(routerInput, addRouterTransport());
        const input = { routerId: added.id, plan, wifiPasswords };

        // Fake timers from the start: the hold's own setTimeout has to be the one advanced below.
        vi.useFakeTimers();

        await expect(applyNetworkPlan(input, unconfirmedTransport())).rejects.toMatchObject({
            code: "unconfirmed"
        });

        // The router is still mid-rollback: a second tab's change must not race it.
        await expect(applyNetworkPlan(input, confirmedTransport())).rejects.toMatchObject({
            code: "locked"
        });

        vi.advanceTimersByTime((ROLLBACK_SECONDS + 15) * 1000);

        // The rollback window has passed: the router is no longer held.
        await expect(applyNetworkPlan(input, confirmedTransport())).resolves.toMatchObject({
            router: "applied"
        });
    });

    it("releases the router at once when the change itself was simply refused", async () => {
        const added = await service.addEquipment(routerInput, addRouterTransport());
        const input = { routerId: added.id, plan, wifiPasswords };

        await expect(
            applyNetworkPlan(
                input,
                fx.replay(() => ({ status: 400, body: { error: 400, message: "Bad Request" } }))
            )
        ).rejects.toMatchObject({ code: "rejected" });

        // No rollback was started: nothing to wait for.
        await expect(applyNetworkPlan(input, confirmedTransport())).resolves.toMatchObject({
            router: "applied"
        });
    });
});
