/**
 * The Router landing's cards: lines say which one carries traffic, which waits and
 * which is down; networks carry their device count and portal; an access point that
 * is offline is something to look at. And what makes a machine a public server.
 */

import { describe, expect, it } from "vitest";
import { looksLikePublicServer } from "@/lib/router/assist";
import {
    alertCount,
    clientsByNetwork,
    controllerCard,
    routerCard,
    OVERVIEW_ROWS
} from "@/lib/router/overview";
import type { WanPlan } from "@/lib/router/equipment/wan";
import type { NetworkPlan } from "@/lib/router/equipment/networks";

const wan = (interfaceName: string, extra = {}) => ({
    interface: interfaceName,
    status: "bound",
    address: "198.51.100.2/24",
    gateway: null,
    active: false,
    ...extra
});

const status = (wans: unknown[]) =>
    ({
        board: "CCR2004",
        version: "7.16",
        uptime: "3d",
        wans
    }) as never;

const WAN_PLAN = {
    mode: "failover",
    lines: [
        { id: "a", name: "Fiber", interface: "ether1" },
        { id: "b", name: "Starlink", interface: "ether2" }
    ]
} as unknown as WanPlan;

const PLAN = {
    networks: [
        { id: "lan", name: "Office", vlan: 10, wifi: { ssid: "office" }, portal: null },
        { id: "gst", name: "Guests", vlan: 20, wifi: { ssid: "guests" }, portal: { mode: "both" } }
    ]
} as unknown as NetworkPlan;

describe("routerCard", () => {
    it("names the line in use, the one waiting, and lists networks with their devices", () => {
        const counts = clientsByNetwork([
            { online: true, network: { id: "lan" } },
            { online: true, network: { id: "lan" } },
            { online: false, network: { id: "lan" } },
            { online: true, network: { id: "gst" } },
            { online: true, network: null }
        ]);
        const card = routerCard({
            status: status([wan("ether1", { active: true }), wan("ether2")]),
            networks: PLAN,
            wan: WAN_PLAN,
            counts
        });
        expect(card.mode).toBe("failover");
        expect(card.lines.map((line) => [line.name, line.state])).toEqual([
            ["Fiber", "active"],
            ["Starlink", "standby"]
        ]);
        expect(card.networks.map((n) => [n.name, n.clients, n.portal])).toEqual([
            ["Office", 2, null],
            ["Guests", 1, "both"]
        ]);
        expect(card.clients).toBe(3);
        expect(card.alerts).toEqual([]);
    });

    it("flags a down line and a router with no line carrying traffic", () => {
        const card = routerCard({
            status: status([wan("ether1", { unreachable: true }), wan("ether2")]),
            networks: null,
            wan: WAN_PLAN,
            counts: null
        });
        expect(card.alerts).toEqual([
            { code: "noInternet" },
            { code: "lineDown", name: "Fiber" }
        ]);
        expect(card.clients).toBeNull();
        expect(alertCount([card, null])).toBe(2);
    });

    it("lists the lines a router has that Polaris does not manage yet", () => {
        const card = routerCard({
            status: status([wan("ether5", { active: true })]),
            networks: null,
            wan: null,
            counts: null
        });
        expect(card.mode).toBeNull();
        expect(card.lines.map((line) => line.name)).toEqual(["ether5"]);
    });

    it("lists a bounded number of networks and counts the rest", () => {
        const many = {
            networks: Array.from({ length: OVERVIEW_ROWS + 5 }, (_, at) => ({
                id: `n${at}`,
                name: `N${at}`,
                vlan: at + 2,
                wifi: null,
                portal: null
            }))
        } as unknown as NetworkPlan;
        const card = routerCard({ status: status([]), networks: many, wan: null, counts: null });
        expect(card.networks).toHaveLength(OVERVIEW_ROWS);
        expect(card.networksTotal).toBe(OVERVIEW_ROWS + 5);
    });
});

describe("controllerCard", () => {
    it("counts access points online and flags the offline ones", () => {
        const card = controllerCard({
            unifiOs: false,
            devices: [
                { mac: "a", name: "Lobby", model: "U7", state: "connected", clients: 4 },
                { mac: "b", name: "", model: "U6", state: "offline", clients: null }
            ],
            wlans: [],
            networks: [],
            totals: { devices: 2, wlans: 3 }
        } as never);
        expect(card.online).toBe(1);
        expect(card.clients).toBe(4);
        expect(card.wifiNetworks).toBe(3);
        expect(card.alerts).toEqual([{ code: "apOffline", name: "U6" }]);
    });
});

describe("looksLikePublicServer", () => {
    it("is a machine whose every port has a public address", () => {
        expect(looksLikePublicServer([{ addresses: ["9.9.9.9/24"] }])).toBe(true);
    });

    it("is not a machine with a private port or a free port", () => {
        expect(looksLikePublicServer([{ addresses: ["192.168.1.5/24"] }])).toBe(false);
        expect(looksLikePublicServer([{ addresses: ["9.9.9.9/24"] }, { addresses: [] }])).toBe(
            false
        );
        expect(looksLikePublicServer([])).toBe(false);
    });
});
