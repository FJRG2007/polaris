/**
 * Two internet lines on a RouterOS router: recursive failover through a probe
 * per line, and per-device load balancing that FastTrack cannot undo. Pure.
 */

import { describe, expect, it } from "vitest";
import { diff } from "@/lib/router/equipment/reconcile";
import { desiredState, EMPTY_NETWORK_PLAN } from "@/lib/router/equipment/networks";
import { behindCarrierNat, mergeDesired, wanDesiredState, wanPlanSchema } from "@/lib/router/equipment/wan";

const fiber = { id: "fiber", name: "Fiber", interface: "sfp-sfpplus1", addressing: "static", gateway: "203.0.113.1", probe: "1.0.0.1", weight: 3 } as const;
const starlink = { id: "starlink", name: "Starlink", interface: "ether2", addressing: "dhcp", gateway: null, probe: "9.9.9.9", weight: 1 } as const;
const gateways = new Map([["ether2", "100.64.0.1"]]);

describe("a WAN plan", () => {
    it("refuses one probe for two lines, a port used twice and a static line with no gateway", () => {
        const bad = wanPlanSchema.safeParse({
            mode: "failover",
            lines: [fiber, { ...starlink, probe: "1.0.0.1", interface: "sfp-sfpplus1" }, { ...fiber, id: "x", interface: "ether3", probe: "8.8.4.4", gateway: null }]
        });
        expect(bad.error?.issues.map((one) => one.message)).toEqual(expect.arrayContaining(["probeTaken", "portTaken", "required"]));
    });

    it("knows a Starlink address from the carrier-grade NAT range", () => {
        expect(behindCarrierNat("100.79.12.4/10")).toBe(true);
        expect(behindCarrierNat("203.0.113.20/24")).toBe(false);
        expect(behindCarrierNat(null)).toBe(false);
    });
});

describe("failover", () => {
    const plan = wanPlanSchema.parse({ mode: "failover", lines: [fiber, starlink] });
    const desired = wanDesiredState(plan, gateways);
    const routes = desired.owned.filter((one) => one.menu === "/ip/route");

    it("reaches each probe through its own gateway only, and checks the line through it", () => {
        expect(routes.find((one) => one.key === "wan:fiber:probe")?.fields).toEqual({ "dst-address": "1.0.0.1/32", gateway: "203.0.113.1", scope: "10" });
        expect(routes.find((one) => one.key === "wan:starlink:probe")?.fields).toMatchObject({ gateway: "100.64.0.1" });
        expect(routes.find((one) => one.key === "wan:fiber:default")?.fields).toEqual({
            "dst-address": "0.0.0.0/0",
            gateway: "1.0.0.1",
            "target-scope": "11",
            "check-gateway": "ping",
            distance: "1"
        });
        expect(routes.find((one) => one.key === "wan:starlink:default")?.fields.distance).toBe("2");
    });

    it("keeps a DHCP line's probe on the gateway each new lease gives", () => {
        const client = desired.foreign.find((one) => one.menu === "/ip/dhcp-client");
        expect(client).toMatchObject({ by: "interface", value: "ether2" });
        expect(client?.fields["add-default-route"]).toBe("no");
        expect(client?.fields.script).toBe(
            ':if ($bound=1) do={ /ip route set [find comment="polaris:wan:starlink:probe"] gateway=$"gateway-address" }'
        );
    });

    it("marks nothing: failover needs no mangle", () => {
        expect(desired.owned.some((one) => one.menu === "/ip/firewall/mangle")).toBe(false);
    });
});

describe("load balancing", () => {
    const plan = wanPlanSchema.parse({ mode: "balance", lines: [fiber, starlink] });
    const desired = wanDesiredState(plan, gateways);
    const mangle = desired.owned.filter((one) => one.menu === "/ip/firewall/mangle");

    it("shares new connections by weight, one line per device", () => {
        const pcc = mangle.filter((one) => one.key.startsWith("wan:pcc:"));
        expect(pcc.map((one) => [one.fields["per-connection-classifier"], one.fields["new-connection-mark"]])).toEqual([
            ["src-address:4/0", "polaris-fiber"],
            ["src-address:4/1", "polaris-fiber"],
            ["src-address:4/2", "polaris-fiber"],
            ["src-address:4/3", "polaris-starlink"]
        ]);
        expect(pcc[0]?.fields["dst-address-list"]).toBe("!polaris-local");
    });

    it("answers an incoming connection through the line it came in on", () => {
        expect(mangle.find((one) => one.key === "wan:starlink:in")?.fields).toMatchObject({
            "in-interface": "ether2",
            "new-connection-mark": "polaris-starlink"
        });
    });

    it("gives each line a table that falls back to the other line", () => {
        const table = desired.owned.filter((one) => one.menu === "/ip/route" && one.fields["routing-table"] === "polaris-fiber");
        expect(table.map((one) => [one.fields.gateway, one.fields.distance])).toEqual([
            ["1.0.0.1@main", "1"],
            ["9.9.9.9@main", "2"]
        ]);
    });

    it("keeps marked connections off FastTrack, ahead of the operator's rules", () => {
        const merged = mergeDesired(desiredState(EMPTY_NETWORK_PLAN, { polarisAddress: null, hasLanList: true }), desired);
        const ops = diff(
            merged,
            new Map([["/ip/firewall/filter", [{ ".id": "*B", chain: "forward", action: "fasttrack-connection" }]]])
        );
        expect(ops).toContainEqual(
            expect.objectContaining({ kind: "add", menu: "/ip/firewall/filter", key: "wan:keep-marks", placeBefore: "*B" })
        );
    });
});
