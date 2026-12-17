/**
 * Which saved Wi-Fi networks the reconcile puts on a controller by itself, and how
 * long it leaves a controller alone after failing.
 */

import { describe, expect, it } from "vitest";
import { networkPlanSchema } from "@/lib/router/equipment/networks";
import { backoffMs, wifiToReapply } from "@/lib/router/equipment/wifi-drift";

const net = (id: string, vlan: number, wifi: boolean) => ({
    id,
    name: id,
    vlan,
    cidr: `10.99.${vlan}.0/24`,
    gateway: `10.99.${vlan}.1`,
    dhcp: true,
    role: "trusted",
    internet: true,
    accessPorts: [],
    wifi: wifi ? { ssid: `ssid-${id}`, security: "wpa2" } : null
});

const plan = networkPlanSchema.parse({
    bridge: "bridge",
    trunkPorts: ["ether5"],
    networks: [net("main", 10, true), net("guest", 20, true), net("wired", 30, false)]
});
const passwords = { main: "a-long-passphrase", guest: "another-passphrase" };
const here = { network: "n1", wlan: "w1" };

describe("wifiToReapply", () => {
    it("takes the networks whose Wi-Fi was never made", () => {
        expect(wifiToReapply(plan, {}, new Set(), passwords)).toEqual(["main", "guest"]);
    });

    it("takes a network whose map has a network record but no Wi-Fi record", () => {
        const map = { main: { network: "n1" }, guest: { network: "n2", wlan: "w2" } };
        expect(wifiToReapply(plan, map, new Set(["w2"]), passwords)).toEqual(["main"]);
    });

    it("takes a network whose Wi-Fi is gone from the controller", () => {
        const map = { main: here, guest: { network: "n2", wlan: "w2" } };
        expect(wifiToReapply(plan, map, new Set(["w1"]), passwords)).toEqual(["guest"]);
    });

    it("leaves alone what is already there", () => {
        const map = { main: here, guest: { network: "n2", wlan: "w2" } };
        expect(wifiToReapply(plan, map, new Set(["w1", "w2"]), passwords)).toEqual([]);
    });

    it("skips a network without Wi-Fi or without a stored password", () => {
        expect(wifiToReapply(plan, {}, new Set(), { main: "a-long-passphrase" })).toEqual([
            "main"
        ]);
        expect(wifiToReapply(plan, {}, new Set(), {})).toEqual([]);
    });

    it("has nothing to do for a plan without networks", () => {
        const empty = networkPlanSchema.parse({ bridge: "bridge", trunkPorts: [], networks: [] });
        expect(wifiToReapply(empty, {}, new Set(), passwords)).toEqual([]);
    });
});

describe("backoffMs", () => {
    it("waits longer after each failure, up to an hour", () => {
        expect(backoffMs(0)).toBe(0);
        expect(backoffMs(1)).toBe(120_000);
        expect(backoffMs(2)).toBe(240_000);
        expect(backoffMs(3)).toBe(480_000);
        expect(backoffMs(50)).toBe(3_600_000);
    });
});
