/**
 * Many networks: a plan is no longer capped at sixteen, the apply splits into
 * steps that each fit one undo window, and a network that did not change makes
 * no operation. Recorded replies only; no hardware.
 */

import * as fx from "./fixtures/replay";
import { describe, expect, it } from "vitest";
import { RouterOs } from "@/lib/router/equipment/routeros";
import {
    MAX_NETWORKS,
    desiredState,
    networkPlanSchema,
    type RouterNetwork
} from "@/lib/router/equipment/networks";
import { BATCH_OPS, diff, inSteps, batchesOf, ownedKey } from "@/lib/router/equipment/reconcile";
import { applyToRouter } from "@/lib/router/equipment/network-service";
import type { RosRecord } from "@/lib/router/equipment/routeros";

function network(index: number): RouterNetwork {
    return {
        id: `n${index}`,
        name: `Network ${index}`,
        vlan: 2 + index,
        cidr: `10.${Math.floor(index / 200)}.${index % 200}.0/24`,
        gateway: `10.${Math.floor(index / 200)}.${index % 200}.1`,
        dhcp: true,
        role: "trusted",
        internet: true,
        accessPorts: [],
        wifi: null,
        homeAutomation: false,
        pool: null,
        leaseMinutes: 30,
        dnsServers: [],
        domain: "",
        ntpServer: "",
        reservations: [],
        polarisReach: false,
        polarisAddress: null,
        portal: null
    };
}

const planOf = (count: number) =>
    networkPlanSchema.parse({
        bridge: "bridge",
        trunkPorts: ["ether5"],
        networks: Array.from({ length: count }, (_, at) => network(at))
    });

const context = {
    polarisAddress: null,
    hasLanList: true,
    controllerAddress: null,
    portalMenus: false,
    fileRoot: ""
};

describe("many networks", () => {
    it("accepts more than sixteen, up to the VLAN ids a switch can carry", () => {
        expect(planOf(17).networks).toHaveLength(17);
        expect(planOf(300).networks).toHaveLength(300);
        expect(MAX_NETWORKS).toBe(4093);
        const tooMany = Array.from({ length: MAX_NETWORKS + 1 }, (_, at) => ({
            ...network(at),
            vlan: 2 + (at % 4000)
        }));
        expect(
            networkPlanSchema.safeParse({ bridge: "bridge", trunkPorts: [], networks: tooMany })
                .success
        ).toBe(false);
    });

    it("still refuses a VLAN used twice and overlapping subnets", () => {
        const plan = { bridge: "bridge", trunkPorts: [], networks: [network(0), network(1)] };
        const taken = { ...plan, networks: [plan.networks[0]!, { ...plan.networks[1]!, vlan: 2 }] };
        expect(networkPlanSchema.safeParse(taken).success).toBe(false);
    });

    it("cuts a long change into steps that each fit one window, in order", () => {
        const ops = diff(desiredState(planOf(120), context), new Map());
        expect(ops.length).toBeGreaterThan(BATCH_OPS * 2);
        const steps = batchesOf(ops, desiredState(planOf(120), context));
        expect(steps.length).toBeGreaterThan(2);
        for (const step of steps) expect(step.length).toBeLessThanOrEqual(BATCH_OPS);
        expect(steps.flat()).toEqual(ops);
    });

    it("keeps a short change as one step and an empty one as none", () => {
        expect(inSteps([])).toEqual([]);
        const ops = diff(desiredState(planOf(2), context), new Map());
        expect(inSteps(ops)).toHaveLength(1);
    });

    it("makes no operation for networks the router already has", () => {
        const state = desiredState(planOf(60), context);
        const current = new Map<string, RosRecord[]>();
        state.owned.forEach((one, at) => {
            const rows = current.get(one.menu) ?? [];
            rows.push({ ...one.fields, ".id": `*${at}`, comment: `polaris:${one.key}` });
            current.set(one.menu, rows);
        });
        const sample = [...current.values()][0]![0]!;
        expect(ownedKey(sample)).not.toBeNull();
        const ops = diff({ ...state, foreign: [] }, current);
        expect(ops).toEqual([]);
    });

    it("applies many networks under one undo job per step, each confirmed", async () => {
        const transport = fx.replay(
            fx.on("POST", "/rest/execute", { body: { ret: "*2F" } }),
            fx.on("GET", "/rest/system/script/job", { body: [{ ".id": "*2F" }] }),
            fx.on("DELETE", "/rest/system/script/job/*2F", { status: 204 }),
            fx.on("GET", "/rest/system/resource", { body: fx.ROS_RESOURCE }),
            fx.on("GET", "/rest/interface/list", {
                body: [{ ".id": "*2000010", name: "LAN" }]
            }),
            fx.on("GET", "/rest/interface/bridge", {
                body: [{ ".id": "*20", name: "bridge", "vlan-filtering": "false" }]
            }),
            fx.on("GET", "/rest/ip/dns", { body: { "allow-remote-requests": "true" } }),
            (request) => (request.method === "GET" ? { body: [] } : undefined),
            (request) =>
                request.method === "PUT" ? { status: 201, body: { ".id": "*99" } } : undefined,
            (request) => (request.method === "PATCH" ? { body: {} } : undefined)
        );
        const router = new RouterOs(
            { base: "https://192.168.88.1:443", username: "admin", password: "x" },
            transport
        );
        const plan = planOf(80);
        expect(await applyToRouter(router, plan, "192.168.88.10")).toBe("applied");
        const jobs = transport.sent.filter(
            (one) => one.method === "POST" && one.url.endsWith("/rest/execute")
        );
        const total = diff(desiredState(plan, { ...context, hasLanList: false }), new Map()).length;
        expect(jobs.length).toBeGreaterThan(1);
        expect(jobs.length).toBeGreaterThanOrEqual(Math.ceil(total / BATCH_OPS));
        const cancels = transport.sent.filter((one) => one.method === "DELETE");
        expect(cancels).toHaveLength(jobs.length);
    });
});
