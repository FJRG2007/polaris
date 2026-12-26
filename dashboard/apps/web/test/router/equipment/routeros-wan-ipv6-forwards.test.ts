/**
 * What a RouterOS router is told for a PPPoE line, for IPv6 and for the ports open
 * from the internet. All pure: the plan in, the records out.
 */

import { describe, expect, it } from "vitest";
import { PRIVATE_RANGES } from "@/lib/router/equipment/clients/shapes";
import { prefixLine, prefixPool, wanIpv6Records } from "@/lib/router/equipment/ipv6";
import { pppoeName, wanDesiredState, wanPlanSchema } from "@/lib/router/equipment/wan";
import { desiredState, networkPlanSchema } from "@/lib/router/equipment/networks";
import { forwardRecords, forwardsClash, rosForwardSchema } from "@/lib/router/equipment/forwards";

const office = {
    id: "office",
    name: "Office",
    interface: "ether1",
    addressing: "pppoe",
    gateway: null,
    probe: "1.0.0.1",
    weight: 1,
    pppoe: { username: "line-user", service: null, mtu: null, mru: null },
    ipv6: true
} as const;
const backup = {
    id: "backup",
    name: "Backup",
    interface: "ether2",
    addressing: "dhcp",
    gateway: null,
    probe: "9.9.9.9",
    weight: 1
} as const;

const owned = (state: { owned: readonly { menu: string; key: string }[] }, menu: string) =>
    state.owned.filter((one) => one.menu === menu);

describe("a PPPoE line", () => {
    const plan = wanPlanSchema.parse({ mode: "failover", lines: [office] });

    it("dials from its port under a name Polaris picks", () => {
        const state = wanDesiredState(plan, new Map(), new Set(), new Set(), {
            secrets: { pppoe: new Map([["office", "kept-secret"]]), fresh: new Set() }
        });
        const [client] = owned(state, "/interface/pppoe-client") as any[];
        expect(client.fields).toMatchObject({
            name: pppoeName(office),
            interface: "ether1",
            user: "line-user",
            "max-mtu": "auto",
            "add-default-route": "yes"
        });
        // A kept password goes in only when the record is created.
        expect(client.fields.password).toBeUndefined();
        expect(client.onAdd).toEqual({ password: "kept-secret" });
    });

    it("writes a password typed now even over a record that exists", () => {
        const state = wanDesiredState(plan, new Map(), new Set(), new Set(), {
            secrets: { pppoe: new Map([["office", "typed-secret"]]), fresh: new Set(["office"]) }
        });
        const [client] = owned(state, "/interface/pppoe-client") as any[];
        expect(client.fields.password).toBe("typed-secret");
        expect(client.onAdd).toBeUndefined();
    });

    it("keeps the session's TCP clamped and its menu listed", () => {
        const state = wanDesiredState(plan, new Map(), new Set());
        expect(
            owned(state, "/ip/firewall/mangle").some((one) => one.key === "wan:office:mss")
        ).toBe(true);
        expect(state.menus).toContain("/interface/pppoe-client");
    });

    it("asks for a user, and refuses a size the line cannot carry", () => {
        const noUser = wanPlanSchema.safeParse({
            mode: "failover",
            lines: [{ ...office, pppoe: null }]
        });
        expect(noUser.success).toBe(false);
        const big = wanPlanSchema.safeParse({
            mode: "failover",
            lines: [{ ...office, pppoe: { ...office.pppoe, mtu: 9000 } }]
        });
        expect(big.success).toBe(false);
    });

    it("leaves the PPPoE menu out when no line dials", () => {
        const state = wanDesiredState(
            wanPlanSchema.parse({ mode: "failover", lines: [backup] }),
            new Map([["ether2", "172.16.0.1"]]),
            new Set()
        );
        expect(owned(state, "/interface/pppoe-client")).toEqual([]);
    });
});

describe("IPv6", () => {
    const lines = [
        { id: "office", ipv6: true, device: "pppoe-office" },
        { id: "backup", ipv6: false, device: "ether2" }
    ];

    it("asks only the lines that carry it for a prefix, into a pool of their own", () => {
        const records = wanIpv6Records(lines);
        const clients = records.filter((one) => one.menu === "/ipv6/dhcp-client");
        expect(clients).toHaveLength(1);
        expect(clients[0]!.fields).toMatchObject({
            interface: "pppoe-office",
            "pool-name": prefixPool({ id: "office" }),
            "pool-prefix-length": "64"
        });
        expect(prefixLine([{ ipv6: false }, { ipv6: true, id: "x" }])).toEqual({
            ipv6: true,
            id: "x"
        });
    });

    it("stands the defaults ahead: replies, ICMPv6, then nothing else from the line", () => {
        const rules = wanIpv6Records(lines).filter((one) => one.menu === "/ipv6/firewall/filter");
        const forward = rules.filter((one) => one.fields.chain === "forward");
        expect(forward.map((one) => one.fields.action)).toEqual([
            "accept",
            "drop",
            "accept",
            "drop"
        ]);
        expect(forward.at(-1)!.fields["in-interface"]).toBe("pppoe-office");
        expect(rules.some((one) => one.fields["dst-port"] === "546")).toBe(true);
    });

    it("writes nothing when no line carries IPv6", () => {
        expect(wanIpv6Records(lines.map((one) => ({ ...one, ipv6: false })))).toEqual([]);
    });

    it("gives each network that turns it on one /64 from the pool, and isolates a guest one", () => {
        const plan = networkPlanSchema.parse({
            trunkPorts: [],
            networks: [
                {
                    id: "guests",
                    name: "Guests",
                    vlan: 30,
                    cidr: "10.0.30.0/24",
                    gateway: "10.0.30.1",
                    dhcp: true,
                    role: "guest",
                    internet: false,
                    accessPorts: ["ether9"],
                    wifi: null,
                    ipv6: true
                }
            ]
        });
        const withPool = desiredState(plan, {
            polarisAddress: "172.16.0.2",
            hasLanList: true,
            ipv6Pool: "polaris-pd-office"
        } as any);
        const addresses = owned(withPool, "/ipv6/address") as any[];
        expect(addresses).toHaveLength(1);
        expect(addresses[0].fields).toMatchObject({
            "from-pool": "polaris-pd-office",
            advertise: "yes"
        });
        const rules = owned(withPool, "/ipv6/firewall/filter");
        expect(rules.some((one) => one.key === "fw6:guests:internet")).toBe(true);

        const trusted = networkPlanSchema.parse({
            ...plan,
            networks: [{ ...plan.networks[0], id: "staff", role: "trusted", internet: false }]
        });
        const trustedRules = owned(
            desiredState(trusted, {
                polarisAddress: "172.16.0.2",
                hasLanList: true,
                ipv6Pool: "polaris-pd-office"
            } as any),
            "/ipv6/firewall/filter"
        );
        expect(trustedRules.map((one) => one.key)).toEqual(["fw6:staff:internet"]);
        const open = networkPlanSchema.parse({
            ...plan,
            networks: [{ ...plan.networks[0], id: "staff", role: "trusted", internet: true }]
        });
        expect(
            owned(
                desiredState(open, {
                    polarisAddress: "172.16.0.2",
                    hasLanList: true,
                    ipv6Pool: "polaris-pd-office"
                } as any),
                "/ipv6/firewall/filter"
            )
        ).toEqual([]);

        const without = desiredState(plan, {
            polarisAddress: "172.16.0.2",
            hasLanList: true,
            ipv6Pool: null
        } as any);
        expect(owned(without, "/ipv6/address")).toEqual([]);
    });
});

describe("open ports", () => {
    const web = rosForwardSchema.parse({
        id: "web",
        wan: null,
        protocol: "tcp",
        port: 8000,
        portEnd: 8002,
        address: "10.0.0.20",
        toPort: 9000
    });
    const devices = [
        { id: "office", device: "pppoe-office" },
        { id: "backup", device: "ether2" }
    ];

    it("writes one rule per line, with the range carried over to the device", () => {
        const records = forwardRecords([web], devices, false);
        const rules = records.filter((one) => one.menu === "/ip/firewall/nat");
        expect(rules.map((one) => one.key)).toEqual(["fwd:web:office", "fwd:web:backup"]);
        expect(rules[0]!.fields).toMatchObject({
            "dst-port": "8000-8002",
            "to-ports": "9000-9002",
            "in-interface": "pppoe-office",
            "to-addresses": "10.0.0.20"
        });
    });

    it("listens on one line only when it names it", () => {
        const only = rosForwardSchema.parse({ ...web, wan: "backup" });
        const keys = forwardRecords([only], devices, false).map((one) => one.key);
        expect(keys).toEqual(["fwd:web:backup"]);
    });

    it("adds the hairpin on whatever public address the router holds, for dst-nat traffic only", () => {
        const records = forwardRecords([web], devices, true);
        const byKey = new Map(records.map((one) => [one.key, one]));
        expect(byKey.get("fwd:web:hairpin")!.fields).toMatchObject({
            chain: "dstnat",
            "dst-port": "8000-8002",
            "to-addresses": "10.0.0.20",
            "src-address-list": "polaris-hairpin",
            "dst-address-type": "local",
            "dst-address-list": "!polaris-hairpin"
        });
        expect(byKey.get("fwd:web:hairpin")!.fields["dst-address"]).toBeUndefined();
        expect(byKey.get("fwd:web:hairpin-src")!.fields).toMatchObject({
            chain: "srcnat",
            action: "masquerade",
            "connection-nat-state": "dstnat",
            "dst-address": "10.0.0.20",
            "dst-port": "9000-9002"
        });
        const ranges = records.filter((one) => one.menu === "/ip/firewall/address-list");
        expect(ranges.map((one) => one.fields.address)).toEqual([...PRIVATE_RANGES]);
    });

    it("keeps every hairpin field writable, so the router is told all of it", () => {
        const plan = wanPlanSchema.parse({
            mode: "failover",
            lines: [backup],
            forwards: [web],
            hairpin: true
        });
        const state = wanDesiredState(plan, new Map());
        const writable = new Set(state.writable["/ip/firewall/nat"]);
        for (const rule of owned(state, "/ip/firewall/nat") as any[])
            for (const field of Object.keys(rule.fields)) expect(writable.has(field)).toBe(true);
    });

    it("writes no hairpin at all when it is off", () => {
        const records = forwardRecords([web], devices, false);
        expect(records.some((one) => one.key.includes("hairpin"))).toBe(false);
        expect(records.some((one) => one.menu === "/ip/firewall/address-list")).toBe(false);
    });

    it("tells two forwards of one port apart, and refuses one that overruns the device ports", () => {
        const same = rosForwardSchema.parse({ ...web, id: "other", portEnd: null, port: 8001 });
        expect(forwardsClash(web, same)).toBe(true);
        expect(forwardsClash(web, { ...same, protocol: "udp" })).toBe(false);
        expect(forwardsClash({ ...web, wan: "office" }, { ...same, wan: "backup" })).toBe(false);
        const over = rosForwardSchema.safeParse({ ...web, toPort: 65535 });
        expect(over.success).toBe(false);
    });

    it("refuses a forward on a line the plan does not have, and two on one port", () => {
        const unknown = wanPlanSchema.safeParse({
            mode: "failover",
            lines: [backup],
            forwards: [{ ...web, wan: "missing" }]
        });
        expect(unknown.success).toBe(false);
        const clash = wanPlanSchema.safeParse({
            mode: "failover",
            lines: [backup],
            forwards: [web, { ...web, id: "again" }]
        });
        expect(clash.success).toBe(false);
    });
});
