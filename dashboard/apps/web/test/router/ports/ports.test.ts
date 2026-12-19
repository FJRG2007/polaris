/**
 * Ports at any size: search, facets, grouping, paging and the bounded reads,
 * on a datacenter stack of 5000 ports as well as a home router's 8.
 */

import { describe, expect, it } from "vitest";
import { boundedReading, readProbe } from "@/lib/router/read";
import { refusalOf } from "@/lib/router/service";
import { readStatus } from "@/lib/router/equipment/routeros";
import { wanSchema } from "@/lib/router/equipment/wan";
import { networkPlanSchema, MAX_PLAN_PORTS } from "@/lib/router/equipment/networks";
import * as unifi from "@/lib/router/equipment/unifi";
import * as scale from "@/lib/router/ports";

const SWITCHES = 50;
const PER_SWITCH = 100;

/** 50 switches of 100 ports: every fifth is down, every seventh is a trunk, VLANs by switch. */
function stack(): scale.PortEntry[] {
    return scale.entriesOf(
        Array.from({ length: SWITCHES * PER_SWITCH }, (_, at) => {
            const sw = Math.floor(at / PER_SWITCH) + 1;
            return `sw${sw}/ether${(at % PER_SWITCH) + 1}`;
        }),
        (name) => {
            const at = Number(/ether(\d+)/.exec(name)![1]);
            const sw = Number(/^sw(\d+)/.exec(name)![1]);
            return {
                up: at % 5 !== 0,
                comment: at === 7 ? `uplink to row ${sw}` : "",
                use: at % 7 === 0 ? "trunk" : null,
                useLabel: at % 7 === 0 ? "Trunk" : null,
                vlans: [100 + sw]
            };
        }
    );
}

describe("port search and filters on 5000 ports", () => {
    const ports = stack();

    it("holds 5000 ports in 50 switch groups", () => {
        expect(ports).toHaveLength(5000);
        const groups = scale.groupPorts(ports);
        expect(groups).toHaveLength(SWITCHES);
        expect(groups[0]).toMatchObject({ key: "sw1" });
        expect(groups.every((group) => group.ports.length === PER_SWITCH)).toBe(true);
    });

    it("finds a port by its label, its VLAN and its switch", () => {
        const search = scale.portSearch(ports);
        expect(search("uplink to row 33").map((one) => one.name)).toEqual(["sw33/ether7"]);
        for (const typed of ["vlan 112", "VLAN112"]) {
            const byVlan = search(typed);
            expect(byVlan).toHaveLength(PER_SWITCH);
            expect(byVlan.every((one) => one.vlans.includes(112))).toBe(true);
        }
        expect(search("sw49/ether12").map((one) => one.name)).toEqual(["sw49/ether12"]);
        expect(search("ether12")).toHaveLength(SWITCHES);
        expect(search("sw4/")).toHaveLength(PER_SWITCH);
        expect(search("row 12 uplink").map((one) => one.name)).toEqual(["sw12/ether7"]);
    });

    it("forgives a misspelled word, never a number no port has", () => {
        const search = scale.portSearch(ports);
        const typo = search("uplnk to row 33");
        expect(typo.map((one) => one.name)).toContain("sw33/ether7");
        expect(typo.length).toBeLessThanOrEqual(PER_SWITCH);
        expect(search("vlan 999")).toHaveLength(0);
        expect(search("ether777")).toHaveLength(0);
        expect(search("a(b[")).toHaveLength(0);
    });

    it("opens groups only while their ports fit a page together", () => {
        const open = (list: readonly scale.PortEntry[], toggled = {}) =>
            scale.openGroups(scale.groupPorts(list), toggled);
        const drawn = (list: readonly scale.PortEntry[]) =>
            scale
                .groupPorts(list)
                .filter(({ key }) => open(list).has(key))
                .reduce((sum, group) => sum + Math.min(group.ports.length, scale.PORT_PAGE), 0);
        expect([...open(ports)]).toEqual(["sw1"]);
        expect(
            drawn(scale.filterPorts(ports, { ...scale.NO_FILTER, link: "up" }))
        ).toBeLessThanOrEqual(scale.PORT_PAGE);
        expect(open(scale.filterPorts(ports, { ...scale.NO_FILTER, text: "ether12" })).size).toBe(
            50
        );
        expect(open(ports, { sw1: false, sw9: true }).has("sw9")).toBe(true);
        expect(open(ports, { sw1: false }).has("sw1")).toBe(false);
        // Folded before, alone now: no header is drawn to unfold it with.
        const one = scale.filterPorts(ports, { ...scale.NO_FILTER, vlan: 101 });
        expect([...open(one, { sw1: false })]).toEqual(["sw1"]);
    });

    it("narrows by link, role and VLAN, and the facets compose", () => {
        const down = scale.filterPorts(ports, { ...scale.NO_FILTER, link: "down" });
        expect(down).toHaveLength(1000);
        const trunkDown = scale.filterPorts(ports, {
            ...scale.NO_FILTER,
            link: "down",
            use: "trunk"
        });
        expect(trunkDown.length).toBeGreaterThan(0);
        expect(trunkDown.every((one) => one.up === false && one.use === "trunk")).toBe(true);
        const oneSwitch = scale.filterPorts(ports, { ...scale.NO_FILTER, vlan: 105, use: "free" });
        expect(oneSwitch).toHaveLength(PER_SWITCH - Math.floor(PER_SWITCH / 7));
        expect(oneSwitch.every((port) => port.name.startsWith("sw5/"))).toBe(true);
    });

    it("offers free ports with a cable first and pages the list by cursor", () => {
        const ordered = scale.recommendedFirst(ports);
        expect(ordered[0]).toMatchObject({ use: null, up: true });
        expect(ordered.at(-1)?.use).toBe("trunk");
        const seen: string[] = [];
        let cursor: string | null = null;
        let pages = 0;
        do {
            const page = scale.pageOf(ordered, cursor);
            expect(page.items.length).toBeLessThanOrEqual(scale.PORT_PAGE);
            seen.push(...page.items.map((one) => one.name));
            cursor = page.next;
            pages += 1;
        } while (cursor !== null);
        expect(pages).toBe(50);
        expect(new Set(seen).size).toBe(5000);
    });

    it("counts the links and lists the VLANs once", () => {
        expect(scale.totalsOf(ports)).toEqual({ total: 5000, up: 4000, disabled: 0 });
        expect(scale.vlansOf(ports)).toHaveLength(SWITCHES);
        expect(scale.portsStamp(ports)).not.toBe(scale.portsStamp(ports.slice(1)));
    });

    it("searches and filters 5000 ports well inside a keystroke's budget", () => {
        const started = performance.now();
        const search = scale.portSearch(ports);
        scale.filterPorts(ports, { ...scale.NO_FILTER, text: "uplink row 12", link: "up" }, search);
        expect(performance.now() - started).toBeLessThan(2000);
    });
});

describe("a home router", () => {
    const home = scale.entriesOf([
        "ether1",
        "ether2",
        "ether3",
        "ether4",
        "ether5",
        "ether6",
        "ether7",
        "ether8"
    ]);

    it("has no switch to group by and keeps its order", () => {
        expect(scale.deviceOf("ether3")).toBeNull();
        expect(scale.groupPorts(home)).toHaveLength(1);
        expect(scale.recommendedFirst(home).map((one) => one.name)).toEqual(
            home.map((one) => one.name)
        );
        expect(scale.pageOf(home, null).next).toBeNull();
    });

    it("reads stack member and slot as the switch", () => {
        expect(scale.deviceOf("sw2/ether5")).toBe("sw2");
        expect(scale.deviceOf("2:ether5")).toBe("2");
        expect(scale.deviceOf("1/1/5")).toBe("1/1");
    });
});

describe("reads stay bounded and linear", () => {
    it("keeps at most scale.MAX_PORTS of a router's interfaces and still counts them all", () => {
        const total = scale.MAX_PORTS + 700;
        const interfaces = Array.from({ length: total }, (_, at) => ({
            name: `ether${at + 1}`,
            type: "ether",
            running: at % 2 === 0 ? "true" : "false",
            disabled: at % 10 === 0 ? "true" : "false",
            comment: ""
        }));
        const addresses = Array.from({ length: 300 }, (_, at) => ({
            interface: `ether${at + 1}`,
            address: `198.51.100.${at % 250}/24`,
            disabled: "false"
        }));
        const started = performance.now();
        const status = readStatus({
            resource: {},
            interfaces,
            addresses,
            routes: [],
            dhcpClients: [],
            listMembers: []
        });
        expect(performance.now() - started).toBeLessThan(2000);
        expect(status.ports).toHaveLength(scale.MAX_PORTS);
        expect(status.portsTruncated).toBe(true);
        expect(status.portTotals.total).toBe(total);
        expect(status.portTotals.disabled).toBe(total / 10);
        expect(status.ports[1]?.addresses).toEqual(["198.51.100.1/24"]);
    });

    it("keeps a small router whole and not truncated", () => {
        const status = readStatus({
            resource: {},
            interfaces: [{ name: "ether1", type: "ether", running: "true", disabled: "false" }],
            addresses: [],
            routes: [],
            dhcpClients: [],
            listMembers: []
        });
        expect(status.portsTruncated).toBe(false);
        expect(status.portTotals).toEqual({ total: 1, up: 1, disabled: 0 });
    });

    it("reads a Linux probe of 5000 links with their addresses", () => {
        const links = Array.from({ length: 5000 }, (_, at) => ({
            ifname: `eth${at}`,
            operstate: at % 2 ? "DOWN" : "UP"
        }));
        const addresses = links.map((link) => ({
            ifname: link.ifname,
            addr_info: [{ local: "198.51.100.7", prefixlen: 24 }]
        }));
        const output = [
            "---links",
            JSON.stringify(links),
            "---addresses",
            JSON.stringify(addresses),
            "---services",
            "active"
        ].join("\n");
        const started = performance.now();
        const reading = readProbe(output);
        expect(performance.now() - started).toBeLessThan(2000);
        expect(reading.ports).toHaveLength(5000);
        expect(reading.ports[4999]?.addresses).toEqual(["198.51.100.7/24"]);
    });

    it("cuts a Linux reading only for the screen, keeps the plan's ports and says the total", () => {
        const total = scale.MAX_PORTS + 20;
        const last = `eth${total - 1}`;
        const links = Array.from({ length: total }, (_, at) => ({
            ifname: `eth${at}`,
            operstate: "UP"
        }));
        const addresses = [{ ifname: last, addr_info: [{ local: "198.51.100.7", prefixlen: 24 }] }];
        const whole = readProbe(
            [
                "---links",
                JSON.stringify(links),
                "---addresses",
                JSON.stringify(addresses),
                "---services",
                "active"
            ].join("\n")
        );
        expect(whole.ports).toHaveLength(total);
        expect(whole.portTotal).toBeUndefined();
        const sent = boundedReading(whole, [last]);
        expect(sent.ports).toHaveLength(scale.MAX_PORTS + 1);
        expect(sent.ports.at(-1)?.name).toBe(last);
        expect(sent.portTotal).toBe(total);
        expect(
            boundedReading({ ...whole, ports: whole.ports.slice(0, 8) }, []).portTotal
        ).toBeUndefined();
        // A port past the cut still trips the check that keeps the login address.
        const lan = { interface: last, vlan: null, cidr: "10.9.0.0/24", address: "10.9.0.1" };
        const plan = { wans: [], lans: [lan], forwards: [] } as never;
        expect(refusalOf(plan, whole, "198.51.100.7", plan)).toBe("lockout");
    });

    it("counts every device and Wi-Fi of a controller and names each Wi-Fi's network", async () => {
        const many = (count: number, of: (at: number) => object) =>
            Array.from({ length: count }, (_, at) => of(at));
        const networks = many(unifi.MAX_UNIFI_NETWORKS + 10, (at) => ({
            _id: `n${at}`,
            name: `Net ${at}`
        }));
        const last = `n${networks.length - 1}`;
        const status = await unifi.fetchUnifiStatus({
            unifiOs: false,
            devices: async () => many(unifi.MAX_UNIFI_DEVICES + 5, (at) => ({ mac: `m${at}` })),
            wlans: async () =>
                many(unifi.MAX_UNIFI_WLANS + 3, (at) => ({ _id: `w${at}`, networkconf_id: last })),
            networks: async () => networks
        } as never);
        expect(status.devices).toHaveLength(unifi.MAX_UNIFI_DEVICES);
        expect(status.wlans).toHaveLength(unifi.MAX_UNIFI_WLANS);
        expect(status.totals).toEqual({
            devices: unifi.MAX_UNIFI_DEVICES + 5,
            wlans: unifi.MAX_UNIFI_WLANS + 3
        });
        expect(status.networks).toHaveLength(unifi.MAX_UNIFI_NETWORKS + 1);
        expect(status.networks.at(-1)?.id).toBe(last);
    });
});

describe("a stack's port names in a plan", () => {
    it("are accepted wherever a port is picked, and nothing a script or a list would split is", () => {
        const port = wanSchema.shape.interface;
        for (const name of ["ether1", "sw2/ether5", "2:ether5", "1/1/5", "sfp-sfpplus1"]) {
            expect(port.safeParse(name).success).toBe(true);
            expect(
                networkPlanSchema.safeParse({ trunkPorts: [name], serverPort: name, networks: [] })
                    .success
            ).toBe(true);
        }
        for (const name of ["", "a,b", "a b", 'a"b', "/ether1", "!ether1", "a;b", "a$b"])
            expect(port.safeParse(name).success).toBe(false);
        const names = Array.from({ length: MAX_PLAN_PORTS + 1 }, (_, at) => `ether${at}`);
        expect(networkPlanSchema.safeParse({ trunkPorts: names, networks: [] }).success).toBe(
            false
        );
    });
});
