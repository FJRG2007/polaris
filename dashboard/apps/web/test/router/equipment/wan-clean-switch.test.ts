/**
 * What makes a switch between internet lines clean: a second probe per line so
 * one probe's bad moment does not take a working line out, connections moved to
 * the line now in use, and no probe that is also the router's DNS. Pure.
 */

import { describe, expect, it } from "vitest";
import {
    backupProbes,
    BACKUP_PROBES,
    dnsServersOf,
    downScript,
    flushScript,
    probeOnDns,
    upScript,
    wanDesiredState,
    wanPlanSchema
} from "@/lib/router/equipment/wan";

const fiber = {
    id: "fiber",
    name: "Fiber",
    interface: "sfp-sfpplus1",
    addressing: "static",
    gateway: "203.0.113.1",
    probe: "208.67.222.222",
    weight: 1
} as const;
const starlink = {
    id: "starlink",
    name: "Starlink",
    interface: "ether2",
    addressing: "dhcp",
    gateway: null,
    probe: "208.67.220.220",
    weight: 1
} as const;
const gateways = new Map([["ether2", "100.64.0.1"]]);
const plan = wanPlanSchema.parse({ mode: "failover", lines: [fiber, starlink] });

const routes = (state: ReturnType<typeof wanDesiredState>) =>
    state.owned.filter((one) => one.menu === "/ip/route");

describe("a second probe per line", () => {
    const desired = wanDesiredState(plan, gateways);

    it("routes it through the line's own gateway, on its port, and keeps the line's distance", () => {
        const fiberRoutes = routes(desired).filter((one) => one.key.startsWith("wan:fiber:"));
        expect(fiberRoutes.map((one) => [one.key, one.fields.gateway, one.fields.distance])).toEqual(
            [
                ["wan:fiber:probe", "203.0.113.1%sfp-sfpplus1", undefined],
                ["wan:fiber:guard", undefined, "250"],
                ["wan:fiber:default", "208.67.222.222", "1"],
                ["wan:fiber:probe2", "203.0.113.1%sfp-sfpplus1", undefined],
                ["wan:fiber:guard2", undefined, "250"],
                ["wan:fiber:default2", "4.2.2.1", "1"]
            ]
        );
        expect(
            routes(desired).find((one) => one.key === "wan:starlink:probe2")?.fields.gateway
        ).toBe("100.64.0.1%ether2");
    });

    it("never picks a line's probe or one of the router's DNS servers", () => {
        const taken = wanPlanSchema.parse({
            mode: "failover",
            lines: [{ ...fiber, probe: "4.2.2.1" }, starlink]
        });
        expect([...backupProbes(taken, new Set(["4.2.2.2"])).values()]).toEqual([
            "4.2.2.3",
            "4.2.2.4"
        ]);
    });

    it("leaves a line on its one probe when the pool runs out", () => {
        const many = wanPlanSchema.parse({
            mode: "failover",
            lines: Array.from({ length: BACKUP_PROBES.length + 1 }, (_, at) => ({
                ...starlink,
                id: `l${at}`,
                interface: `ether${at + 2}`,
                probe: `198.51.100.${at + 1}`
            }))
        });
        const picked = backupProbes(many);
        expect(picked.size).toBe(BACKUP_PROBES.length);
        expect(picked.has(`l${BACKUP_PROBES.length}`)).toBe(false);
    });

    it("adds nothing to a lone line, which has nowhere to switch to", () => {
        const lone = wanDesiredState(
            wanPlanSchema.parse({ mode: "failover", lines: [fiber] }),
            gateways
        );
        expect(lone.owned.some((one) => one.key.endsWith(":probe2"))).toBe(false);
        expect(lone.owned.some((one) => one.menu === "/tool/netwatch")).toBe(false);
    });
});

describe("moving connections when a line goes", () => {
    const desired = wanDesiredState(plan, gateways);
    const watches = desired.owned.filter((one) => one.menu === "/tool/netwatch");

    it("watches both probes of every line, several pings at a time", () => {
        expect(watches.map((one) => [one.key, one.fields.host])).toEqual([
            ["wan:fiber:watch", "208.67.222.222"],
            ["wan:fiber:watch2", "4.2.2.1"],
            ["wan:starlink:watch", "208.67.220.220"],
            ["wan:starlink:watch2", "4.2.2.2"]
        ]);
        for (const one of watches)
            expect(one.fields).toMatchObject({
                type: "icmp",
                interval: "3s",
                timeout: "900ms",
                "packet-count": "5",
                "startup-delay": "0s"
            });
        expect(desired.menus).toContain("/tool/netwatch");
    });

    it("takes the line's routes out of service only once both probes are silent", () => {
        const down = downScript(plan, plan.lines[0]!, "wan:fiber:watch2");
        expect(down).toContain(
            '[/tool netwatch get [find where comment="polaris:wan:fiber:watch2"] status]="down"'
        );
        expect(down).toContain(
            'in={"polaris:wan:fiber:default";"polaris:wan:fiber:default2"}'
        );
        expect(down).toContain("disabled=yes");
        expect(down).not.toContain(":delay");
        expect(down).toContain(":global polarisWanDownfiber true");
        // Only the dead line's connections: the other line's are fine.
        expect(down).toContain(flushScript([plan.lines[0]!]));
        expect(down).not.toContain('"ether2"');
        // The other line is only asked whether it is up, never taken out.
        expect(down).not.toContain("polaris:wan:starlink:default");
    });

    it("acts on one probe alone when the line has no second", () => {
        const down = downScript(plan, plan.lines[0]!, null);
        expect(down.startsWith(":if ([:len")).toBe(true);
        expect(down).not.toContain("netwatch get");
    });

    it("brings the routes back on either probe, and the connections only after a real outage", () => {
        const up = upScript(plan, plan.lines[0]!);
        expect(up).toContain("disabled=no");
        expect(up).toContain(":if ($polarisWanDownfiber=true)");
        expect(up).toContain(":set polarisWanDownfiber false");
        // The ones that moved to the other line come back.
        expect(up).toContain(flushScript([plan.lines[1]!]));
        expect(up).not.toContain('"sfp-sfpplus1"');
    });

    it("also moves the fallback routes of every routing table when balancing", () => {
        const balanced = wanPlanSchema.parse({ mode: "balance", lines: [fiber, starlink] });
        const down = downScript(balanced, balanced.lines[0]!, null);
        expect(down).toContain("polaris:wan:starlink:table:fiber");
        expect(down).toContain("polaris:wan:fiber:table:fiber:2");
    });

    it("drops only connections that leave through one of the lines", () => {
        const flush = flushScript(plan.lines);
        expect(flush).toContain('in={"sfp-sfpplus1";"ether2"}');
        // Both ways RouterOS writes the address: bare (7.23) and with its port.
        expect(flush).toContain('(reply-dst-address=$ip or reply-dst-address~("^" . $ip . ":"))');
        // Balanced braces: RouterOS refuses a script that does not close.
        expect([...flush].filter((c) => c === "{").length).toBe(
            [...flush].filter((c) => c === "}").length
        );
    });
});

describe("a probe that is also the router's DNS", () => {
    it("reads both the configured and the dynamic servers", () => {
        expect([
            ...dnsServersOf({ servers: "1.1.1.1,9.9.9.9", "dynamic-servers": "192.168.1.1" })
        ]).toEqual(["1.1.1.1", "9.9.9.9", "192.168.1.1"]);
        expect(dnsServersOf({ servers: "" }).size).toBe(0);
    });

    it("names the line whose probe would take DNS down with it", () => {
        const clash = wanPlanSchema.parse({
            mode: "failover",
            lines: [fiber, { ...starlink, probe: "9.9.9.9" }]
        });
        expect(probeOnDns(clash, new Set(["1.1.1.1", "9.9.9.9"]))?.id).toBe("starlink");
        expect(probeOnDns(plan, new Set(["1.1.1.1", "9.9.9.9"]))).toBeNull();
    });

    it("leaves a line already applied with that probe alone", () => {
        const clash = wanPlanSchema.parse({
            mode: "failover",
            lines: [fiber, { ...starlink, probe: "9.9.9.9" }]
        });
        const dns = new Set(["9.9.9.9"]);
        expect(probeOnDns(clash, dns, clash)).toBeNull();
        expect(probeOnDns(clash, dns, plan)?.id).toBe("starlink");
    });
});
