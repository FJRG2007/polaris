/**
 * The networks draft says what stops it from being applied, naming the network
 * it is about, before the operator presses Apply. Pure; no router involved.
 */

import { describe, expect, it } from "vitest";
import { planProblem } from "@/lib/router/equipment/networks";

const home = {
    id: "home1",
    name: "Home",
    vlan: 10,
    cidr: "10.10.0.0/24",
    gateway: "10.10.0.1",
    dhcp: true,
    role: "trusted",
    internet: true,
    accessPorts: [],
    wifi: null
} as const;
const things = {
    ...home,
    id: "iot1",
    name: "Things",
    vlan: 30,
    cidr: "10.30.0.0/24",
    gateway: "10.30.0.1",
    role: "iot"
} as const;
const plan = (networks: object[]) => ({ bridge: "bridge", trunkPorts: [], networks }) as never;

describe("a networks draft", () => {
    it("applies as it is when nothing clashes", () => {
        expect(planProblem(plan([home, things]))).toBeNull();
    });

    it("names the network that takes a VLAN already in use", () => {
        expect(planProblem(plan([home, { ...things, vlan: 10 }]))).toEqual({
            code: "vlanTaken",
            name: "Things"
        });
    });

    it("names the network whose subnet overlaps another", () => {
        expect(
            planProblem(plan([home, { ...things, cidr: "10.10.0.128/25", gateway: "10.10.0.129" }]))
        ).toEqual({
            code: "subnetOverlap",
            name: "Things"
        });
    });
});
