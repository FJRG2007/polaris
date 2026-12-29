/**
 * Applying a portal network keeps the confirm-or-revert safety: the login pages
 * are written first (harmless on their own), the Hotspot records go in under the
 * router's undo job, and pages of a removed portal are deleted only afterwards.
 * Recorded replies only; no hardware.
 */

import { vi, describe, expect, it } from "vitest";
import * as fx from "../equipment/fixtures/replay";
import { RouterOs } from "@/lib/router/equipment/routeros";
import { networkPlanSchema } from "@/lib/router/equipment/networks";
import { EMPTY_WAN_PLAN } from "@/lib/router/equipment/wan";
import { applyToRouter } from "@/lib/router/equipment/network-service";

const ROUTER_ID = "0b8f2b1e-6a31-4d1f-a0a4-5d6f9d3b7c11";

function plan(portal: object | null) {
    return networkPlanSchema.parse({
        bridge: "bridge",
        trunkPorts: ["ether5"],
        serverPort: "ether4",
        networks: [
            {
                id: "guest1",
                name: "Guests",
                vlan: 20,
                cidr: "10.99.20.0/24",
                gateway: "10.99.20.1",
                dhcp: true,
                role: "guest",
                internet: true,
                accessPorts: [],
                wifi: null,
                polarisReach: true,
                portal
            }
        ]
    });
}

function routerWith(files: Record<string, string>[] = []) {
    const transport = fx.replay(
        fx.on("POST", "/rest/execute", { body: { ret: "*2F" } }),
        fx.on("GET", "/rest/system/script/job", { body: [{ ".id": "*2F" }] }),
        fx.on("DELETE", "/rest/system/script/job/*2F", { status: 204 }),
        fx.on("GET", "/rest/system/resource", { body: fx.ROS_RESOURCE }),
        fx.on("GET", "/rest/file", { body: files }),
        fx.on("GET", "/rest/interface/list", { body: [{ ".id": "*2000010", name: "LAN" }] }),
        fx.on("GET", "/rest/interface/bridge", {
            body: [{ ".id": "*20", name: "bridge", "vlan-filtering": "false" }]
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

const label = (request: { method: string; url: string }) =>
    `${request.method} ${request.url.replace(/^.*\/rest/, "")}`;

// The domain the dashboard answers on is read from settings; not what is under test.
vi.mock("@/lib/router/portal/sign-in-host", () => ({ signInHost: async () => null }));

describe("applying a portal network", () => {
    it("writes the login pages, then the Hotspot under the undo job, then confirms", async () => {
        const { router, transport } = routerWith();
        const outcome = await applyToRouter(
            router,
            plan({ mode: "both" }),
            "192.0.2.10",
            () => router,
            undefined,
            undefined,
            null,
            ROUTER_ID
        );
        expect(outcome).toBe("applied");
        const steps = transport.sent.filter((one) => one.method !== "GET").map(label);
        const firstFile = steps.findIndex((step) => step === "PUT /file");
        const job = steps.findIndex((step) => step === "POST /execute");
        const hotspot = steps.findIndex((step) => step === "PUT /ip/hotspot");
        const profile = steps.findIndex((step) => step === "PUT /ip/hotspot/profile");
        expect(firstFile).toBeGreaterThanOrEqual(0);
        expect(firstFile).toBeLessThan(job);
        expect(job).toBeLessThan(profile);
        expect(profile).toBeLessThan(hotspot);
        expect(steps.at(-1)).toMatch(/^DELETE \/system\/script\/job\//);
        const login = transport.sent.find(
            (one) =>
                one.method === "PUT" &&
                one.url.endsWith("/rest/file") &&
                String(one.body).includes("polaris-portal-guest1/login.html")
        );
        expect(JSON.parse(login!.body!)).toMatchObject({
            name: "polaris-portal-guest1/login.html"
        });
        expect(JSON.parse(login!.body!).contents).toContain(`r=${ROUTER_ID}`);
    });

    it("puts the pages under flash/ on a router that keeps its files there", async () => {
        const { router, transport } = routerWith([
            { ".id": "*1", name: "flash", type: "directory" }
        ]);
        await applyToRouter(
            router,
            plan({ mode: "voucher" }),
            null,
            () => router,
            undefined,
            undefined,
            null,
            ROUTER_ID
        );
        const names = transport.sent
            .filter((one) => one.method === "PUT" && one.url.endsWith("/rest/file"))
            .map((one) => JSON.parse(one.body!) as { name: string; type?: string })
            .filter((one) => one.type !== "directory")
            .map((one) => one.name);
        expect(names.length).toBeGreaterThan(0);
        expect(names.every((name) => name.startsWith("flash/polaris-portal-guest1/"))).toBe(true);
        const profile = transport.sent.find(
            (one) => one.method === "PUT" && one.url.endsWith("/rest/ip/hotspot/profile")
        );
        expect(JSON.parse(profile!.body!)["html-directory"]).toBe("flash/polaris-portal-guest1");
    });

    it("touches no file and no Hotspot menu for a network without a portal", async () => {
        const { router, transport } = routerWith();
        await applyToRouter(
            router,
            plan(null),
            null,
            () => router,
            undefined,
            undefined,
            null,
            ROUTER_ID
        );
        expect(transport.sent.some((one) => one.url.includes("/rest/file"))).toBe(false);
        expect(transport.sent.some((one) => one.url.includes("/rest/ip/hotspot"))).toBe(false);
    });

    it("removes the pages of a portal that went away only after the change is confirmed", async () => {
        const { router, transport } = routerWith([
            { ".id": "*A", name: "polaris-portal-guest1", type: "directory" },
            { ".id": "*B", name: "polaris-portal-guest1/login.html", type: "file" },
            { ".id": "*C", name: "hotspot/login.html", type: "file" }
        ]);
        const previous = plan({ mode: "both" });
        await applyToRouter(
            router,
            plan(null),
            null,
            () => router,
            undefined,
            { plan: previous, wan: EMPTY_WAN_PLAN },
            null,
            ROUTER_ID
        );
        const steps = transport.sent.filter((one) => one.method !== "GET").map(label);
        const cancel = steps.findIndex((step) => step.startsWith("DELETE /system/script/job/"));
        const pages = steps.findIndex((step) => step === "DELETE /file/*B");
        expect(cancel).toBeGreaterThanOrEqual(0);
        expect(pages).toBeGreaterThan(cancel);
        // The router's own pages are never touched.
        expect(steps).not.toContain("DELETE /file/*C");
    });
});
