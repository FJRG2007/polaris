/**
 * Wi-Fi networks as a file: what an export leaves out, what an import refuses, and
 * how one is fitted into a router that already has networks.
 */

import { describe, expect, it } from "vitest";
import * as files from "@/lib/router/equipment/wifi-file";
import type { WifiNetwork } from "@/lib/router/equipment/wifi-rows";
import { blankNetwork, networkPlanSchema, type NetworkPlan } from "@/lib/router/equipment/networks";

const network = (id: string, vlan: number, ssid: string): WifiNetwork => {
    const blank = blankNetwork(null, true);
    return {
        ...blank,
        id,
        name: ssid,
        vlan,
        cidr: `10.99.${vlan}.0/24`,
        gateway: `10.99.${vlan}.1`,
        reservations: [{ mac: "AA:11:22:33:44:01", address: `10.99.${vlan}.50` }],
        wifi: { ...blank.wifi!, ssid, apGroups: ["floor1"] }
    };
};
const plan = (...networks: WifiNetwork[]): NetworkPlan => ({
    bridge: "bridge",
    trunkPorts: ["ether2"],
    serverPort: null,
    networks
});
const read = (text: string) => {
    const found = files.readWifiFile(text);
    if ("problem" in found) throw new Error(found.problem);
    return found.networks;
};

describe("the file", () => {
    it("comes back the same, without what belongs to the router it left", () => {
        const source = {
            ...network("home", 20, "Home"),
            accessPorts: ["ether5"],
            polarisReach: true
        };
        const text = files.wifiFileText([source]);
        expect(text).not.toContain("ether5");
        expect(text).not.toContain("polarisReach");
        const [back] = read(text);
        expect(back).toMatchObject({
            name: "Home",
            vlan: 20,
            cidr: "10.99.20.0/24",
            wifi: source.wifi,
            reservations: source.reservations,
            accessPorts: [],
            polarisReach: false,
            portal: null
        });
        expect(back!.id).not.toBe("home");
    });

    it("notes a guest portal it does not carry", () => {
        const guests = {
            ...network("guests", 20, "Guests"),
            portal: { mode: "codes" } as unknown as WifiNetwork["portal"]
        };
        const text = files.wifiFileText([guests, network("home", 30, "Home")]);
        expect(text).not.toContain("codes");
        const found = files.readWifiFile(text);
        if ("problem" in found) throw new Error(found.problem);
        expect([...found.portals]).toEqual([found.networks[0]!.id]);
        expect(found.networks[0]!.portal).toBeNull();
    });

    it("is named after its network, or its router when it holds several", () => {
        const one = network("a", 20, "Café / Visitors");
        expect(files.wifiFileName([one], "Core")).toBe("wifi-cafe-visitors.json");
        expect(files.wifiFileName([one, network("b", 30, "Two")], "Core router")).toBe(
            "wifi-core-router.json"
        );
        expect(files.wifiFileName([network("c", 40, "家")], "Core")).toBe("wifi-networks.json");
    });

    it("refuses what is not one, one from a later Polaris, and one that is not valid", () => {
        for (const text of ["", "nope", "null", "[]", "{}"])
            expect(files.readWifiFile(text)).toEqual({ problem: "notOurs" });
        const good = JSON.parse(files.wifiFileText([network("a", 20, "Home")])) as {
            networks: Record<string, unknown>[];
        };
        expect(files.readWifiFile(JSON.stringify({ ...good, version: 9 }))).toEqual({
            problem: "newer"
        });
        expect(files.readWifiFile(JSON.stringify({ ...good, networks: [] }))).toEqual({
            problem: "invalid"
        });
        for (const wrong of [{ vlan: 9999 }, { wifi: null }, { cidr: "x" }])
            expect(
                files.readWifiFile(
                    JSON.stringify({ ...good, networks: [{ ...good.networks[0], ...wrong }] })
                )
            ).toEqual({ problem: "invalid", name: "Home" });
    });
});

const FLOOR = new Set(["floor1"]);

describe("fitting it into a router", () => {
    it("keeps everything where nothing clashes", () => {
        const here = plan(network("a", 10, "Office"));
        const [one] = files.fitNetworks(
            here,
            read(files.wifiFileText([network("b", 20, "Home")])),
            FLOOR
        );
        expect(one).toMatchObject({
            renamed: false,
            moved: false,
            network: { vlan: 20, cidr: "10.99.20.0/24" }
        });
        expect(one!.network.reservations).toHaveLength(1);
        expect(one!.network.wifi.apGroups).toEqual(["floor1"]);
    });

    it("gives a clashing one free names and addresses, and makes a valid plan", () => {
        const here = plan(network("a", 10, "Home"));
        const came = files.fitNetworks(
            here,
            read(files.wifiFileText([network("a", 10, "Home"), network("b", 10, "Home")])),
            FLOOR
        );
        expect(came.map((one) => one.network.wifi.ssid)).toEqual(["Home 2", "Home 3"]);
        expect(came.every((one) => one.moved && one.renamed)).toBe(true);
        expect(came.every((one) => one.network.reservations.length === 0)).toBe(true);
        const next = { ...here, networks: [...here.networks, ...came.map((one) => one.network)] };
        expect(networkPlanSchema.safeParse(next).success).toBe(true);
    });

    it("moves only what clashes, never onto the place or name of another in the file", () => {
        const at = (id: string, vlan: number, block: number, ssid: string) => ({
            ...network(id, vlan, ssid),
            cidr: `10.77.${block}.0/24`,
            gateway: `10.77.${block}.1`,
            reservations: [{ mac: "AA:11:22:33:44:01", address: `10.77.${block}.50` }]
        });
        const here = plan(at("a", 10, 0, "Home"));
        const [first, second] = files.fitNetworks(
            here,
            read(files.wifiFileText([at("a", 10, 0, "Home"), at("b", 20, 1, "Home 2")])),
            FLOOR
        );
        expect(first).toMatchObject({
            moved: true,
            network: { vlan: 30, cidr: "10.77.2.0/24", wifi: { ssid: "Home 3" } }
        });
        expect(second).toMatchObject({
            moved: false,
            renamed: false,
            network: { vlan: 20, cidr: "10.77.1.0/24", wifi: { ssid: "Home 2" } }
        });
        expect(second!.network.reservations).toHaveLength(1);
    });

    it("says when groups of access points are not here, and keeps them until that is known", () => {
        const source = network("b", 20, "Home");
        source.wifi = { ...source.wifi, apGroups: ["floor1", "floor2"] };
        const came = read(files.wifiFileText([source]));
        const fit = (groups: ReadonlySet<string> | null) => {
            const [one] = files.fitNetworks(plan(), came, groups);
            return [one!.network.wifi.apGroups, one!.groupsLost];
        };
        expect(fit(null)).toEqual([["floor1", "floor2"], null]);
        expect(fit(new Set(["floor1", "floor2"]))).toEqual([["floor1", "floor2"], null]);
        expect(fit(FLOOR)).toEqual([["floor1"], "some"]);
        expect(fit(new Set())).toEqual([[], "all"]);
    });

    it("marks what no free subnet is left for, and the rest is a valid plan", () => {
        const many = Array.from({ length: 300 }, (_, index) => ({
            ...network("a", 10, `Home ${index}`),
            id: `n${index}`
        }));
        const here = plan(network("a", 10, "Office"));
        const came = files.fitNetworks(here, read(files.wifiFileText(many)), FLOOR);
        expect(came.filter((one) => one.noRoom)).toHaveLength(300 - 256);
        const fitting = came.filter((one) => !one.noRoom).map((one) => one.network);
        expect(
            networkPlanSchema.safeParse({ ...here, networks: [...here.networks, ...fitting] })
                .success
        ).toBe(true);
    });

    it("keeps a new name inside the 32 bytes a Wi-Fi name has", () => {
        const long = "ñ".repeat(16);
        const name = files.freeName(long, new Set([long]));
        expect(name).toBe(`${"ñ".repeat(15)} 2`);
        expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(32);
    });
});
