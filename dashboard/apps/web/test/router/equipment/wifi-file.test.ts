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

describe("fitting it into a router", () => {
    it("keeps everything where nothing clashes", () => {
        const here = plan(network("a", 10, "Office"));
        const [one] = files.fitNetworks(here, read(files.wifiFileText([network("b", 20, "Home")])));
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
            read(files.wifiFileText([network("a", 10, "Home"), network("b", 10, "Home")]))
        );
        expect(came.map((one) => one.network.wifi.ssid)).toEqual(["Home 2", "Home 3"]);
        expect(came.every((one) => one.moved && one.renamed)).toBe(true);
        expect(came.every((one) => one.network.reservations.length === 0)).toBe(true);
        const next = { ...here, networks: [...here.networks, ...came.map((one) => one.network)] };
        expect(networkPlanSchema.safeParse(next).success).toBe(true);
    });

    it("drops groups of access points this router does not use", () => {
        const [one] = files.fitNetworks(plan(), read(files.wifiFileText([network("b", 20, "Home")])));
        expect(one!.network.wifi.apGroups).toEqual([]);
    });

    it("keeps a new name inside the 32 bytes a Wi-Fi name has", () => {
        const long = "ñ".repeat(16);
        const name = files.freeName(long, new Set([long]));
        expect(name).toBe(`${"ñ".repeat(15)} 2`);
        expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(32);
    });
});
