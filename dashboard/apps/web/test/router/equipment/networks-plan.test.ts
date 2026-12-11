/**
 * Networks on a RouterOS router: the records a plan needs, what changes against
 * what the router already holds, and the script that undoes a change if Polaris
 * cannot confirm it. Pure; no router involved.
 */

import { describe, expect, it } from "vitest";
import { diff, inverseScript, quote, rollbackJob, type CurrentState } from "@/lib/router/equipment/reconcile";
import { desiredState, homeAutomationNetwork, networkPlanSchema, type NetworkPlan } from "@/lib/router/equipment/networks";

const iot = {
    id: "iot1",
    name: "Home automation",
    vlan: 30,
    cidr: "10.30.30.0/24",
    gateway: "10.30.30.1",
    dhcp: true,
    role: "iot",
    internet: false,
    accessPorts: ["ether9"],
    wifi: { ssid: "Polaris IoT", security: "wpa2" },
    homeAutomation: true
} as const;
const guest = { ...iot, id: "guest1", name: "Guests", vlan: 40, cidr: "10.40.0.0/24", gateway: "10.40.0.1", role: "guest", internet: true, accessPorts: [], homeAutomation: false } as const;

const plan: NetworkPlan = networkPlanSchema.parse({ bridge: "bridge", trunkPorts: ["ether5"], networks: [iot, guest] });
const context = { polarisAddress: "192.168.88.10", hasLanList: true };

function current(entries: Record<string, Record<string, string>[]>): CurrentState {
    return new Map(Object.entries(entries));
}

const ROUTER = current({
    "/interface/bridge": [{ ".id": "*20", name: "bridge", "vlan-filtering": "false" }],
    "/interface/bridge/port": [
        { ".id": "*1", interface: "ether5", bridge: "bridge", pvid: "1" },
        { ".id": "*2", interface: "ether9", bridge: "bridge", pvid: "1", "frame-types": "admit-all" }
    ],
    "/ip/dns": [{ "allow-remote-requests": "false", servers: "" }],
    "/ip/firewall/filter": [
        { ".id": "*A", chain: "input", action: "accept", "connection-state": "established,related,untracked" },
        { ".id": "*B", chain: "forward", action: "fasttrack-connection" }
    ]
});

describe("a network plan", () => {
    it("refuses two networks on one VLAN, overlapping subnets and a port used twice", () => {
        const bad = networkPlanSchema.safeParse({
            bridge: "bridge",
            trunkPorts: ["ether9"],
            networks: [iot, { ...guest, vlan: 30, cidr: "10.30.30.128/25" }]
        });
        expect(bad.success).toBe(false);
        const messages = bad.error?.issues.map((one) => one.message) ?? [];
        expect(messages).toEqual(expect.arrayContaining(["vlanTaken", "subnetOverlap", "portTaken"]));
    });

    it("refuses a gateway outside its subnet and a name RouterOS would need quoting for", () => {
        expect(networkPlanSchema.safeParse({ ...plan, networks: [{ ...iot, gateway: "10.31.0.1" }] }).success).toBe(false);
        expect(networkPlanSchema.safeParse({ ...plan, trunkPorts: ["ether 5"] }).success).toBe(false);
        expect(networkPlanSchema.safeParse({ ...plan, trunkPorts: ['x";/system reset'] }).success).toBe(false);
    });

    it("suggests a home automation network that does not collide", () => {
        const suggested = homeAutomationNetwork(plan, "Places");
        expect(suggested.vlan).not.toBe(30);
        expect(suggested.role).toBe("iot");
        expect(suggested.internet).toBe(false);
        expect(networkPlanSchema.safeParse({ ...plan, networks: [...plan.networks.map((one) => ({ ...one, homeAutomation: false })), suggested] }).success).toBe(true);
    });
});

describe("the records a plan needs", () => {
    const desired = desiredState(plan, context);
    const of = (menu: string) => desired.owned.filter((one) => one.menu === menu);

    it("gives every network a VLAN interface, address, pool, DHCP server and network", () => {
        expect(of("/interface/vlan").map((one) => one.fields)).toEqual([
            { name: "vlan30-iot1", "vlan-id": "30", interface: "bridge" },
            { name: "vlan40-guest1", "vlan-id": "40", interface: "bridge" }
        ]);
        expect(of("/interface/bridge/vlan")[0]?.fields).toEqual({
            bridge: "bridge",
            "vlan-ids": "30",
            tagged: "bridge,ether5",
            untagged: "ether9"
        });
        expect(of("/ip/address")[0]?.fields).toEqual({ address: "10.30.30.1/24", interface: "vlan30-iot1" });
        expect(of("/ip/dhcp-server/network")[0]?.fields).toMatchObject({ gateway: "10.30.30.1", "dns-server": "10.30.30.1" });
    });

    it("lets the IoT network reach Polaris and DNS, never another network, and not the internet when off", () => {
        const rules = of("/ip/firewall/filter").filter((one) => one.key.startsWith("fw:iot1"));
        expect(rules.map((one) => one.key)).toEqual([
            "fw:iot1:dns-udp",
            "fw:iot1:dns-tcp",
            "fw:iot1:input",
            "fw:iot1:polaris",
            "fw:iot1:lan",
            "fw:iot1:internet"
        ]);
        expect(rules[3]?.fields).toMatchObject({ "dst-address": "192.168.88.10", action: "accept" });
        expect(rules[4]?.fields).toMatchObject({ "out-interface-list": "LAN", "connection-state": "new", action: "drop" });
    });

    it("isolates guests both ways but leaves them the internet", () => {
        const keys = of("/ip/firewall/filter").filter((one) => one.key.startsWith("fw:guest1")).map((one) => one.key);
        expect(keys).toContain("fw:guest1:from-lan");
        expect(keys).not.toContain("fw:guest1:internet");
    });

    it("turns on VLAN filtering only after every VLAN exists, and the PVID of a dedicated port", () => {
        const ops = diff(desired, ROUTER);
        const kinds = ops.map((one) => `${one.kind} ${one.menu}`);
        const filtering = kinds.indexOf("set /interface/bridge");
        expect(filtering).toBeGreaterThan(kinds.lastIndexOf("add /interface/bridge/vlan"));
        expect(ops.find((one) => one.kind === "set" && one.menu === "/interface/bridge/port")).toMatchObject({
            id: "*2",
            fields: { pvid: "30" }
        });
    });

    it("places Polaris's rules ahead of the operator's, in order", () => {
        const adds = diff(desired, ROUTER).filter((one) => one.kind === "add" && one.menu === "/ip/firewall/filter");
        expect(adds.every((one) => one.kind === "add" && one.placeBefore === "*A")).toBe(true);
        // Added newest-first, each before the operator's first rule: the last one added is first.
        expect(adds.at(-1)).toMatchObject({ key: "fw:iot1:dns-udp" });
    });

    it("changes nothing on a router already in that state", () => {
        const applied = new Map(ROUTER);
        for (const record of desired.owned) {
            const list = [...(applied.get(record.menu) ?? [])];
            list.push({ ".id": `*${list.length + 100}`, ...record.fields, comment: `polaris:${record.key}` });
            applied.set(record.menu, list);
        }
        // The rules land ahead of the operator's.
        const filter = applied.get("/ip/firewall/filter")!;
        applied.set("/ip/firewall/filter", [...filter.slice(2), ...filter.slice(0, 2)]);
        applied.set("/interface/bridge", [{ ".id": "*20", name: "bridge", "vlan-filtering": "true" }]);
        applied.set("/interface/bridge/port", [
            { ".id": "*1", interface: "ether5", pvid: "1" },
            { ".id": "*2", interface: "ether9", pvid: "30", "frame-types": "admit-only-untagged-and-priority-tagged" }
        ]);
        applied.set("/ip/dns", [{ "allow-remote-requests": "true" }]);
        expect(diff(desired, applied)).toEqual([]);
    });

    it("removes a network Polaris made once it leaves the plan", () => {
        const left = current({
            "/interface/vlan": [{ ".id": "*9", name: "vlan50-old", "vlan-id": "50", interface: "bridge", comment: "polaris:net:old" }],
            "/interface/bridge/vlan": [{ ".id": "*5", bridge: "bridge", "vlan-ids": "77", comment: "operator's own" }]
        });
        const ops = diff(desiredState({ ...plan, networks: [] }, context), left);
        expect(ops).toEqual([expect.objectContaining({ kind: "remove", menu: "/interface/vlan", id: "*9" })]);
    });
});

describe("the undo script", () => {
    it("escapes what RouterOS reads as special inside a string", () => {
        expect(quote('a"b\\c$d?e')).toBe('"a\\"b\\\\c\\$d\\?e"');
    });

    it("undoes every change, newest first, after the delay", () => {
        const ops = diff(desiredState(plan, context), ROUTER);
        const script = rollbackJob(ops, 120);
        const lines = script.split("\n");
        expect(lines[0]).toBe(":delay 120s");
        expect(script).toContain('/interface bridge set [find name="bridge"] vlan-filtering="false"');
        expect(script).toContain('/interface bridge port set [find interface="ether9"] pvid="1" frame-types="admit-all"');
        expect(script).toContain('/ip dns set allow-remote-requests="false"');
        expect(script).toContain('/interface vlan remove [find comment="polaris:net:iot1"]');
        // The bridge's filtering, set last, is the first thing put back.
        expect(lines.findIndex((one) => one.startsWith("/ip dns set"))).toBeLessThan(
            lines.findIndex((one) => one.startsWith("/interface vlan remove"))
        );
    });

    it("puts back a removed record only if it is not there already", () => {
        const removed = diff(
            desiredState({ ...plan, networks: [] }, context),
            current({ "/ip/address": [{ ".id": "*3", address: "10.9.9.1/24", interface: "vlan9-x", comment: "polaris:net:x", dynamic: "false" }] })
        );
        expect(inverseScript(removed)).toBe(
            ':if ([:len [/ip address find comment="polaris:net:x"]] = 0) do={ /ip address add address="10.9.9.1/24" interface="vlan9-x" comment="polaris:net:x" }'
        );
    });
});
