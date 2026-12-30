import { describe, expect, it } from "vitest";
import * as rules from "@/lib/router/alerts/rules";
import { starlinkGateways } from "@/lib/router/starlink/rules";
import { outageWrites, uptimeShare } from "@/lib/router/alerts/line-history";
import { loopGuardPorts } from "@/lib/router/equipment/loop-guard";
import { diff } from "@/lib/router/equipment/reconcile";
import { readStatus, RouterOs } from "@/lib/router/equipment/routeros";
import { preApplyBeyondKept, preApplyStem, isBackupName } from "@/lib/router/equipment/system";
import {
    downScript,
    sharedSubnets,
    upScript,
    wanDesiredState,
    wanPlanSchema,
    type WanPlan
} from "@/lib/router/equipment/wan";

const line = (id: string, port: string, probe: string) => ({
    id,
    name: id,
    interface: port,
    addressing: "static" as const,
    gateway: "192.168.1.1",
    probe,
    weight: 1,
    distance: null,
    clampMss: false,
    peerDns: null
});
const PLAN: WanPlan = wanPlanSchema.parse({
    mode: "failover",
    lines: [line("a", "ether1", "208.67.222.222"), line("b", "ether2", "208.67.220.220")]
});

describe("line checks", () => {
    it("tests several pings at a time, through each line's own port", () => {
        const state = wanDesiredState(PLAN, new Map());
        const watch = state.owned.find((one) => one.key === "wan:a:watch")!;
        expect(watch.fields).toMatchObject({ interval: "3s", "packet-count": "5", "packet-interval": "300ms" });
        const probe = state.owned.find((one) => one.key === "wan:b:probe")!;
        expect(probe.fields.gateway).toBe("192.168.1.1%ether2");
    });

    it("leaves a line only while another line's own check is up", () => {
        const script = downScript(PLAN, PLAN.lines[0]!, null);
        expect(script).toContain('comment="polaris:wan:b:watch" or comment="polaris:wan:b:watch2"');
        expect(script).toMatch(/status="up"\]\]>0\) do=\{.*disabled=yes/);
    });

    it("never reads its own probe routes as lines", () => {
        const status = readStatus({
            resource: {},
            interfaces: [],
            addresses: [],
            routes: [
                { comment: "polaris:wan:a:default", gateway: "208.67.222.222", "dst-address": "0.0.0.0/0" }
            ],
            dhcpClients: [],
            listMembers: []
        });
        expect(status.wans).toEqual([]);
    });

    it("keeps a fixed line whose only default route is Polaris's", () => {
        const status = readStatus({
            resource: {},
            interfaces: [],
            addresses: [],
            routes: [
                {
                    comment: "polaris:wan:a:probe",
                    gateway: "192.0.2.1%ether1",
                    "dst-address": "208.67.222.222/32"
                },
                {
                    comment: "polaris:wan:a:default",
                    gateway: "208.67.222.222",
                    "dst-address": "0.0.0.0/0",
                    active: "true"
                }
            ],
            dhcpClients: [],
            listMembers: []
        });
        expect(status.wans).toMatchObject([
            { interface: "ether1", status: "static", gateway: "192.0.2.1", active: true }
        ]);
    });

    it("goes back only once the line has stayed up", () => {
        const script = upScript(PLAN, PLAN.lines[0]!);
        expect(script).toContain(":delay 15s;:if ([:len");
        expect(script).toContain("else={:foreach c in=");
    });

    it("marks a leased line without internet", () => {
        const status = readStatus({
            resource: {},
            interfaces: [],
            addresses: [],
            routes: [{ comment: "polaris:wan:a:probe", gateway: "192.168.1.1%ether1", "dst-address": "1.1.1.1/32" }],
            dhcpClients: [{ interface: "ether1", status: "bound" }],
            listMembers: [],
            watches: [
                { comment: "polaris:wan:a:watch", status: "down" },
                { comment: "polaris:wan:a:watch2", status: "down" }
            ]
        });
        expect(status.wans[0]!.noInternet).toBe(true);
    });

    it("finds two lines in one address range", () => {
        expect(
            sharedSubnets([
                { interface: "ether1", address: "192.168.1.128/24" },
                { interface: "ether2", address: "192.168.1.234/24" },
                { interface: "ether3", address: "100.64.0.2/10" }
            ])
        ).toEqual([["ether1", "ether2"]]);
    });
});

describe("router file ids", () => {
    it("accepts the long ids RouterOS 7.23 gives files, and nothing that changes the path", async () => {
        const urls: string[] = [];
        const router = new RouterOs({ base: "https://r", username: "u", password: "p" }, async (request) => {
            urls.push(request.url);
            return { status: 200, cookies: [], header: () => null, text: "" };
        });
        await router.set("/file", "**KCRj5cH0AjMSQN4zp3mkXDhQmPdCdpARQWRxatdXusjC7wbpMwNI", { contents: "x" });
        expect(urls[0]).toContain("/rest/file/**KCRj5c");
        await expect(router.remove("/file", "**a/../b")).rejects.toThrow("bad record");
    });
});

describe("protection", () => {
    it("keeps its own copies apart from the ones a person takes", () => {
        const stem = preApplyStem(new Date("2026-12-25T10:00:00Z"));
        expect(stem).toBe("polaris-preapply-20261225-100000");
        expect(isBackupName(`${stem}.backup`)).toBe(false);
        const files = [1, 2, 3, 4].map((day) => ({ name: `polaris-preapply-2026122${day}-100000.backup` }));
        expect(preApplyBeyondKept(files)).toEqual([files[0]]);
    });

    it("guards only access ports of a bridge without spanning tree", () => {
        const members = ["ether3", "ether4"].map((port) => ({ bridge: "bridge", interface: port }));
        const ethernets = ["ether1", "ether3", "ether4"].map((name) => ({ name, "loop-protect": "default" }));
        const keep = new Set(["ether4"]);
        expect(loopGuardPorts([{ name: "bridge", "protocol-mode": "none" }], members, ethernets, keep)).toEqual(["ether3"]);
        expect(loopGuardPorts([{ name: "bridge", "protocol-mode": "rstp" }], members, ethernets, keep)).toEqual([]);
    });
});

describe("restarts and outages", () => {
    it("tells a restart from a drifting clock", () => {
        const first = rules.restarts({}, new Map([["router:r:self", 1000]]), 2_000_000);
        expect(first.restarted).toEqual([]);
        const same = rules.restarts(first.next, new Map([["router:r:self", 1055]]), 2_060_000);
        expect(same.restarted).toEqual([]);
        const again = rules.restarts(same.next, new Map([["router:r:self", 20]]), 2_120_000);
        expect(again.restarted).toEqual(["router:r:self"]);
        expect(rules.groupRestarts(again.restarted, () => "Router")[0]!.event).toBe("network.routerRebooted");
    });

    it("opens an outage when a line drops and closes it when it returns", () => {
        const key = rules.lineKey("r", "ether1");
        const watch = (up: boolean, changedAt: number) => ({
            [key]: { up, since: changedAt, differing: 0, told: false, toldAt: null, changedAt }
        });
        expect(outageWrites([], watch(false, 10), 12)).toEqual({
            open: [{ routerId: "r", line: "ether1", startedAt: 10 }],
            close: []
        });
        const open = [{ id: "one", routerId: "r", line: "ether1", startedAt: 10 }];
        expect(outageWrites(open, watch(false, 10), 15)).toEqual({ open: [], close: [] });
        expect(outageWrites(open, watch(true, 20), 22).close).toEqual([{ id: "one", endedAt: 20 }]);
        // A line that is gone from its router is closed at the pass that misses it.
        expect(outageWrites(open, {}, 30).close).toEqual([{ id: "one", endedAt: 30 }]);
    });

    it("says how much of the watched time a line was up", () => {
        const outages = [{ from: 50, to: 75 }];
        expect(uptimeShare(outages, 0, 100, 100)).toBe(0.75);
        // Only the watched part counts, and nothing watched is no figure.
        expect(uptimeShare(outages, 50, 100, 100)).toBe(0.5);
        expect(uptimeShare([{ from: 90, to: null }], 0, 100, 100)).toBe(0.9);
        expect(uptimeShare([], null, 100, 100)).toBeNull();
    });

    it("dates a change from the first pass that saw it", () => {
        const start = rules.step(undefined, true, 0).watch;
        const one = rules.step(start, false, 60).watch;
        const two = rules.step(one, false, 120).watch;
        const three = rules.step(two, false, 180).watch;
        expect(three).toMatchObject({ up: false, first: 0, changedAt: 60 });
        expect(three.differingSince).toBeUndefined();
    });
});

describe("records the router made itself", () => {
    it("are never changed or removed: RouterOS refuses to", () => {
        const dynamic = {
            ".id": "*13",
            comment: "polaris:wan:old",
            chain: "srcnat",
            action: "masquerade",
            dynamic: "true"
        };
        const ops = diff(
            wanDesiredState(PLAN, new Map()),
            new Map([["/ip/firewall/nat", [dynamic]]])
        );
        expect(ops.filter((op) => op.kind !== "add")).toEqual([]);
    });
});

describe("the route to a Starlink dish", () => {
    const plan = (name: string): WanPlan =>
        wanPlanSchema.parse({
            mode: "failover",
            lines: [
                { ...line("a", "ether1", "208.67.222.222"), name: "Fiber" },
                { ...line("b", "ether2", "208.67.220.220"), name, addressing: "dhcp", gateway: null }
            ]
        });
    // Both providers handing out the same gateway: only the port tells them apart.
    const leases = new Map([["ether2", "192.168.1.1"]]);
    const toDish = (state: ReturnType<typeof wanDesiredState>) =>
        state.owned.filter((one) => one.fields["dst-address"] === "192.168.100.1/32");

    it("goes through the Starlink line's own port, and follows its lease", () => {
        const state = wanDesiredState(plan("Starlink"), leases);
        expect(toDish(state).map((one) => [one.key, one.fields.gateway])).toEqual([
            ["wan:b:dish", "192.168.1.1%ether2"]
        ]);
        const client = state.foreign.find((one) => one.value === "ether2")!;
        expect(client.fields.script).toContain('comment="polaris:wan:b:dish"');
    });

    it("adds no default route and leaves a plan with no Starlink line alone", () => {
        const defaults = (name: string) =>
            wanDesiredState(plan(name), leases).owned.filter(
                (one) => one.fields["dst-address"] === "0.0.0.0/0"
            );
        expect(defaults("Starlink")).toEqual(defaults("Cable"));
        expect(toDish(wanDesiredState(plan("Cable"), leases))).toEqual([]);
    });
});

describe("a Starlink router behind a line, whatever the line is called", () => {
    const gateways = new Map([
        ["ether1", "192.168.1.1"],
        ["ether2", "192.168.1.1"]
    ]);
    // Same gateway address on both: the ARP entry's port tells them apart.
    const arp = [
        { interface: "ether1", address: "192.168.1.1", "mac-address": "02:00:00:00:00:01" },
        { interface: "ether2", address: "192.168.1.1", "mac-address": "00:26:12:00:00:02" }
    ];

    it("is told by the gateway's MAC, and remembered while the table has no entry", () => {
        expect(starlinkGateways(gateways, arp, [])).toEqual(["ether2"]);
        expect(starlinkGateways(gateways, [], ["ether2"])).toEqual(["ether2"]);
        expect(starlinkGateways(gateways, arp, ["ether1"])).toEqual(["ether2"]);
    });

    it("gets the route to the dish", () => {
        const plan = wanPlanSchema.parse({
            mode: "failover",
            lines: [line("a", "ether1", "208.67.222.222"), line("b", "ether2", "208.67.220.220")]
        });
        const state = wanDesiredState(plan, new Map(), new Set(), new Set(), {
            starlink: new Set(["ether2"])
        });
        const dish = state.owned.filter((one) => one.key.endsWith(":dish"));
        expect(dish.map((one) => [one.key, one.fields.gateway])).toEqual([
            ["wan:b:dish", "192.168.1.1%ether2"]
        ]);
    });
});
