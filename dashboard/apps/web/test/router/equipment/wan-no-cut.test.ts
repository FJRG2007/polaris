/**
 * Managing the line that carries the internet never takes it down: a DHCP line on
 * its own is left to its lease, one Polaris already routes stays as it is, and a
 * line that goes away has its own default route back before Polaris's is removed.
 * Recorded replies only; no hardware.
 */

import * as fx from "./fixtures/replay";
import { describe, expect, it } from "vitest";
import { RouterOs } from "@/lib/router/equipment/routeros";
import { EMPTY_NETWORK_PLAN } from "@/lib/router/equipment/networks";
import { applyToRouter } from "@/lib/router/equipment/network-service";
import {
    dhcpScript,
    EMPTY_WAN_PLAN,
    touchesDhcpClient,
    wanPlanSchema,
    type WanPlan
} from "@/lib/router/equipment/wan";

const line = (id: string, port: string, probe: string, extra: object = {}) => ({
    id,
    name: id,
    interface: port,
    addressing: "dhcp",
    gateway: null,
    probe,
    weight: 1,
    ...extra
});
const main = line("main", "ether2", "1.0.0.1");
const backup = line("backup", "ether1", "9.9.9.9");
const planOf = (...lines: object[]): WanPlan => wanPlanSchema.parse({ mode: "failover", lines });

function routerWith(client: Record<string, string>, routes: Record<string, string>[] = []) {
    const transport = fx.replay(
        fx.on("POST", "/rest/execute", { body: { ret: "*2F" } }),
        fx.on("GET", "/rest/system/script/job", { body: [{ ".id": "*2F" }] }),
        fx.on("GET", "/rest/system/resource", { body: fx.ROS_RESOURCE }),
        fx.on("GET", "/rest/ip/dhcp-client", {
            body: [{ ".id": "*1", interface: "ether2", ...client }]
        }),
        fx.on("GET", "/rest/ip/route", { body: routes }),
        (request) => (request.method === "GET" ? { body: [] } : undefined),
        (request) =>
            request.method === "PUT" ? { status: 201, body: { ".id": "*99" } } : undefined,
        (request) => (request.method === "PATCH" ? { body: {} } : undefined),
        (request) => (request.method === "DELETE" ? { status: 204 } : undefined)
    );
    const router = new RouterOs(
        { base: "https://192.0.2.254:443", username: "admin", password: "x" },
        transport
    );
    const changes = () =>
        transport.sent
            .filter((one) => one.method !== "GET")
            .map((one) => `${one.method} ${one.url.replace(/^.*\/rest/, "")}`);
    return { router, changes };
}

const apply = (router: RouterOs, wan: WanPlan, previous: WanPlan) =>
    applyToRouter(router, EMPTY_NETWORK_PLAN, null, () => router, wan, {
        plan: EMPTY_NETWORK_PLAN,
        wan: previous
    });

const held = {
    gateway: "192.0.2.1",
    "add-default-route": "no",
    script: dhcpScript({ id: "main", interface: "ether2" })
};
const ownRoutes = [
    {
        ".id": "*A",
        comment: "polaris:wan:main:probe",
        "dst-address": "1.0.0.1/32",
        gateway: "192.0.2.1%ether2",
        scope: "10"
    },
    {
        ".id": "*B",
        comment: "polaris:wan:main:default",
        "dst-address": "0.0.0.0/0",
        gateway: "1.0.0.1",
        "target-scope": "11",
        "check-gateway": "ping",
        distance: "1"
    }
];

describe("the only line, on DHCP", () => {
    it("is managed without touching its DHCP client or any route", async () => {
        const { router, changes } = routerWith({
            gateway: "192.0.2.1",
            "add-default-route": "yes"
        });
        await apply(router, planOf(main), EMPTY_WAN_PLAN);
        expect(changes().filter((one) => /dhcp-client|\/ip\/route/.test(one))).toEqual([]);
        expect(changes()).toContain("PUT /ip/firewall/nat");
    });

    it("needs no lease, as nothing is routed through it", async () => {
        const { router } = routerWith({ "add-default-route": "yes" });
        await expect(apply(router, planOf(main), EMPTY_WAN_PLAN)).resolves.toBe("applied");
    });

    it("stays exactly as it is when Polaris already routes it", async () => {
        const { router, changes } = routerWith(held, ownRoutes);
        await apply(router, planOf(main), planOf(main));
        expect(changes().filter((one) => /dhcp-client|\/ip\/route/.test(one))).toEqual([]);
    });

    it("gets its own default route back before Polaris's is removed", async () => {
        const { router, changes } = routerWith(held, ownRoutes);
        await apply(router, EMPTY_WAN_PLAN, planOf(main));
        const sent = changes();
        const back = sent.indexOf("PATCH /ip/dhcp-client/*1");
        expect(back).toBeGreaterThan(-1);
        expect(back).toBeLessThan(sent.indexOf("DELETE /ip/route/*A"));
        expect(back).toBeLessThan(sent.indexOf("DELETE /ip/route/*B"));
    });
});

describe("a fixed line that gives way to a DHCP one", () => {
    const fixed = planOf({ ...backup, addressing: "static", gateway: "198.51.100.1" });
    const routes = [
        { ...ownRoutes[0]!, comment: "polaris:wan:backup:probe", gateway: "198.51.100.1" },
        { ...ownRoutes[1]!, comment: "polaris:wan:backup:default", gateway: "9.9.9.9" }
    ];

    it("is kept while the DHCP line has no lease, or no DHCP client at all", async () => {
        for (const client of [{ "add-default-route": "yes" }, { interface: "ether7" }]) {
            const { router, changes } = routerWith(client, routes);
            await expect(apply(router, planOf(main), fixed)).rejects.toMatchObject({
                code: "wanNoGateway"
            });
            expect(changes()).toEqual([]);
        }
    });

    it("leaves the route to the lease when the lease installs one", async () => {
        const { router, changes } = routerWith(
            { gateway: "192.0.2.1", "add-default-route": "yes" },
            routes
        );
        await apply(router, planOf(main), fixed);
        expect(
            changes()
                .filter((one) => /dhcp-client|\/ip\/route/.test(one))
                .sort()
        ).toEqual(["DELETE /ip/route/*A", "DELETE /ip/route/*B"]);
    });

    it("is replaced by a route of Polaris's when the lease installs none", async () => {
        const { router, changes } = routerWith(
            { gateway: "192.0.2.1", "add-default-route": "no" },
            routes
        );
        await apply(router, planOf(main), fixed);
        expect(changes().filter((one) => one === "PUT /ip/route")).toHaveLength(2);
        expect(changes()).toContain("PATCH /ip/dhcp-client/*1");
    });

    it("is refused on the same port too, before anything is written", async () => {
        const { router, changes } = routerWith({}, ownRoutes);
        const was = planOf({ ...main, addressing: "static", gateway: "192.0.2.1" });
        await expect(apply(router, planOf(main), was)).rejects.toMatchObject({
            code: "wanNoGateway"
        });
        expect(changes()).toEqual([]);
    });
});

describe("a second line", () => {
    it("has the new routes in place before the DHCP client gives its own up", async () => {
        const { router, changes } = routerWith({
            gateway: "192.0.2.1",
            "add-default-route": "yes"
        });
        const fixed = { ...backup, addressing: "static", gateway: "198.51.100.1" };
        await apply(router, planOf(main, fixed), planOf(main));
        const sent = changes();
        expect(sent.indexOf("PATCH /ip/dhcp-client/*1")).toBeGreaterThan(
            sent.lastIndexOf("PUT /ip/route")
        );
    });
});

describe("the warning before applying", () => {
    it("is for changes that write to a line's DHCP client, and only those", () => {
        expect(touchesDhcpClient(EMPTY_WAN_PLAN, planOf(main))).toBe(false);
        expect(touchesDhcpClient(planOf(main), planOf({ ...main, name: "Fiber" }))).toBe(false);
        expect(touchesDhcpClient(planOf(main, backup), planOf(backup, main))).toBe(false);
        expect(touchesDhcpClient(planOf(main), planOf(main, backup))).toBe(true);
        expect(touchesDhcpClient(planOf(main, backup), planOf(main))).toBe(true);
        expect(touchesDhcpClient(planOf(main), EMPTY_WAN_PLAN)).toBe(true);
        const fixed = { ...main, addressing: "static", gateway: "192.0.2.1" };
        expect(touchesDhcpClient(planOf(fixed), planOf(main))).toBe(true);
        expect(touchesDhcpClient(planOf(main), planOf({ ...main, peerDns: false }))).toBe(true);
    });
});
