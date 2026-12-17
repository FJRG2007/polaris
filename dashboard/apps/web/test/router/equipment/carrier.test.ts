/**
 * What a plan's networks ride on: the router's own bridge, whatever it is called, or
 * the one port that carries everything when it belongs to no bridge.
 */

import { describe, expect, it } from "vitest";
import { carrierOf, keepsPorts, serverPortApart } from "@/lib/router/equipment/carrier";
import { desiredState, networkPlanSchema } from "@/lib/router/equipment/networks";

const network = (over: object = {}) => ({
    id: "home1",
    name: "Home",
    vlan: 20,
    cidr: "10.20.0.0/24",
    gateway: "10.20.0.1",
    dhcp: true,
    role: "trusted",
    internet: true,
    accessPorts: [],
    wifi: { ssid: "Home", security: "wpa2" },
    ...over
});
const plan = (over: object = {}, own: object = {}) =>
    networkPlanSchema.parse({ trunkPorts: ["ether9"], networks: [network(own)], ...over });
const bridges = (...names: string[]) => names.map((name) => ({ name }));
const member = (port: string, bridge: string) => ({ interface: port, bridge });

describe("what the networks ride on", () => {
    it("is the bridge the ports belong to, whatever it is called", () => {
        expect(
            carrierOf(plan(), bridges("bridge", "bridge1"), [member("ether9", "bridge1")])
        ).toEqual({ name: "bridge1" });
    });

    it("is the port itself when it belongs to none", () => {
        expect(carrierOf(plan(), [], [])).toEqual({ name: "ether9" });
        expect(carrierOf(plan(), bridges("lab"), [member("ether3", "lab")])).toEqual({
            name: "ether9"
        });
    });

    it("is refused when the ports do not share one", () => {
        const apart = { refusal: "portsApart" };
        const two = plan({ trunkPorts: ["ether8", "ether9"] });
        expect(
            carrierOf(two, bridges("a", "b"), [member("ether8", "a"), member("ether9", "b")])
        ).toEqual(apart);
        expect(carrierOf(two, bridges("a"), [member("ether8", "a")])).toEqual(apart);
        expect(carrierOf(plan({}, { accessPorts: ["ether3"] }), [], [])).toEqual(apart);
    });

    it("does not count a membership switched off in the router", () => {
        const off = { ...member("ether9", "lan"), disabled: "true" };
        expect(carrierOf(plan(), bridges("lan"), [off])).toEqual({ name: "ether9" });
    });

    it("says when only the server's port is apart from the rest", () => {
        const reached = (over: object = {}) =>
            plan({ serverPort: "ether1", ...over }, { polarisReach: true });
        expect(serverPortApart(reached(), [member("ether1", "lan")])).toBe(true);
        expect(serverPortApart(reached(), [member("ether1", "lan"), member("ether9", "lan")])).toBe(
            false
        );
        expect(serverPortApart(reached({ serverPort: "ether9" }), [])).toBe(false);
        // The trunks are what is wrong: taking the server's port out fixes nothing.
        const split = reached({ trunkPorts: ["ether8", "ether9"] });
        expect(serverPortApart(split, [member("ether1", "lan"), member("ether9", "lan")])).toBe(
            false
        );
    });

    it("knows when a change asks nothing new of the ports", () => {
        const applied = plan({ trunkPorts: ["ether8", "ether9"] });
        expect(
            keepsPorts(plan({ trunkPorts: ["ether8", "ether9"] }, { name: "New" }), applied)
        ).toBe(true);
        expect(keepsPorts(plan(), applied)).toBe(true);
        expect(keepsPorts(plan({ trunkPorts: ["ether7"] }), applied)).toBe(false);
        expect(keepsPorts(applied, plan({ networks: [] }))).toBe(false);
    });

    it("never keeps a port that changes what it does", () => {
        const alone = { bridge: "ether9", trunkPorts: ["ether9"] };
        const applied = plan({ ...alone, serverPort: "ether9" }, { polarisReach: true });
        // The port the networks ride on is no bridge once nothing says it carries them.
        const untrunked = plan(
            { ...alone, trunkPorts: [], serverPort: "ether9" },
            { polarisReach: true }
        );
        expect(keepsPorts(untrunked, applied)).toBe(false);
        expect(
            keepsPorts(plan({ ...alone, trunkPorts: [] }, { accessPorts: ["ether9"] }), applied)
        ).toBe(false);
        expect(
            keepsPorts(
                plan({ trunkPorts: ["ether8"] }, { accessPorts: ["ether9"] }),
                plan({ trunkPorts: ["ether8", "ether9"] })
            )
        ).toBe(false);
    });

    it("needs a single bridge when no port says which", () => {
        const portless = plan({ trunkPorts: [] }, { wifi: null });
        expect(carrierOf(portless, bridges("lan"), [])).toEqual({ name: "lan" });
        expect(carrierOf(portless, bridges("lan", "bridge"), [])).toEqual({ name: "bridge" });
        expect(carrierOf(portless, bridges("lan", "lab"), [])).toEqual({ refusal: "noBridge" });
        expect(carrierOf(portless, [], [])).toEqual({ refusal: "noBridge" });
    });

    it("writes no bridge table, and leaves every bridge alone, on a port of its own", () => {
        const state = desiredState(plan({ bridge: "ether9" }), {
            polarisAddress: null,
            hasLanList: true
        });
        const menus = state.owned.map((one) => one.menu);
        expect(menus).not.toContain("/interface/bridge/vlan");
        expect(state.owned.find((one) => one.menu === "/interface/vlan")?.fields).toMatchObject({
            interface: "ether9",
            "vlan-id": "20"
        });
        expect(state.foreign.filter((one) => one.menu.startsWith("/interface/bridge"))).toEqual([]);
    });
});
