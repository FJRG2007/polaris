/** What each port of a router does under a plan, as every picker and the front panel read it. */

import { describe, expect, it } from "vitest";
import { portRoles, rosPortEntries } from "@/lib/router/equipment/port-roles";

const PLAN = {
    trunkPorts: ["ether5"],
    serverPort: "ether6",
    networks: [
        { vlan: 10, accessPorts: ["ether3"], polarisReach: true },
        { vlan: 20, accessPorts: ["ether4"], polarisReach: false }
    ]
};

describe("portRoles", () => {
    it("names every port in use, the server's included, with the VLANs on it", () => {
        const { roles, vlans } = portRoles(PLAN, ["ether1"]);
        expect(roles).toEqual({
            ether1: "wan",
            ether3: "lan",
            ether4: "lan",
            ether5: "trunk",
            ether6: "trunk"
        });
        expect(vlans).toEqual({ ether3: [10], ether4: [20], ether5: [10, 20], ether6: [10] });
        expect(portRoles(null, []).roles).toEqual({});
    });

    it("leaves only a port nothing uses without a label", () => {
        const ports = ["ether1", "ether2", "ether5"].map((name) => ({
            name,
            type: "ether",
            running: true,
            disabled: false,
            sfp: false,
            cage: null,
            comment: "",
            addresses: []
        }));
        const entries = rosPortEntries(ports, portRoles(PLAN, ["ether1"]), (role) => role);
        expect(entries.map((one) => one.useLabel)).toEqual(["wan", null, "trunk"]);
    });
});
