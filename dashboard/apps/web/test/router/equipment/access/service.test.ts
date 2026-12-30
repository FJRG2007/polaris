/**
 * Who a network lets in and timed access, against recorded router replies: the
 * rule is written on the router, a decision follows to the address list, timed access
 * becomes a gate plus two schedulers, and the operator's own device is never left
 * out without their yes. Addresses are the documentation ranges and the MACs invented.
 */

import * as fx from "../fixtures/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = new Map<string, string>();
const fake = await vi.hoisted(async () => (await import("../clients/known-db")).knownDb());
vi.mock("@polaris/db", () => ({ prisma: fake.prisma }));
const ROUTER_ID = "0b6f1c0e-5a3d-4c1e-9d7a-2f4b8c6d1e91";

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
vi.mock("@/lib/host-address", () => ({ getHostLanIp: async () => "192.0.2.2" }));
vi.mock("@/lib/router/equipment/inform/service", () => ({
    nativeView: async () => ({ devices: [] })
}));

const service = await import("@/lib/router/equipment/service");
const clients = await import("@/lib/router/equipment/clients/service");
const access = await import("@/lib/router/equipment/access/service");
const store = await import("@/lib/router/equipment/clients/policy-store");

const PC = "AA:11:22:33:44:01";
const PHONE = "AA:11:22:33:44:02";
const LEASES = [
    {
        ".id": "*1",
        "mac-address": PC,
        address: "10.99.20.20",
        dynamic: "true",
        "host-name": "DESKTOP-4F2K9QD"
    },
    {
        ".id": "*2",
        "mac-address": PHONE,
        address: "10.99.20.21",
        dynamic: "true",
        "host-name": "iPhone-de-Ana"
    }
];

function router() {
    return fx.replay(
        fx.on("GET", "/rest/ip/dhcp-server/lease", { body: LEASES }),
        fx.on("GET", "/rest/ip/arp", {
            body: LEASES.map((one) => ({
                address: one.address,
                "mac-address": one["mac-address"],
                interface: "vlan20-guest1",
                status: "reachable"
            }))
        }),
        fx.on("GET", "/rest/interface/bridge/host", { body: [] }),
        fx.on("GET", "/rest/ip/firewall/raw", { body: [] }),
        fx.on("GET", "/rest/queue/simple", { body: [] }),
        fx.on("GET", "/rest/ip/firewall/address-list", { body: [] }),
        fx.on("GET", "/rest/system/scheduler", { body: [] }),
        fx.on("GET", "/rest/system/clock", { body: { date: "2030-01-10", time: "12:00:00" } }),
        fx.on("PUT", "/rest/ip/firewall/address-list", { body: {} }),
        fx.on("PUT", "/rest/ip/firewall/raw", { body: {} }),
        fx.on("PUT", "/rest/system/scheduler", { body: {} }),
        fx.on("POST", "/rest/execute", { body: { ret: "*5" } }),
        fx.on("GET", "/rest/system/script/job", { body: [{ ".id": "*5" }] }),
        fx.on("GET", "/rest/system/resource", { body: { version: "7.16" } }),
        fx.on("DELETE", "/rest/system/script/job/*5", { body: {} })
    );
}

const written = (transport: ReturnType<typeof router>, path: string) =>
    transport.sent
        .filter((one) => one.method === "PUT" && one.url.includes(path))
        .map((one) => JSON.parse(one.body ?? "{}") as Record<string, string>);

/** What was put into the network's own list, not the shared list of local ranges. */
const listed = (transport: ReturnType<typeof router>) =>
    written(transport, "/ip/firewall/address-list")
        .filter((one) => one.list === "polaris-n-guest1")
        .map((one) => one.address)
        .sort();

const stored = async () => store.accessOf(await store.readStore(ROUTER_ID));

beforeEach(() => {
    settings.clear();
    fake.reset();
    clients.forgetClients(ROUTER_ID);
    settings.set(
        service.EQUIPMENT_KEY,
        JSON.stringify([
            {
                id: ROUTER_ID,
                kind: "routeros",
                name: "Core router",
                host: "192.0.2.1",
                port: 443,
                scheme: "https",
                username: "admin",
                sealedPassword: `sealed:${Buffer.from("pw").toString("base64")}`,
                site: "default",
                fingerprint: null,
                unifiOs: false,
                managed: false,
                addedAt: "2026-12-01T00:00:00.000Z"
            }
        ])
    );
    settings.set(
        service.planKey(ROUTER_ID),
        JSON.stringify({
            bridge: "bridge",
            trunkPorts: [],
            networks: [
                {
                    id: "guest1",
                    name: "Class 2B",
                    vlan: 20,
                    cidr: "10.99.20.0/24",
                    gateway: "10.99.20.1",
                    dhcp: true,
                    role: "guest",
                    internet: true,
                    accessPorts: [],
                    wifi: null
                }
            ]
        })
    );
});

const rule = { routerId: ROUTER_ID, networkId: "guest1", kinds: null, strict: true };

describe("only approved devices", () => {
    it("writes the drop and the list on the router, approving who is connected so nobody is cut off", async () => {
        const transport = router();
        expect(await access.saveRule({ ...rule, approveCurrent: true }, transport)).toBe("applied");
        const drop = written(transport, "/ip/firewall/raw").find((one) => one["in-interface"]);
        expect(drop).toMatchObject({
            chain: "prerouting",
            "in-interface": "vlan20-guest1",
            "src-address-list": "!polaris-n-guest1",
            "dst-address-list": "!polaris-private",
            action: "drop",
            comment: "polaris:client:acc:net:guest1"
        });
        expect(listed(transport)).toEqual(["10.99.20.20", "10.99.20.21"]);
        expect(Object.keys((await stored()).networks.guest1!.approved).sort()).toEqual([PC, PHONE]);
    });

    it("leaves a new device waiting, and lists it for the screen with the guess", async () => {
        await access.saveRule({ ...rule, approveCurrent: false }, router());
        const view = await access.readNetworkAccess(ROUTER_ID, "guest1", router());
        expect(view.waiting.map((one) => [one.mac, one.kind]).sort()).toEqual([
            [PC, "computer"],
            [PHONE, "phone"]
        ]);
        expect(view.counts).toMatchObject({ waiting: 2, approved: 0 });
    });

    it("lets a device in once approved, and takes it back out once refused", async () => {
        await access.saveRule({ ...rule, approveCurrent: false }, router());
        const approving = router();
        await access.decide(
            { routerId: ROUTER_ID, networkId: "guest1", macs: [PC], decision: "approve" },
            approving
        );
        expect(listed(approving)).toEqual(["10.99.20.20"]);
        const refusing = router();
        await access.decide(
            { routerId: ROUTER_ID, networkId: "guest1", macs: [PC], decision: "deny" },
            refusing
        );
        expect((await stored()).networks.guest1!.denied).toEqual([PC]);
        expect((await stored()).networks.guest1!.approved).toEqual({});
    });

    it("exports the approved devices as a spreadsheet that cannot run a formula", async () => {
        await access.saveRule({ ...rule, approveCurrent: true }, router());
        const csv = await access.exportApproved(ROUTER_ID, "guest1", router());
        expect(csv.split("\n")[0]).toBe("mac,name,kind,approved");
        expect(csv).toContain(`${PC},DESKTOP-4F2K9QD,computer,`);
    });
});

describe("only some kinds of device", () => {
    it("lets in the computer and keeps the phone out, with the phone shown under its kind", async () => {
        const transport = router();
        await access.saveRule({ ...rule, strict: false, kinds: ["computer"] }, transport);
        expect(listed(transport)).toEqual(["10.99.20.20"]);
        const view = await access.readNetworkAccess(ROUTER_ID, "guest1", router());
        expect(view.refusedKind.map((one) => one.mac)).toEqual([PHONE]);
    });
});

describe("timed access", () => {
    const grant = {
        routerId: ROUTER_ID,
        mac: PHONE,
        label: "Visitor",
        start: "2030-01-12T08:00",
        end: "2030-01-12T18:00"
    };

    it("keeps the device off the internet until the start and has the router open and close it", async () => {
        const transport = router();
        const saved = await access.saveGrant(grant, transport);
        expect(saved.outcome).toBe("applied");
        const gate = written(transport, "/ip/firewall/raw").find((one) =>
            one.comment?.endsWith(":gate")
        );
        expect(gate).toMatchObject({ "src-mac-address": PHONE, action: "drop", disabled: "no" });
        const schedulers = written(transport, "/system/scheduler");
        expect(schedulers.map((one) => [one["start-date"], one["start-time"]])).toEqual([
            ["jan/12/2030", "08:00:00"],
            ["jan/12/2030", "18:00:00"]
        ]);
        const list = await access.listGrants(ROUTER_ID, router());
        expect(list.clock).toBe("2030-01-10T12:00");
        expect(list.grants.map((one) => [one.label, one.state, one.name])).toEqual([
            ["Visitor", "waiting", "iPhone-de-Ana"]
        ]);
    });

    it("is taken away from the stored rules, and refuses an end before the start", async () => {
        const { id } = await access.saveGrant(grant, router());
        const removing = router();
        // The replayed router holds nothing of its own, so there is nothing for it to take back.
        await access.removeGrant({ routerId: ROUTER_ID, id }, removing);
        expect((await stored()).grants).toEqual([]);
        await expect(
            access.saveGrant({ ...grant, end: "2030-01-12T07:00" }, router())
        ).rejects.toThrow();
    });

    it("refuses to cut the operator's own device off without their yes", async () => {
        await expect(
            access.saveGrant({ ...grant, mac: PC }, router(), "10.99.20.20")
        ).rejects.toMatchObject({ code: "clientSelf" });
        const done = await access.saveGrant({ ...grant, mac: PC, confirmSelf: true }, router(), "10.99.20.20");
        expect(done.outcome).toBe("applied");
    });
});
