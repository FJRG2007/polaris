/**
 * The advanced options of an internet line: its own distance, TCP MSS clamping
 * and whether the router uses the DNS the line hands out. A plan saved before
 * them parses with defaults and renders the records it always did. Pure.
 */

import { describe, expect, it } from "vitest";
import { diff, released } from "@/lib/router/equipment/reconcile";
import { wanDesiredState, wanPlanSchema, type WanPlan } from "@/lib/router/equipment/wan";

const fiber = {
    id: "fiber",
    name: "Fiber",
    interface: "ether1",
    addressing: "static",
    gateway: "203.0.113.1",
    probe: "1.0.0.1",
    weight: 1
};
const cable = {
    id: "cable",
    name: "Cable",
    interface: "ether2",
    addressing: "dhcp",
    gateway: null,
    probe: "9.9.9.9",
    weight: 1
};
const gateways = new Map([["ether2", "198.51.100.1"]]);

function plan(first: Record<string, unknown> = {}, second: Record<string, unknown> = {}) {
    return wanPlanSchema.safeParse({
        mode: "failover",
        lines: [
            { ...fiber, ...first },
            { ...cable, ...second }
        ]
    });
}

function ok(first: Record<string, unknown> = {}, second: Record<string, unknown> = {}): WanPlan {
    const result = plan(first, second);
    if (!result.success) throw new Error(JSON.stringify(result.error.issues));
    return result.data;
}

const distances = (state: ReturnType<typeof wanDesiredState>) =>
    state.owned
        .filter((one) => one.menu === "/ip/route" && one.key.endsWith(":default"))
        .map((one) => one.fields.distance);

describe("a line plan saved before the advanced options", () => {
    const old = ok();

    it("parses with the defaults", () => {
        expect(old.lines[0]).toMatchObject({ distance: null, clampMss: false, peerDns: null });
    });

    it("keeps its distances by place and writes no MSS rule or DNS setting", () => {
        const state = wanDesiredState(old, gateways);
        expect(distances(state)).toEqual(["1", "2"]);
        expect(state.owned.some((one) => one.key.endsWith(":mss"))).toBe(false);
        expect(state.foreign[0]!.fields).not.toHaveProperty("use-peer-dns");
    });
});

describe("a line's distance", () => {
    it("is the one chosen, else its place in the list", () => {
        expect(distances(wanDesiredState(ok({ distance: 10 }), gateways))).toEqual(["10", "2"]);
        expect(distances(wanDesiredState(ok({}, { distance: 5 }), gateways))).toEqual(["1", "5"]);
    });

    it("is refused outside 1 to 255 and when two lines end up with the same", () => {
        expect(plan({ distance: 0 }).success).toBe(false);
        expect(plan({ distance: 256 }).success).toBe(false);
        expect(plan({ distance: 1.5 }).success).toBe(false);
        expect(plan({}, { distance: 1 }).error?.issues.map((one) => one.message)).toEqual([
            "distanceTaken"
        ]);
        expect(plan({ distance: 7 }, { distance: 7 }).error?.issues).toHaveLength(2);
    });
});

describe("MSS clamping", () => {
    const rule = {
        chain: "forward",
        protocol: "tcp",
        "tcp-flags": "syn",
        "out-interface": "ether2",
        action: "change-mss",
        "new-mss": "clamp-to-pmtu",
        passthrough: "yes"
    };

    it("adds a rule on the line's outgoing traffic, only for lines that ask", () => {
        const state = wanDesiredState(ok({}, { clampMss: true }), gateways);
        expect(state.owned.filter((one) => one.menu === "/ip/firewall/mangle")).toEqual([
            { menu: "/ip/firewall/mangle", key: "wan:cable:mss", fields: rule }
        ]);
        expect(state.writable["/ip/firewall/mangle"]).toEqual(
            expect.arrayContaining(["protocol", "tcp-flags", "out-interface", "new-mss"])
        );
    });

    it("is left alone once on the router, and removed when switched off", () => {
        const router = new Map([
            ["/ip/firewall/mangle", [{ ".id": "*9", comment: "polaris:wan:cable:mss", ...rule }]]
        ]);
        const on = wanDesiredState(ok({}, { clampMss: true }), gateways);
        expect(diff(on, router).filter((one) => one.menu === "/ip/firewall/mangle")).toEqual([]);
        expect(diff(wanDesiredState(ok(), gateways), router)).toContainEqual(
            expect.objectContaining({ kind: "remove", menu: "/ip/firewall/mangle", id: "*9" })
        );
    });
});

describe("DNS from a DHCP line", () => {
    const client = (peerDns: boolean | null) =>
        wanDesiredState(ok({}, { peerDns }), gateways).foreign.find(
            (one) => one.menu === "/ip/dhcp-client"
        )!;

    it("leaves the router's setting alone unless told", () => {
        expect(client(null).fields).not.toHaveProperty("use-peer-dns");
    });

    it("turns it on or off on the line's DHCP client, and gives it back on release", () => {
        expect(client(true).fields["use-peer-dns"]).toBe("yes");
        expect(client(false).fields["use-peer-dns"]).toBe("no");
        expect(client(false).release).toMatchObject({ "use-peer-dns": "yes" });
        const gone = wanDesiredState(
            wanPlanSchema.parse({ mode: "failover", lines: [fiber] }),
            gateways
        );
        expect(released(wanDesiredState(ok({}, { peerDns: false }), gateways), gone)).toEqual([
            {
                menu: "/ip/dhcp-client",
                by: "interface",
                value: "ether2",
                fields: expect.objectContaining({ "use-peer-dns": "yes", "add-default-route": "yes" })
            }
        ]);
    });
});
