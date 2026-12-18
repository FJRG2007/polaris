/**
 * A second network (guests, captive portal, Wi-Fi) added to a router that already
 * holds an applied one. A router answers 400 to a file written into a directory that
 * does not exist, so the directory is made first; and a refused write is logged with
 * the router's own reason, without any secret.
 */

import * as fx from "../equipment/fixtures/replay";
import { EMPTY_WAN_PLAN } from "@/lib/router/equipment/wan";
import { afterEach, describe, expect, it, vi } from "vitest";
import { networkPlanSchema } from "@/lib/router/equipment/networks";
import { RouterOs, loggable } from "@/lib/router/equipment/routeros";
import { applyToRouter } from "@/lib/router/equipment/network-service";

const ROUTER_ID = "0b8f2b1e-6a31-4d1f-a0a4-5d6f9d3b7c11";

const main = {
    id: "main1",
    name: "PLR_MAIN",
    vlan: 30,
    cidr: "10.30.30.0/24",
    gateway: "10.30.30.1",
    dhcp: true,
    role: "trusted",
    internet: true,
    accessPorts: [],
    wifi: { ssid: "Home", security: "wpa2wpa3" },
    homeAutomation: true,
    polarisReach: true
};
const iot = {
    id: "iot1",
    name: "PLR_IOT",
    vlan: 10,
    cidr: "10.77.0.0/24",
    gateway: "10.77.0.1",
    dhcp: true,
    role: "iot",
    internet: true,
    accessPorts: [],
    wifi: { ssid: "Things", security: "wpa2" },
    polarisReach: true
};
const guest = {
    id: "guest1",
    name: "PLR_GUEST",
    vlan: 20,
    cidr: "10.88.0.0/24",
    gateway: "10.88.0.1",
    dhcp: true,
    role: "guest",
    internet: true,
    accessPorts: [],
    wifi: { ssid: "Guests", security: "wpa2" },
    polarisReach: true,
    portal: { mode: "both" }
};
const base = { bridge: "bridge-lan", trunkPorts: ["ether9"], serverPort: "ether9" };
const previous = networkPlanSchema.parse({ ...base, networks: [main, iot] });
const next = networkPlanSchema.parse({ ...base, networks: [main, iot, guest] });

/** A router that, like RouterOS 7, refuses a file whose directory is missing. */
function strictRouter() {
    const files: Record<string, string>[] = [];
    const transport = fx.replay(
        fx.on("POST", "/rest/execute", { body: { ret: "*2F" } }),
        fx.on("DELETE", "/rest/system/script/job/*2F", { status: 204 }),
        fx.on("GET", "/rest/system/resource", { body: fx.ROS_RESOURCE }),
        (request) => {
            if (!request.url.endsWith("/rest/file")) return undefined;
            if (request.method === "GET") return { body: files };
            if (request.method !== "PUT") return undefined;
            const body = JSON.parse(request.body!) as { name: string; type?: string };
            const folder = body.name.split("/").slice(0, -1).join("/");
            if (body.type !== "directory" && folder && !files.some((one) => one.name === folder))
                return {
                    status: 400,
                    body: { error: 400, message: "Bad Request", detail: "no such directory" }
                };
            files.push({ ".id": `*${files.length + 1}`, name: body.name, type: body.type ?? "file" });
            return { status: 201, body: { ".id": "*9" } };
        },
        fx.on("GET", "/rest/interface/list", { body: [{ ".id": "*2000010", name: "LAN" }] }),
        fx.on("GET", "/rest/interface/bridge", {
            body: [{ ".id": "*20", name: "bridge-lan", "vlan-filtering": "true" }]
        }),
        fx.on("GET", "/rest/ip/dns", { body: { "allow-remote-requests": "true" } }),
        (request) => (request.method === "GET" ? { body: [] } : undefined),
        (request) =>
            request.method === "PUT" ? { status: 201, body: { ".id": "*99" } } : undefined,
        (request) => (request.method === "PATCH" ? { body: {} } : undefined),
        (request) => (request.method === "DELETE" ? { status: 204 } : undefined)
    );
    const router = new RouterOs(
        { base: "https://192.0.2.1:443", username: "admin", password: "x" },
        transport
    );
    return { router, transport };
}

afterEach(() => vi.restoreAllMocks());

describe("adding PLR_GUEST (portal) on top of an applied PLR_MAIN and PLR_IOT", () => {
    it("makes the portal directory before writing a page into it", async () => {
        const { router, transport } = strictRouter();
        const outcome = await applyToRouter(
            router,
            next,
            "192.0.2.10",
            () => router,
            undefined,
            { plan: previous, wan: EMPTY_WAN_PLAN },
            null,
            ROUTER_ID
        );
        expect(outcome).toBe("applied");
        const writes = transport.sent
            .filter((one) => one.method === "PUT" && one.url.endsWith("/rest/file"))
            .map((one) => JSON.parse(one.body!) as { name: string; type?: string });
        expect(writes[0]).toEqual({ name: "polaris-portal-guest1", type: "directory" });
        expect(writes.length).toBeGreaterThan(1);
    });
});

describe("a refused write", () => {
    it("is logged with the router's reason and none of its secrets", async () => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const transport = fx.replay(() => ({
            status: 400,
            body: { error: 400, detail: "failure: already have such entry" }
        }));
        const router = new RouterOs(
            { base: "https://192.0.2.1:443", username: "admin", password: "x" },
            transport
        );
        await expect(
            router.add("/ip/hotspot/user", { name: "a", password: "hunter2" })
        ).rejects.toMatchObject({ code: "rejected" });
        const line = logged.mock.calls.flat().join(" ");
        expect(line).toContain("PUT /ip/hotspot/user");
        expect(line).toContain("already have such entry");
        expect(line).not.toContain("hunter2");
    });

    it("hides secrets in a body", () => {
        expect(loggable({ name: "x", x_passphrase: "p", script: "s" })).toBe(
            '{"name":"x","x_passphrase":"[hidden]","script":"[hidden]"}'
        );
    });
});
