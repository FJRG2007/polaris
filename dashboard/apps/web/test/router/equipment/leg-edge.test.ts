/**
 * The edge route that holds devices on isolated networks to the dashboard: what
 * it matches and outranks, and that the daemon is never asked for an https door
 * the route does not cover.
 */

import { parse } from "yaml";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LEG_ROUTE_PRIORITY, renderLegRoute } from "@/lib/router/equipment/leg-edge";
import { applyLegs, syncLegDoors, type LegsDaemon } from "@/lib/router/equipment/leg-service";
import { networkPlanSchema } from "@/lib/router/equipment/networks";

const calls = vi.hoisted(() => ({
    log: [] as string[],
    write: vi.fn(),
    plans: [] as unknown[]
}));
vi.mock("@/lib/traefik-dynamic", () => ({ writeDynamicFile: calls.write }));
vi.mock("@/lib/domain-edge", () => ({ dashboardOrigin: () => "http://web:3000" }));
vi.mock("@/lib/router/equipment/service", () => ({
    storedEquipment: async () => calls.plans.map((_, id) => ({ id: String(id), kind: "routeros" }))
}));
vi.mock("@/lib/router/equipment/network-service", () => ({
    storedPlan: async (id: string) => calls.plans[Number(id)]
}));

const plan = networkPlanSchema.parse({
    bridge: "bridge",
    serverPort: "ether3",
    trunkPorts: [],
    networks: [
        {
            id: "cam1",
            name: "Cameras",
            vlan: 40,
            cidr: "10.99.40.0/24",
            gateway: "10.99.40.1",
            dhcp: true,
            role: "iot",
            internet: false,
            accessPorts: [],
            wifi: null,
            polarisReach: true
        }
    ]
});
const none = { networks: [], serverPort: null };

const daemon = (over: Partial<LegsDaemon> = {}): LegsDaemon => ({
    health: async () => ({}),
    setNetworkLegs: vi.fn(async (legs) => {
        calls.log.push(`send ${legs.map((leg) => `${leg.vlan}:${leg.edge === true}`).join(",")}`);
        return {};
    }),
    networkLegs: async () => null,
    ...over
});

beforeEach(() => {
    calls.log.length = 0;
    calls.plans = [plan];
    calls.write.mockReset().mockImplementation(async (_file: string, content: string) => {
        calls.log.push(`route ${content.match(/ClientIP\(`[^`]+`\)/g)?.join(" ") ?? "none"}`);
    });
});

describe("the route", () => {
    it("sends every request from the isolated subnets to the dashboard", () => {
        const text = renderLegRoute(["10.99.40.0/24", "192.168.50.0/24"], "http://web:3000");
        expect(parse(text).http).toEqual({
            routers: {
                "polaris-isolated-networks": {
                    rule: "ClientIP(`10.99.40.0/24`) || ClientIP(`192.168.50.0/24`)",
                    entryPoints: ["websecure"],
                    priority: LEG_ROUTE_PRIORITY,
                    service: "polaris-isolated-networks",
                    tls: {}
                }
            },
            services: {
                "polaris-isolated-networks": {
                    loadBalancer: { servers: [{ url: "http://web:3000" }] }
                }
            }
        });
    });

    it("outranks app and hostname routers and yields to Polaris's path routers", () => {
        expect(LEG_ROUTE_PRIORITY).toBeGreaterThan(60);
        expect(LEG_ROUTE_PRIORITY).toBeLessThan(100);
    });

    it("has no router when there is no such network", () => {
        expect(parse(renderLegRoute([], "http://web:3000"))).toBeNull();
    });

    it.each(["10.99.40.2/24", "10.99.40.0", "10.0.0.0/0", "fe80::/64", "10.0.0.0/8`) || Host(`x"])(
        "refuses %s",
        (network) => {
            expect(() => renderLegRoute([network], "http://web:3000")).toThrow("bad network");
        }
    );
});

describe("the route and the door", () => {
    it("is written before the daemon is asked to open it", async () => {
        await applyLegs(plan, none, daemon());
        expect(calls.log).toEqual(["route ClientIP(`10.99.40.0/24`)", "send 40:true"]);
    });

    it("covers a leaving network until the daemon has dropped it", async () => {
        await applyLegs(none, plan, daemon());
        expect(calls.log).toEqual(["route ClientIP(`10.99.40.0/24`)", "send ", "route none"]);
    });

    it("opens no https door when the route cannot be written", async () => {
        calls.write.mockRejectedValue(new Error("read-only"));
        expect((await applyLegs(plan, none, daemon())).state).toBe("failed");
        expect(calls.log).toEqual(["send 40:false"]);
    });

    it("is published at startup, then the legs re-sent", async () => {
        await syncLegDoors(daemon());
        expect(calls.log).toEqual(["route ClientIP(`10.99.40.0/24`)", "send 40:true"]);
    });

    it("keeps covering a leg whose router was removed", async () => {
        calls.plans = [];
        const held = { vlan: 40, address: "10.99.40.2", prefix: 24 };
        await syncLegDoors(daemon({ networkLegs: async () => ({ mac: null, legs: [held] }) }));
        expect(calls.log).toEqual(["route ClientIP(`10.99.40.0/24`)"]);
    });
});
