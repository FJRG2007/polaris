/**
 * Restricting a device (no internet, no named places, only at certain hours) and
 * giving devices a policy, against recorded replies: the right raw rules are
 * written in the right order, the operator's own device is cut off only when they
 * said so, and a policy follows to every member. Addresses are the documentation
 * ranges and the MACs invented.
 */

import * as fx from "../fixtures/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = new Map<string, string>();
const fake = await vi.hoisted(async () => (await import("./known-db")).knownDb());
vi.mock("@polaris/db", () => ({ prisma: fake.prisma }));
const ROUTER_ID = "0b6f1c0e-5a3d-4c1e-9d7a-2f4b8c6d1e90";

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
const apply = await import("@/lib/router/equipment/clients/apply");
const policies = await import("@/lib/router/equipment/clients/policies");

const PC = "AA:11:22:33:44:01";
const TV = "AA:11:22:33:44:05";

const LEASES = [
    {
        ".id": "*1",
        "mac-address": PC,
        address: "10.99.20.20",
        dynamic: "true",
        "host-name": "DESKTOP-4F2K9QD"
    },
    { ".id": "*2", "mac-address": TV, address: "10.99.20.25", dynamic: "true" }
];
const ARP = LEASES.map((one) => ({
    address: one.address,
    "mac-address": one["mac-address"],
    interface: "vlan20",
    status: "reachable"
}));

function router(
    raw: unknown[] = [],
    queues: unknown[] = [],
    extra: fx.Route[] = [],
    leases: typeof LEASES = LEASES
) {
    return fx.replay(
        ...extra,
        fx.on("GET", "/rest/ip/dhcp-server/lease", { body: leases }),
        fx.on("GET", "/rest/ip/arp", {
            body: leases.map((one) => ({
                ...ARP[0],
                address: one.address,
                "mac-address": one["mac-address"]
            }))
        }),
        fx.on("GET", "/rest/interface/bridge/host", { body: [] }),
        fx.on("GET", "/rest/ip/firewall/raw", { body: raw }),
        fx.on("GET", "/rest/queue/simple", { body: queues }),
        fx.on("GET", "/rest/ip/firewall/address-list", { body: [] }),
        fx.on("GET", "/rest/system/scheduler", { body: [] }),
        fx.on("PUT", "/rest/ip/firewall/address-list", { body: {} }),
        fx.on("POST", "/rest/execute", { body: { ret: "*5" } }),
        fx.on("GET", "/rest/system/script/job", { body: [{ ".id": "*5" }] }),
        fx.on("PUT", "/rest/ip/firewall/raw", { body: {} }),
        fx.on("PUT", "/rest/queue/simple", { body: {} }),
        fx.on("DELETE", "/rest/ip/firewall/raw/*A", { body: {} }),
        fx.on("DELETE", "/rest/ip/firewall/raw/*B", { body: {} }),
        fx.on("GET", "/rest/system/resource", { body: { version: "7.16" } }),
        fx.on("DELETE", "/rest/system/script/job/*5", { body: {} })
    );
}

const rulesWritten = (transport: ReturnType<typeof router>) =>
    transport.sent
        .filter((one) => one.method === "PUT" && one.url.includes("/ip/firewall/raw"))
        .map((one) => JSON.parse(one.body ?? "{}") as Record<string, string>);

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
        JSON.stringify({ bridge: "bridge", trunkPorts: [], networks: [] })
    );
});

const NIGHT = {
    days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
    from: "22:00",
    to: "07:00"
};

describe("restricting a device", () => {
    it("lets the local network through, then drops the internet only in the window", async () => {
        const transport = router();
        const outcome = await apply.setRestriction(
            {
                routerId: ROUTER_ID,
                mac: PC,
                restriction: { scope: "internet", destinations: [], schedule: NIGHT }
            },
            transport
        );
        expect(outcome).toBe("applied");
        const rules = rulesWritten(transport);
        // The local ranges are one list the drop is told to leave alone.
        expect(rules.map((one) => one.action)).toEqual(["drop", "drop"]);
        expect(rules.every((one) => one["dst-address-list"] === "!polaris-private")).toBe(true);
        const ranges = transport.sent
            .filter((one) => one.method === "PUT" && one.url.includes("/ip/firewall/address-list"))
            .map((one) => JSON.parse(one.body ?? "{}") as Record<string, string>);
        expect(ranges.map((one) => one.address)).toEqual([
            "10.0.0.0/8", // enigma:allow-private-value - RFC 1918 range
            "172.16.0.0/12", // enigma:allow-private-value - RFC 1918 range
            "192.168.0.0/16" // enigma:allow-private-value - RFC 1918 range
        ]);
        expect(ranges.every((one) => one.list === "polaris-private")).toBe(true);
        // Past midnight: the evening, and the morning after, each its own rule.
        expect(rules.map((one) => one.time)).toEqual(["22:00:00-23:59:59", "00:00:00-07:00:00"]);
        expect(rules.every((one) => one["src-mac-address"] === PC)).toBe(true);
    });

    it("writes one drop per address for named places, and only those", async () => {
        const transport = router();
        await apply.setRestriction(
            {
                routerId: ROUTER_ID,
                mac: PC,
                restriction: {
                    scope: "destinations",
                    destinations: ["203.0.113.7", "198.51.100.0/24"],
                    schedule: null
                }
            },
            transport
        );
        const rules = rulesWritten(transport);
        expect(rules.map((one) => one["dst-address"])).toEqual(["203.0.113.7", "198.51.100.0/24"]);
        expect(rules.every((one) => one.action === "drop" && one.time === undefined)).toBe(true);
    });

    it("takes the restriction off by removing its rules and leaving a block alone", async () => {
        const block = {
            ".id": "*A",
            chain: "prerouting",
            "src-mac-address": PC,
            action: "drop",
            comment: `polaris:client:block:${PC}`
        };
        const drop = {
            ".id": "*B",
            chain: "prerouting",
            "src-mac-address": PC,
            action: "drop",
            comment: `polaris:client:deny:${PC}:everything:a:0`
        };
        const transport = router([block, drop]);
        await apply.setRestriction({ routerId: ROUTER_ID, mac: PC, restriction: null }, transport);
        expect(rulesWritten(transport)).toEqual([]);
        const removed = transport.sent.filter(
            (one) => one.method === "DELETE" && one.url.includes("/raw/")
        );
        expect(removed.map((one) => one.url.split("/raw/")[1])).toEqual(["*B"]);
    });

    it("refuses a restriction that is not valid", async () => {
        for (const restriction of [
            { scope: "destinations", destinations: [], schedule: null },
            { scope: "destinations", destinations: ["not an address"], schedule: null },
            { scope: "internet", destinations: [], schedule: { ...NIGHT, to: "22:00" } },
            { scope: "internet", destinations: [], schedule: { ...NIGHT, days: [] } },
            { scope: "internet", destinations: ["203.0.113.7"], schedule: null }
        ])
            await expect(
                apply.setRestriction({ routerId: ROUTER_ID, mac: PC, restriction }, router())
            ).rejects.toThrow();
    });

    it("does not cut off the device the operator is using unless they confirmed", async () => {
        const restriction = { scope: "internet", destinations: [], schedule: null };
        const transport = router();
        await expect(
            apply.setRestriction(
                { routerId: ROUTER_ID, mac: PC, restriction },
                transport,
                "10.99.20.20"
            )
        ).rejects.toMatchObject({ code: "clientSelf" });
        expect(rulesWritten(transport)).toEqual([]);
        await expect(
            apply.setRestriction(
                { routerId: ROUTER_ID, mac: PC, restriction, confirmSelf: true },
                router(),
                "10.99.20.20"
            )
        ).resolves.toBe("applied");
        // Another device's address is nobody's warning.
        await expect(
            apply.setRestriction(
                { routerId: ROUTER_ID, mac: PC, restriction },
                router(),
                "10.99.20.99"
            )
        ).resolves.toBe("applied");
    });

    it("blocks the device the operator is using only when they confirmed", async () => {
        await expect(
            apply.setBlocked(
                { routerId: ROUTER_ID, mac: PC, blocked: true },
                router(),
                "10.99.20.20"
            )
        ).rejects.toMatchObject({ code: "clientSelf" });
        await expect(
            apply.setBlocked(
                { routerId: ROUTER_ID, mac: PC, blocked: true, confirmSelf: true },
                router(),
                "10.99.20.20"
            )
        ).resolves.toBe("applied");
    });
});

describe("what the list says about a device", () => {
    it("reads the restriction back from the router's own rules", async () => {
        const rows = [
            {
                ".id": "*1",
                chain: "prerouting",
                "src-mac-address": PC,
                "dst-address": "10.0.0.0/8", // enigma:allow-private-value - RFC 1918 range
                action: "accept",
                comment: `polaris:client:allow:${PC}:0`
            },
            {
                ".id": "*2",
                chain: "prerouting",
                "src-mac-address": PC,
                action: "drop",
                time: "22:00:00-23:59:59",
                comment: `polaris:client:deny:${PC}:internet:a:0`
            },
            {
                ".id": "*3",
                chain: "prerouting",
                "src-mac-address": PC,
                action: "drop",
                time: "00:00:00-07:00:00",
                comment: `polaris:client:deny:${PC}:internet:b:0`
            }
        ];
        const { clients: list } = await clients.readClients(ROUTER_ID, {
            transport: router(rows),
            fresh: true
        });
        const pc = list.find((one) => one.mac === PC)!;
        expect(pc.restriction).toEqual({
            scope: "internet",
            destinations: [],
            schedule: { ...NIGHT }
        });
        expect(pc.device).toMatchObject({ kind: "computer", os: "Windows" });
        expect(list.find((one) => one.mac === TV)!.restriction).toBeNull();
    });

    it("marks the machine the request came from", async () => {
        const page = await clients.listClients(
            ROUTER_ID,
            {},
            { transport: router(), fresh: true, selfIp: "10.99.20.25" }
        );
        expect(page.items.find((one) => one.mac === TV)!.self).toBe(true);
        expect(page.items.find((one) => one.mac === PC)!.self).toBe(false);
    });

    it("answers from the last read while the router is asked again behind it", async () => {
        const first = router();
        const t0 = Date.parse("2026-12-17T10:00:00.000Z");
        await clients.readClients(ROUTER_ID, { transport: first, now: t0 });
        const reads = () => first.sent.filter((one) => one.url.includes("/ip/arp")).length;
        expect(reads()).toBe(1);
        // Well past the few seconds a list is reused: still answered at once.
        const stale = await clients.readClients(ROUTER_ID, { transport: first, now: t0 + 60_000 });
        expect(stale.at).toBe(t0);
        await vi.waitFor(() => expect(reads()).toBe(2));
    });
});

describe("policies", () => {
    const policy = {
        routerId: ROUTER_ID,
        name: "Kids",
        restriction: { scope: "internet", destinations: [], schedule: NIGHT },
        limit: null
    };

    it("is saved by name, listed with its members, and refused a second time under one name", async () => {
        await policies.savePolicy(policy, router());
        expect((await policies.listPolicies(ROUTER_ID)).policies).toMatchObject([
            { name: "Kids", members: 0 }
        ]);
        await expect(
            policies.savePolicy({ ...policy, name: "kids" }, router())
        ).rejects.toMatchObject({
            code: "policyName"
        });
    });

    it("gives a device the policy's rules through one list, and follows when the policy changes", async () => {
        await policies.savePolicy(policy, router());
        const [saved] = (await policies.listPolicies(ROUTER_ID)).policies;
        const give = router();
        await policies.assignPolicy({ routerId: ROUTER_ID, mac: PC, policyId: saved!.id }, give);
        const given = rulesWritten(give);
        expect(given.map((one) => one.action)).toEqual(["drop", "drop"]);
        expect(given.every((one) => one["src-address-list"]?.startsWith("polaris-p-"))).toBe(true);
        const entries = give.sent
            .filter((one) => one.method === "PUT" && one.url.includes("/ip/firewall/address-list"))
            .map((one) => JSON.parse(one.body ?? "{}") as Record<string, string>);
        expect(entries.filter((one) => one.address === "10.99.20.20")).toHaveLength(1);
        const page = await clients.listClients(ROUTER_ID, {}, { transport: router(), fresh: true });
        expect(page.items.find((one) => one.mac === PC)!.policy).toEqual({
            id: saved!.id,
            name: "Kids"
        });

        // The policy now keeps named places off instead: its rules are rewritten, once.
        const change = router();
        await policies.savePolicy(
            {
                ...policy,
                id: saved!.id,
                restriction: {
                    scope: "destinations",
                    destinations: ["203.0.113.7"],
                    schedule: null
                },
                confirmSelf: true
            },
            change
        );
        expect(rulesWritten(change).map((one) => one["dst-address"])).toEqual(["203.0.113.7"]);
    });

    it("does not keep a policy the router would not take", async () => {
        const refusing = fx.replay(
            fx.on("GET", "/rest/ip/dhcp-server/lease", { body: LEASES }),
            fx.on("GET", "/rest/ip/arp", { body: ARP }),
            fx.on("GET", "/rest/interface/bridge/host", { body: [] }),
            fx.on("GET", "/rest/system/resource", { status: 401, body: { error: 401 } })
        );
        await expect(policies.savePolicy(policy, refusing)).rejects.toBeTruthy();
        expect((await policies.listPolicies(ROUTER_ID)).policies).toEqual([]);
    });

    it("takes a device out of its policy and off every member of a deleted one", async () => {
        await policies.savePolicy(policy, router());
        const [saved] = (await policies.listPolicies(ROUTER_ID)).policies;
        await policies.assignPolicy(
            { routerId: ROUTER_ID, mac: PC, policyId: saved!.id },
            router()
        );
        const gone = router();
        await policies.deletePolicy({ routerId: ROUTER_ID, id: saved!.id }, gone);
        expect((await policies.listPolicies(ROUTER_ID)).policies).toEqual([]);
        // The router held none of its rules in this replay: nothing is left to write.
        expect(rulesWritten(gone)).toEqual([]);
        await expect(
            policies.assignPolicy({ routerId: ROUTER_ID, mac: PC, policyId: saved!.id }, router())
        ).rejects.toMatchObject({ code: "policyMissing" });
    });

    it("warns before putting the operator's own device in a policy that cuts it off", async () => {
        await policies.savePolicy(policy, router());
        const [saved] = (await policies.listPolicies(ROUTER_ID)).policies;
        await expect(
            policies.assignPolicy(
                { routerId: ROUTER_ID, mac: PC, policyId: saved!.id },
                router(),
                "10.99.20.20"
            )
        ).rejects.toMatchObject({ code: "clientSelf" });
    });

    it("warns again before a change to the policy reaches the operator's own device", async () => {
        await policies.savePolicy(policy, router());
        const [saved] = (await policies.listPolicies(ROUTER_ID)).policies;
        await policies.assignPolicy(
            { routerId: ROUTER_ID, mac: PC, policyId: saved!.id, confirmSelf: true },
            router(),
            "10.99.20.20"
        );
        await expect(
            policies.savePolicy({ ...policy, id: saved!.id }, router(), "10.99.20.20")
        ).rejects.toMatchObject({ code: "clientSelf" });
    });

    it("leaves a device's own restriction alone when it joins a policy", async () => {
        await policies.savePolicy(policy, router());
        const [saved] = (await policies.listPolicies(ROUTER_ID)).policies;
        const give = router();
        await policies.assignPolicy({ routerId: ROUTER_ID, mac: PC, policyId: saved!.id }, give);
        expect(rulesWritten(give).some((one) => one["src-mac-address"] === PC)).toBe(false);
    });
});

/** A router with the IPv6 package: its raw table, address lists and what it has learned of its neighbors. */
const ipv6 = (neighbors: unknown[]) => [
    fx.on("GET", "/rest/ipv6/firewall/raw", { body: [] }),
    fx.on("PUT", "/rest/ipv6/firewall/raw", { body: {} }),
    fx.on("GET", "/rest/ipv6/firewall/address-list", { body: [] }),
    fx.on("PUT", "/rest/ipv6/firewall/address-list", { body: {} }),
    fx.on("GET", "/rest/ipv6/neighbor", { body: neighbors })
];
const NEIGHBOR = { address: "2001:db8:1::20", "mac-address": PC, status: "reachable" };
const puts = (transport: ReturnType<typeof router>, menu: string) =>
    transport.sent
        .filter((one) => one.method === "PUT" && one.url.endsWith(menu))
        .map((one) => JSON.parse(one.body ?? "{}") as Record<string, string>);

describe("IPv6", () => {
    it("drops a restricted device's IPv6 traffic as well, by its MAC, leaving local ranges open", async () => {
        const transport = router([], [], ipv6([]));
        await apply.setRestriction(
            {
                routerId: ROUTER_ID,
                mac: PC,
                restriction: { scope: "internet", destinations: [], schedule: null }
            },
            transport
        );
        const rules = puts(transport, "/rest/ipv6/firewall/raw");
        expect(rules).toHaveLength(1);
        expect(rules[0]).toMatchObject({
            "src-mac-address": PC,
            "dst-address-list": "!polaris-private6",
            action: "drop"
        });
        expect(
            puts(transport, "/rest/ipv6/firewall/address-list").map((one) => one.address)
        ).toEqual(["fc00::/7", "fe80::/10", "ff00::/8"]);
    });

    it("blocks a device over IPv6 too, and writes nothing for a router with no IPv6", async () => {
        const withV6 = router([], [], ipv6([]));
        await apply.setBlocked({ routerId: ROUTER_ID, mac: PC, blocked: true }, withV6);
        expect(puts(withV6, "/rest/ipv6/firewall/raw")).toMatchObject([
            { chain: "prerouting", "src-mac-address": PC, action: "drop" }
        ]);
        const without = router();
        await apply.setBlocked({ routerId: ROUTER_ID, mac: PC, blocked: true }, without);
        expect(without.sent.some((one) => one.url.includes("/ipv6/") && one.method !== "GET")).toBe(
            false
        );
    });

    it("puts a policy member's IPv6 neighbors in the policy's list, and follows when they change", async () => {
        await policies.savePolicy(
            {
                routerId: ROUTER_ID,
                name: "Kids",
                restriction: { scope: "internet", destinations: [], schedule: null },
                limit: null
            },
            router([], [], ipv6([]))
        );
        const [saved] = (await policies.listPolicies(ROUTER_ID)).policies;
        const give = router([], [], ipv6([NEIGHBOR]));
        await policies.assignPolicy({ routerId: ROUTER_ID, mac: PC, policyId: saved!.id }, give);
        const added = puts(give, "/rest/ipv6/firewall/address-list").filter((one) =>
            one.list.startsWith("polaris-p-")
        );
        expect(added.map((one) => one.address)).toEqual(["2001:db8:1::20"]);
        expect(puts(give, "/rest/ipv6/firewall/raw")[0]!["src-address-list"]).toBe(added[0]!.list);

        // The device starts using a second address: nothing is asked of it, the sync adds it.
        const later = router([], [], ipv6([NEIGHBOR, { ...NEIGHBOR, address: "2001:db8:1::99" }]));
        const seen = await clients.readClients(ROUTER_ID, { transport: later, fresh: true });
        expect(await policies.syncAddresses(ROUTER_ID, seen, later, Date.now(), 0)).toBe(true);
        expect(puts(later, "/rest/ipv6/firewall/address-list").map((one) => one.address)).toContain(
            "2001:db8:1::99"
        );
        // Nothing moved since: nothing is written.
        const same = router([], [], ipv6([NEIGHBOR, { ...NEIGHBOR, address: "2001:db8:1::99" }]));
        expect(await policies.syncAddresses(ROUTER_ID, seen, same, Date.now(), 0)).toBe(false);
    });

    it("keeps no IPv6 address that is link-local or that the router could not reach", async () => {
        const transport = router(
            [],
            [],
            ipv6([
                { address: "fe80::1", "mac-address": PC, status: "reachable" },
                { address: "2001:db8:1::5", "mac-address": PC, status: "failed" },
                NEIGHBOR
            ])
        );
        const read = await clients.readClients(ROUTER_ID, { transport, fresh: true });
        expect(read.clients.find((one) => one.mac === PC)!.ip6).toEqual(["2001:db8:1::20"]);
        // A router with no IPv6 at all gave a whole answer, not a partial one.
        const without = await clients.readClients(ROUTER_ID, { transport: router(), fresh: true });
        expect(without).toMatchObject({ limited: false, addressed: true });
    });
});

describe("the scheduler's pass over policies", () => {
    it("moves a device that took a new address, and skips a router that does not answer", async () => {
        await policies.savePolicy(
            {
                routerId: ROUTER_ID,
                name: "Kids",
                restriction: { scope: "everything", destinations: [], schedule: null },
                limit: null
            },
            router()
        );
        const [saved] = (await policies.listPolicies(ROUTER_ID)).policies;
        await policies.assignPolicy(
            { routerId: ROUTER_ID, mac: PC, policyId: saved!.id },
            router()
        );
        const movedLeases = LEASES.map((one) =>
            one["mac-address"] === PC ? { ...one, address: "10.99.20.77" } : one
        );
        const down = fx.replay();
        // A router that answers nothing is skipped, not a failure of the pass.
        expect(await policies.syncAllPolicies(down)).toEqual({ synced: 0, skipped: 1 });
        const moved = router([], [], [], movedLeases);
        expect(await policies.syncAllPolicies(moved)).toEqual({ synced: 1, skipped: 0 });
        expect(puts(moved, "/rest/ip/firewall/address-list").map((one) => one.address)).toContain(
            "10.99.20.77"
        );
        // Once moved, the next pass finds nothing to do.
        expect(await policies.syncAllPolicies(router([], [], [], movedLeases))).toEqual({
            synced: 0,
            skipped: 0
        });
    });
});

/** A router that keeps what it is sent, so one change is read back by the next. */
function keeping(leases: typeof LEASES = LEASES) {
    const menus = new Map<string, Record<string, string>[]>();
    const down = new Set<string>();
    let serial = 100;
    const transport = fx.replay((request) => {
        const url = new URL(request.url);
        const path = url.pathname.replace("/rest", "");
        if ([...down].some((one) => `${request.method} ${path}`.startsWith(one)))
            return { status: 500, body: { error: 500 } };
        if (path === "/execute") return { body: { ret: "*5" } };
        if (path === "/system/script/job") return { body: [{ ".id": "*5" }] };
        if (path === "/system/resource") return { body: { version: "7.16" } };
        if (path === "/ip/dhcp-server/lease") return { body: leases };
        if (path === "/ip/arp" || path === "/interface/bridge/host") return { body: [] };
        if (path === "/ipv6/neighbor") return { body: [NEIGHBOR] };
        if (path.startsWith("/system/script/job/")) return { body: {} };
        const found = /^(.*)\/(\*[0-9A-F]+)$/.exec(path);
        const menu = found?.[1] ?? path;
        const rows = menus.get(menu) ?? [];
        if (request.method === "GET") {
            const list = url.searchParams.get("list");
            return { body: list ? rows.filter((one) => one.list === list) : rows };
        }
        if (request.method === "DELETE")
            menus.set(
                menu,
                rows.filter((one) => one[".id"] !== found?.[2])
            );
        else {
            const { "place-before": _anchor, ...fields } = JSON.parse(request.body ?? "{}");
            if (
                fields.list &&
                rows.some((one) => one.list === fields.list && one.address === fields.address)
            )
                return { status: 400, body: { error: 400, detail: "already have such entry" } };
            menus.set(menu, [
                ...rows,
                { ...fields, ".id": `*${(serial++).toString(16).toUpperCase()}` }
            ]);
        }
        return { body: {} };
    });
    const listed = (menu = "/ip/firewall/address-list") =>
        (menus.get(menu) ?? [])
            .filter((one) => one.list!.startsWith("polaris-p-"))
            .map((one) => one.address);
    return Object.assign(transport, { menus, down, listed });
}

const OFFLINE = { scope: "internet" as const, destinations: [], schedule: null };

async function policyWith(transport: ReturnType<typeof keeping>, limit: object | null = null) {
    await policies.savePolicy(
        { routerId: ROUTER_ID, name: "Kids", restriction: OFFLINE, limit },
        transport
    );
    const id = (await policies.listPolicies(ROUTER_ID)).policies[0]!.id;
    await policies.assignPolicy({ routerId: ROUTER_ID, mac: PC, policyId: id }, transport);
    return id;
}

describe("the operator's own device, by any address it has", () => {
    it("is known over IPv6, and by a second IPv4 address", async () => {
        const transport = router(
            [],
            [],
            [
                ...ipv6([NEIGHBOR]),
                fx.on("GET", "/rest/ip/arp", {
                    body: [...ARP, { ...ARP[0], address: "10.99.20.60" }]
                })
            ]
        );
        for (const selfIp of ["2001:db8:1::20", "10.99.20.20", "10.99.20.60"]) {
            await expect(
                apply.setBlocked({ routerId: ROUTER_ID, mac: PC, blocked: true }, transport, selfIp)
            ).rejects.toMatchObject({ code: "clientSelf" });
            const page = await clients.listClients(
                ROUTER_ID,
                {},
                { transport, fresh: true, selfIp }
            );
            expect(page.items.filter((one) => one.self).map((one) => one.mac)).toEqual([PC]);
        }
    });
});

describe("a policy that holds", () => {
    it("keeps its members' addresses when the router did not share every source", async () => {
        const transport = keeping();
        const id = await policyWith(transport);
        expect(transport.listed()).toEqual(["10.99.20.20"]);
        transport.down.add("GET /ip/dhcp-server/lease");
        transport.down.add("GET /ipv6/neighbor");
        expect(await policies.syncAllPolicies(transport)).toEqual({ synced: 0, skipped: 0 });
        await policies.savePolicy(
            { routerId: ROUTER_ID, id, name: "Teens", restriction: OFFLINE, limit: null },
            transport
        );
        expect(transport.listed()).toEqual(["10.99.20.20"]);
        expect(transport.listed("/ipv6/firewall/address-list")).toEqual(["2001:db8:1::20"]);
    });

    it("is brought back by the next pass after a change that failed part way", async () => {
        const transport = keeping();
        const id = await policyWith(transport);
        transport.down.add("DELETE /ip/firewall/address-list");
        await expect(
            policies.deletePolicy({ routerId: ROUTER_ID, id }, transport)
        ).rejects.toBeTruthy();
        transport.down.clear();
        transport.menus.set("/ip/firewall/raw", []);
        expect(await policies.syncAllPolicies(transport)).toEqual({ synced: 1, skipped: 0 });
        expect(transport.menus.get("/ip/firewall/raw")).toHaveLength(1);
        expect(await policies.syncAllPolicies(transport)).toEqual({ synced: 0, skipped: 0 });
    });

    it("is not undone by a block asked for while it is being given", async () => {
        const transport = keeping();
        await policies.savePolicy(
            { routerId: ROUTER_ID, name: "Kids", restriction: OFFLINE, limit: null },
            transport
        );
        const id = (await policies.listPolicies(ROUTER_ID)).policies[0]!.id;
        await Promise.all([
            policies.assignPolicy({ routerId: ROUTER_ID, mac: PC, policyId: id }, transport),
            apply.setBlocked({ routerId: ROUTER_ID, mac: TV, blocked: true }, transport)
        ]);
        expect(transport.listed()).toEqual(["10.99.20.20"]);
        expect(
            transport.menus
                .get("/ip/firewall/raw")!
                .map((one) => one.comment!.split(":")[2])
                .sort()
        ).toEqual(["block", "policy"]);
    });

    it("reads only its own address lists, never the operator's", async () => {
        const transport = keeping();
        await policyWith(transport);
        const reads = transport.sent.filter(
            (one) => one.method === "GET" && one.url.includes("/address-list")
        );
        expect(reads.length).toBeGreaterThan(0);
        expect(reads.every((one) => one.url.includes("list=polaris-p"))).toBe(true);
    });

    it("does not read the router again to find that nothing moved", async () => {
        const transport = keeping();
        await policyWith(transport);
        const read = await clients.readClients(ROUTER_ID, { transport, fresh: true });
        const before = transport.sent.length;
        for (let turn = 0; turn < 5; turn += 1)
            expect(await policies.syncAddresses(ROUTER_ID, read, transport)).toBe(false);
        expect(transport.sent).toHaveLength(before);
    });

    it("never puts addresses back from an old read", async () => {
        const transport = keeping();
        await policyWith(transport);
        const read = { at: Date.now() - 5 * 60_000, clients: [], addressed: true };
        expect(await policies.syncAddresses(ROUTER_ID, read, transport, Date.now(), 0)).toBe(false);
        expect(transport.listed()).toEqual(["10.99.20.20"]);
    });

    it("counts a capped device that is away, and follows addresses past the ceiling", async () => {
        const transport = keeping();
        const id = await policyWith(transport, { down: 5, up: 2 });
        const key = service.policiesKey(ROUTER_ID);
        const stored = JSON.parse(settings.get(key)!);
        const ceiling = (await import("@/lib/router/equipment/clients/policy-store")).MAX_POLICY_LIMITED;
        for (let index = 0; index < ceiling; index += 1)
            stored.members[`AA:22:${index.toString(16).padStart(8, "0").toUpperCase().replace(/(..)(?=.)/g, "$1:")}`] =
                {
                    policy: id,
                    ips: [],
                    ip6: []
                };
        settings.set(key, JSON.stringify(stored));
        expect((await policies.listPolicies(ROUTER_ID)).capped).toBe(ceiling + 1);
        await expect(
            policies.assignPolicy({ routerId: ROUTER_ID, mac: TV, policyId: id }, transport)
        ).rejects.toMatchObject({ code: "clientTooMany" });
        const moved = LEASES.map((one) =>
            one["mac-address"] === PC ? { ...one, address: "10.99.20.77" } : one
        );
        const later = keeping(moved);
        for (const [menu, rows] of transport.menus) later.menus.set(menu, rows);
        expect(await policies.syncAllPolicies(later)).toEqual({ synced: 1, skipped: 0 });
        expect(later.listed()).toEqual(["10.99.20.77"]);
    });
});
