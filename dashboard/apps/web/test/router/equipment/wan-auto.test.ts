/**
 * Two internet lines on one router with no plan: Polaris makes the failover plan
 * itself, wired line first and Starlink behind it, without interrupting the line
 * in use, and takes over the records an operator made by hand. Pure decisions
 * first, then the whole pass against recorded router replies; no hardware.
 */

import * as fx from "./fixtures/replay";
import { diff } from "@/lib/router/equipment/reconcile";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { dhcpScript, wanDesiredState, wanPlanSchema } from "@/lib/router/equipment/wan";
import {
    autoPlan,
    isHandWanRecord,
    uplinksOf,
    wantsAutoPlan,
    type RouterReplies
} from "@/lib/router/equipment/wan-auto";

const settings = new Map<string, string>();

vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string | null) => {
        if (value === null) settings.delete(key);
        else settings.set(key, value);
    }
}));
vi.mock("@/lib/tls/managed-certificates", () => ({
    sealText: (value: string) => `sealed:${Buffer.from(value).toString("base64")}`,
    openText: (stored: string | null) =>
        stored?.startsWith("sealed:") ? Buffer.from(stored.slice(7), "base64").toString() : null
}));

const service = await import("@/lib/router/equipment/service");
const { adoptLines, storedWan } = await import("@/lib/router/equipment/network-service");

/** The incident: both providers' routers hand out 192.168.1.0/24 with gateway 192.168.1.1. */
const clients = [
    {
        ".id": "*1",
        interface: "ether1",
        status: "bound",
        address: "192.168.1.50/24",
        gateway: "192.168.1.1",
        "add-default-route": "no"
    },
    {
        ".id": "*2",
        interface: "ether2",
        status: "bound",
        address: "192.168.1.234/24",
        gateway: "192.168.1.1",
        "add-default-route": "no"
    }
];
const handRoutes = [
    {
        ".id": "*A",
        comment: "polaris:wan-probe ether1",
        "dst-address": "1.0.0.1/32",
        gateway: "192.168.1.1%ether1"
    },
    {
        ".id": "*B",
        comment: "polaris:wan-probe guard",
        "dst-address": "1.0.0.1/32",
        blackhole: "true",
        distance: "250"
    },
    {
        ".id": "*C",
        comment: "polaris:wan-primary ether1",
        "dst-address": "0.0.0.0/0",
        gateway: "1.0.0.1",
        distance: "1",
        active: "true"
    },
    {
        ".id": "*D",
        comment: "polaris:wan-failover ether2 starlink",
        "dst-address": "0.0.0.0/0",
        gateway: "192.168.1.1%ether2",
        distance: "2"
    }
];
const handWatch = {
    ".id": "*F1",
    comment: "polaris:wan-failover ether1 internet check",
    host: "1.0.0.1",
    interval: "1s"
};
const replies = (extra: Partial<RouterReplies> = {}): RouterReplies => ({
    clients,
    routes: handRoutes,
    addresses: [],
    interfaces: [],
    ...extra
});
const shared = new Map([
    ["ether1", "192.168.1.1"],
    ["ether2", "192.168.1.1"]
]);

describe("which uplinks a router has", () => {
    it("reads the bound DHCP lines and ignores the hand-made recursive routes", () => {
        expect(uplinksOf(replies()).map((one) => [one.interface, one.backup, one.rank])).toEqual([
            ["ether1", false, -1],
            ["ether2", true, 1]
        ]);
    });

    it("skips a lease that is not bound", () => {
        const found = uplinksOf(
            replies({ clients: [clients[0]!, { ...clients[1]!, status: "searching..." }] })
        );
        expect(found.map((one) => one.interface)).toEqual(["ether1"]);
    });

    it("counts a carrier-grade NAT lease as the line to fall back on", () => {
        const found = uplinksOf({
            ...replies({ routes: [] }),
            clients: [clients[0]!, { ...clients[1]!, address: "100.72.4.9/10" }]
        });
        expect(found.find((one) => one.interface === "ether2")?.backup).toBe(true);
    });

    it("finds a static default route and the port it is on", () => {
        const found = uplinksOf({
            clients: [clients[1]!],
            routes: [
                { ".id": "*S", "dst-address": "0.0.0.0/0", gateway: "203.0.113.1", active: "true" }
            ],
            addresses: [
                { interface: "sfp-sfpplus1", address: "203.0.113.20/24", network: "203.0.113.0" }
            ],
            interfaces: []
        });
        expect(found.map((one) => [one.interface, one.addressing, one.gateway])).toEqual([
            ["ether2", "dhcp", "192.168.1.1"],
            ["sfp-sfpplus1", "static", "203.0.113.1"]
        ]);
    });

    it("recognizes exactly the records the operator made by hand", () => {
        for (const comment of [
            "polaris:wan-primary ether1",
            "polaris:wan-failover ether2 starlink",
            "polaris:wan-probe ether1",
            "polaris:wan-probe guard"
        ])
            expect(isHandWanRecord(comment)).toBe(true);
        for (const comment of ["polaris:wan:fiber:probe", "polaris:wan-other", "", undefined])
            expect(isHandWanRecord(comment)).toBe(false);
    });
});

describe("the plan Polaris makes", () => {
    it("puts the wired line first and Starlink behind it, on probes of their own", () => {
        const plan = autoPlan(uplinksOf(replies()), new Set(["1.1.1.1", "9.9.9.9"]))!;
        expect(plan.mode).toBe("failover");
        expect(plan.lines.map((one) => [one.interface, one.name, one.probe])).toEqual([
            ["ether1", "ether1", "208.67.222.222"],
            ["ether2", "Starlink", "208.67.220.220"]
        ]);
    });

    it("puts the wired line first whatever the order of the ports", () => {
        const flipped = uplinksOf(
            replies({ routes: [], interfaces: [{ name: "ether1", comment: "Starlink" }] })
        );
        expect(autoPlan(flipped)!.lines.map((one) => one.interface)).toEqual(["ether2", "ether1"]);
    });

    it("never takes a probe the router uses as DNS", () => {
        const plan = autoPlan(uplinksOf(replies()), new Set(["208.67.222.222"]))!;
        expect(plan.lines[0]!.probe).toBe("208.67.220.220");
    });

    it("makes nothing of one line", () => {
        expect(autoPlan(uplinksOf(replies({ clients: [clients[0]!] })))).toBeNull();
    });

    it("binds probe routes to each port when both lines share 192.168.1.1", () => {
        const state = wanDesiredState(autoPlan(uplinksOf(replies()))!, shared);
        const probes = state.owned.filter(
            (one) => one.menu === "/ip/route" && /:probe2?$/.test(one.key)
        );
        expect(probes.map((one) => one.fields.gateway).sort()).toEqual([
            "192.168.1.1%ether1",
            "192.168.1.1%ether1",
            "192.168.1.1%ether2",
            "192.168.1.1%ether2"
        ]);
        expect(
            state.owned.some(
                (one) => one.menu === "/ip/route" && one.fields.gateway === "192.168.1.1"
            )
        ).toBe(false);
    });

    it("binds the DHCP script's route update to the port too", () => {
        expect(dhcpScript({ id: "fiber", interface: "ether1" })).toContain(
            '($"gateway-address" . "%ether1")'
        );
    });

    it("guards each probe with a blackhole far behind", () => {
        const state = wanDesiredState(autoPlan(uplinksOf(replies()))!, shared);
        const guards = state.owned.filter((one) => one.key.includes(":guard"));
        expect(guards).toHaveLength(4);
        for (const guard of guards)
            expect(guard.fields).toMatchObject({ blackhole: "yes", distance: "250" });
    });
});

describe("when Polaris makes it", () => {
    const two = uplinksOf(replies());
    const saved = wanPlanSchema.parse(autoPlan(two));
    const empty = { mode: "failover", lines: [] } as const;

    it("makes one when none was ever saved", () => {
        expect(wantsAutoPlan(empty, null, two)).toBe(true);
    });

    it("leaves a plan a person saved alone, and does not redo one they emptied", () => {
        expect(wantsAutoPlan(saved, { by: "user" }, two)).toBe(false);
        expect(wantsAutoPlan(saved, null, two)).toBe(false);
        expect(wantsAutoPlan(empty, { by: "user" }, two)).toBe(false);
    });

    it("remakes its own plan when a new uplink appears, not when one disappears", () => {
        const third = uplinksOf(
            replies({
                clients: [
                    ...clients,
                    {
                        ...clients[0]!,
                        ".id": "*3",
                        interface: "ether3",
                        address: "10.9.9.2/24",
                        gateway: "10.9.9.1"
                    }
                ]
            })
        );
        expect(wantsAutoPlan(saved, { by: "auto" }, third)).toBe(true);
        expect(wantsAutoPlan(saved, { by: "auto" }, two)).toBe(false);
        expect(wantsAutoPlan(saved, { by: "auto" }, two.slice(0, 1))).toBe(false);
        const grown = autoPlan(third, new Set(), saved)!;
        expect(grown.lines.map((one) => one.interface)).toEqual(["ether1", "ether3", "ether2"]);
        expect(grown.lines.find((one) => one.interface === "ether1")).toMatchObject({
            id: saved.lines[0]!.id,
            probe: saved.lines[0]!.probe
        });
    });
});

describe("taking over the hand-made records", () => {
    const plan = wanPlanSchema.parse(autoPlan(uplinksOf(replies())));
    const held = new Set(plan.lines.map((one) => one.id));
    const desired = wanDesiredState(plan, shared, held);
    const current = new Map([
        ["/ip/route", handRoutes],
        ["/tool/netwatch", [handWatch]],
        [
            "/ip/dhcp-client",
            clients.map((one, at) => ({
                ...one,
                script: dhcpScript(plan.lines[at]!)
            }))
        ]
    ]);

    it("adds every route of the plan before it removes any of the operator's", () => {
        const ops = diff(desired, current);
        const kinds = ops.filter((op) => op.menu === "/ip/route").map((op) => op.kind);
        expect(kinds.lastIndexOf("add")).toBeGreaterThan(-1);
        expect(kinds.indexOf("remove")).toBeGreaterThan(kinds.lastIndexOf("add"));
        const removed = ops
            .filter((op) => op.menu === "/ip/route" && op.kind === "remove")
            .map((op) => (op.kind === "remove" ? op.before.comment : ""));
        expect(removed.sort()).toEqual(handRoutes.map((one) => one.comment).sort());
        const watches = ops.filter((op) => op.menu === "/tool/netwatch");
        expect(watches[0]).toMatchObject({ kind: "add" });
        expect(watches.at(-1)).toMatchObject({ kind: "remove" });
    });
});

describe("the whole pass, against the incident's router", () => {
    const PIN = Array.from({ length: 32 }, () => "AB").join(":");
    const routerInput = {
        kind: "routeros",
        name: "Core router",
        host: "192.168.88.1",
        port: null,
        scheme: "https",
        username: "admin",
        password: "s3cret pass",
        site: "",
        fingerprint: PIN.toLowerCase()
    };
    const add = () =>
        fx.replay(
            fx.on("GET", "/rest/system/resource", { body: fx.ROS_RESOURCE }),
            fx.on("GET", "/rest/interface", { body: fx.ROS_INTERFACES }),
            fx.on("GET", "/rest/ip/address", { body: fx.ROS_ADDRESSES }),
            fx.on("GET", "/rest/ip/route", { body: fx.ROS_ROUTES }),
            fx.on("GET", "/rest/ip/dhcp-client", { body: fx.ROS_DHCP_CLIENTS })
        );
    const incident = () =>
        fx.replay(
            fx.on("GET", "/rest/system/resource", { body: fx.ROS_RESOURCE }),
            fx.on("GET", "/rest/ip/dhcp-client", { body: clients }),
            fx.on("GET", "/rest/ip/route", { body: handRoutes }),
            fx.on("GET", "/rest/tool/netwatch", { body: [handWatch] }),
            fx.on("GET", "/rest/ip/dns", { body: { servers: "1.1.1.1,9.9.9.9" } }),
            fx.on("GET", "/rest/interface/list", { body: [{ ".id": "*2000010", name: "LAN" }] }),
            fx.on("GET", "/rest/system/script/job", { body: [{ ".id": "*2F" }] }),
            (request) => (request.method === "GET" ? { body: [] } : undefined),
            fx.on("POST", "/rest/execute", { body: { ret: "*2F" } }),
            fx.on("DELETE", "/rest/system/script/job/*2F", { status: 204 }),
            (request) =>
                request.method === "PUT" ? { status: 201, body: { ".id": "*99" } } : undefined,
            (request) => (request.method === "PATCH" ? { body: {} } : undefined),
            (request) => (request.method === "DELETE" ? { status: 204 } : undefined)
        );

    beforeEach(() => settings.clear());

    it("applies the plan, keeps the line in use routed, and remembers it made it", async () => {
        const router = await service.addEquipment(routerInput, add());
        const transport = incident();
        const found = await adoptLines(router.id, 2, transport);
        expect(found).toMatchObject({ primary: "ether1", backups: ["Starlink"] });

        const saved = await storedWan(router.id);
        expect(saved.lines.map((one) => one.interface)).toEqual(["ether1", "ether2"]);
        expect(JSON.parse(settings.get(`router.equipment.wan-maker.${router.id}`)!)).toEqual({
            by: "auto"
        });

        const writes = transport.sent
            .filter((one) => /\/ip\/route|\/tool\/netwatch/.test(one.url))
            .filter((one) => one.method === "PUT" || one.method === "DELETE");
        const methods = writes.map((one) => one.method);
        expect(methods.indexOf("DELETE")).toBeGreaterThan(methods.lastIndexOf("PUT"));
        const gateways = transport.sent
            .filter((one) => one.method === "PUT" && one.url.endsWith("/ip/route"))
            .map((one) => (JSON.parse(one.body!) as Record<string, string>).gateway)
            .filter(Boolean);
        expect(gateways).toContain("192.168.1.1%ether1");
        expect(gateways).toContain("192.168.1.1%ether2");
    });

    it("does nothing a second time, and nothing at all for one line", async () => {
        const router = await service.addEquipment(routerInput, add());
        await adoptLines(router.id, 2, incident());
        const again = incident();
        expect(await adoptLines(router.id, 2, again)).toBeNull();
        expect(again.sent.some((one) => one.method !== "GET")).toBe(false);
        const alone = incident();
        expect(await adoptLines(router.id, 1, alone)).toBeNull();
        expect(alone.sent).toHaveLength(0);
    });

    it("leaves a router whose person saved lines alone", async () => {
        const router = await service.addEquipment(routerInput, add());
        settings.set(
            `router.equipment.wan.${router.id}`,
            JSON.stringify(autoPlan(uplinksOf(replies())))
        );
        settings.set(`router.equipment.wan-maker.${router.id}`, JSON.stringify({ by: "user" }));
        const transport = incident();
        expect(await adoptLines(router.id, 2, transport)).toBeNull();
        expect(transport.sent.some((one) => one.method !== "GET")).toBe(false);
    });
});
