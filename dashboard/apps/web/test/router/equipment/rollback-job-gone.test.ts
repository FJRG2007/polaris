/**
 * The undo job may be gone by the time it is canceled: RouterOS drops a job from
 * its list once the script ends, and answers 404 for it. That is a canceled job
 * while its delay had not run out, and an unconfirmed change after. Recorded
 * replies only; no hardware.
 */

import * as fx from "./fixtures/replay";
import { RouterOs } from "@/lib/router/equipment/routeros";
import { afterEach, describe, expect, it, vi } from "vitest";
import { networkPlanSchema } from "@/lib/router/equipment/networks";
import { applyToRouter, holdingRouter } from "@/lib/router/equipment/network-service";

const plan = networkPlanSchema.parse({
    bridge: "bridge",
    trunkPorts: ["ether5"],
    networks: [
        {
            id: "lan1",
            name: "Office",
            vlan: 30,
            cidr: "10.30.30.0/24",
            gateway: "10.30.30.1",
            dhcp: true,
            role: "iot",
            internet: false,
            accessPorts: [],
            wifi: { ssid: "Office", security: "wpa2" },
            homeAutomation: false
        }
    ]
});

const TARGET = { base: "https://192.0.2.1:443", username: "admin", password: "x" };
const NOT_FOUND = { status: 404, body: { error: 404, message: "Not Found" } };

function routerWith(...first: fx.Route[]) {
    const transport = fx.replay(
        ...first,
        fx.on("POST", "/rest/execute", { body: { ret: "*2F" } }),
        fx.on("GET", "/rest/system/script/job", { body: [{ ".id": "*2F" }] }),
        fx.on("GET", "/rest/system/resource", { body: fx.ROS_RESOURCE }),
        fx.on("GET", "/rest/interface/bridge", {
            body: [{ ".id": "*20", name: "bridge", "vlan-filtering": "false" }]
        }),
        fx.on("GET", "/rest/ip/dns", { body: { "allow-remote-requests": "true" } }),
        (request) => (request.method === "GET" ? { body: [] } : undefined),
        (request) =>
            request.method === "PUT" ? { status: 201, body: { ".id": "*99" } } : undefined,
        (request) => (request.method === "PATCH" ? { body: {} } : undefined)
    );
    return Object.assign(new RouterOs(TARGET, transport), { sent: transport.sent });
}

const job = (answer: Parameters<typeof fx.on>[2]) =>
    fx.on("DELETE", "/rest/system/script/job/*2F", answer);

const quiet = () => vi.spyOn(console, "error").mockImplementation(() => undefined);

afterEach(() => vi.restoreAllMocks());

describe("canceling the undo job", () => {
    it("counts a job that is already gone as canceled", async () => {
        quiet();
        await expect(applyToRouter(routerWith(job(NOT_FOUND)), plan, null)).resolves.toBe(
            "applied"
        );
    });

    it("is unconfirmed when the job is gone after its delay, having undone the change", async () => {
        quiet();
        const start = Date.now();
        let late = 0;
        vi.spyOn(Date, "now").mockImplementation(() => start + late);
        const slow = new RouterOs(TARGET, async () => {
            late = 121_000;
            return { status: 200, cookies: [], header: () => null, text: "[{}]" };
        });
        await expect(
            applyToRouter(routerWith(job(NOT_FOUND)), plan, null, () => slow)
        ).rejects.toMatchObject({ code: "unconfirmed" });
    });

    it("is unconfirmed when a job still running cannot be removed", async () => {
        quiet();
        const router = routerWith(job({ status: 500, body: { error: 500 } }));
        await expect(applyToRouter(router, plan, null)).rejects.toMatchObject({
            code: "unconfirmed"
        });
    });

    it("keeps the router held when a failed change leaves its job running", async () => {
        quiet();
        const router = routerWith(
            job({ status: 500, body: { error: 500 } }),
            fx.on("PUT", "/rest/ip/address", { status: 400, body: { error: 400 } })
        );
        await expect(
            holdingRouter("held-router", () => applyToRouter(router, plan, null))
        ).rejects.toMatchObject({ code: "unconfirmed" });
        await expect(holdingRouter("held-router", async () => 1)).rejects.toMatchObject({
            code: "locked"
        });
    });

    it("answers the removal of any record that is already gone", async () => {
        quiet();
        const router = routerWith(fx.on("DELETE", "/rest/ip/firewall/connection/*1", NOT_FOUND));
        await expect(router.remove("/ip/firewall/connection", "*1")).resolves.toBe(false);
    });

    it("changes nothing when the job is not there right after it was started", async () => {
        quiet();
        // A script RouterOS could not parse: an id comes back, no job is listed.
        const router = routerWith(
            fx.on("GET", "/rest/system/script/job", { body: [] }),
            job(NOT_FOUND)
        );
        await expect(applyToRouter(router, plan, null)).rejects.toMatchObject({
            code: "rejected"
        });
        const written = router.sent.filter(
            (one) => !["GET", "DELETE"].includes(one.method) && !one.url.endsWith("/backup/save")
        );
        expect(written.map((one) => one.url.replace(/^.*\/rest/, ""))).toEqual(["/execute"]);
    });
});
