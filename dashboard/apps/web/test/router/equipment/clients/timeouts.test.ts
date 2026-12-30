/**
 * Kicking a device, sending it away for a while and banning it, against a router that
 * keeps what it is sent and a controller that records what it is asked. Addresses are
 * the documentation ranges and the MACs invented.
 */

import * as fx from "../fixtures/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = new Map<string, string>();
const fake = await vi.hoisted(async () => (await import("./known-db")).knownDb());
vi.mock("@polaris/db", () => ({ prisma: fake.prisma }));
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
const timeouts = await import("@/lib/router/equipment/clients/timeouts");

const ROUTER_ID = "0b6f1c0e-5a3d-4c1e-9d7a-2f4b8c6d1e90";
const PC = "AA:11:22:33:44:01";
const RAW = "/ip/firewall/raw";
const RAW6 = "/ipv6/firewall/raw";
const SCHEDULER = "/system/scheduler";

/** What the controller answers about the device, and every command it was given. */
let station: "wifi" | "cabled" | "unknown" | "down" | "forbidden" | "signedOut" = "unknown";
const commands: string[] = [];
let clock: Record<string, string> | null;

function network() {
    const menus = new Map<string, Record<string, string>[]>();
    let serial = 100;
    const transport = fx.replay((request) => {
        const url = new URL(request.url);
        if (url.hostname === "192.0.2.9") {
            if (station === "down") return { status: 503, body: "" };
            if (station === "signedOut") return { status: 401, body: "" };
            if (station === "forbidden")
                return {
                    status: 403,
                    body: { meta: { rc: "error", msg: "api.err.NoPermission" } }
                };
            if (url.pathname.includes("/stat/sta/"))
                return station === "unknown"
                    ? {
                          status: 400,
                          body: { meta: { rc: "error", msg: "api.err.UnknownStation" } }
                      }
                    : { body: { meta: { rc: "ok" }, data: [{ is_wired: station === "cabled" }] } };
            if (url.pathname.endsWith("/cmd/stamgr")) {
                const sent = JSON.parse(request.body ?? "{}") as { cmd: string; mac: string };
                commands.push(`${sent.cmd} ${sent.mac}`);
            }
            return { body: { meta: { rc: "ok" }, data: [] } };
        }
        const path = url.pathname.replace("/rest", "");
        if (path === "/execute") return { body: { ret: "*5" } };
        if (path === "/system/script/job") return { body: [{ ".id": "*5" }] };
        if (path === "/system/resource") return { body: { version: "7.16" } };
        if (path === "/system/clock")
            return clock ? { body: clock } : { status: 500, body: { error: 500 } };
        if (path === "/ip/dhcp-server/lease")
            return {
                body: [{ ".id": "*1", "mac-address": PC, address: "10.99.20.20", dynamic: "true" }]
            };
        if (path.startsWith("/system/script/job/")) return { body: {} };
        const found = /^(.*)\/(\*[0-9A-F]+)$/.exec(path);
        const menu = found?.[1] ?? path;
        const rows = menus.get(menu) ?? [];
        if (request.method === "PUT") {
            const row = JSON.parse(request.body ?? "{}") as Record<string, string>;
            menus.set(menu, [
                ...rows,
                { ...row, ".id": `*${(serial += 1).toString(16).toUpperCase()}` }
            ]);
            return { body: {} };
        }
        if (request.method === "PATCH") {
            const change = JSON.parse(request.body ?? "{}") as Record<string, string>;
            menus.set(
                menu,
                rows.map((one) => (one[".id"] === found?.[2] ? { ...one, ...change } : one))
            );
            return { body: {} };
        }
        if (request.method === "DELETE") {
            menus.set(
                menu,
                rows.filter((one) => one[".id"] !== found?.[2])
            );
            return { body: {} };
        }
        return { body: rows };
    });
    return Object.assign(transport, { rows: (menu: string) => menus.get(menu) ?? [] });
}

const entry = (id: string, kind: string, host: string, name: string) => ({
    id,
    kind,
    name,
    host,
    port: 443,
    scheme: "https",
    username: "admin",
    sealedPassword: `sealed:${Buffer.from("pw").toString("base64")}`,
    site: "default",
    fingerprint: null,
    unifiOs: false,
    managed: false,
    addedAt: "2026-12-01T00:00:00.000Z"
});

beforeEach(() => {
    settings.clear();
    fake.reset();
    commands.length = 0;
    station = "unknown";
    clock = { date: "2026-12-22", time: "18:00:30" };
    clients.forgetClients(ROUTER_ID);
    settings.set(
        service.EQUIPMENT_KEY,
        JSON.stringify([
            entry(ROUTER_ID, "routeros", "192.0.2.1", "Core router"),
            entry("0b6f1c0e-5a3d-4c1e-9d7a-2f4b8c6d1e91", "unifi", "192.0.2.9", "Controller")
        ])
    );
    settings.set(
        service.planKey(ROUTER_ID),
        JSON.stringify({ bridge: "bridge", trunkPorts: [], networks: [] })
    );
});

const target = { routerId: ROUTER_ID, mac: PC };
const seen = async (transport: ReturnType<typeof network>) =>
    (await clients.readClients(ROUTER_ID, { transport, fresh: true })).clients.find(
        (one) => one.mac === PC
    )!;

describe("sending a device away for a while", () => {
    it("drops all it sends, over IPv4 and IPv6, and has the router end it", async () => {
        const router = network();
        expect(await apply.setTimedOut({ ...target, minutes: 60 }, router)).toBe("applied");
        // The clock is read to the minute, so the end is a minute later: never short.
        const key = `client:timeout:${PC}:2026-12-22T19:01`;
        expect(router.rows(RAW)).toMatchObject([
            {
                chain: "prerouting",
                "src-mac-address": PC,
                action: "drop",
                comment: `polaris:${key}`
            }
        ]);
        expect(router.rows(RAW6)).toMatchObject([{ "src-mac-address": PC, action: "drop" }]);
        const [ending] = router.rows(SCHEDULER);
        expect(ending).toMatchObject({
            "start-date": "dec/22/2026",
            "start-time": "19:01:00",
            // Repeats until it has run, so a router that was off at the end still ends it.
            interval: "1m"
        });
        // The script names the very records that were written.
        for (const record of [...router.rows(RAW), ...router.rows(RAW6)])
            expect(ending!["on-event"]).toContain(`comment="${record.comment}"`);
        expect(ending!["on-event"]).toContain(`name="${ending!.name}"`);
    });

    it("says until when, by how long is left on the router's clock", async () => {
        const router = network();
        await apply.setTimedOut({ ...target, minutes: 60 }, router);
        const left = Date.parse((await seen(router)).timeoutUntil!) - Date.now();
        expect(left).toBeGreaterThan(60 * 60_000);
        expect(left).toBeLessThanOrEqual(60.5 * 60_000);
    });

    it("is replaced by a new length, never doubled", async () => {
        const router = network();
        await apply.setTimedOut({ ...target, minutes: 60 }, router);
        await apply.setTimedOut({ ...target, minutes: 5 }, router);
        expect(router.rows(RAW).map((one) => one.comment)).toEqual([
            `polaris:client:timeout:${PC}:2026-12-22T18:06`
        ]);
        expect(router.rows(SCHEDULER)).toHaveLength(1);
        expect(router.rows(SCHEDULER)[0]!["start-time"]).toBe("18:06:00");
    });

    it("ends early, and leaves nothing behind", async () => {
        const router = network();
        await apply.setTimedOut({ ...target, minutes: 60 }, router);
        await apply.setTimedOut({ ...target, minutes: null }, router);
        for (const menu of [RAW, RAW6, SCHEDULER]) expect(router.rows(menu)).toEqual([]);
        expect((await seen(router)).timeoutUntil).toBeNull();
    });

    it("stays through another change, scheduler and all", async () => {
        const router = network();
        await apply.setTimedOut({ ...target, minutes: 60 }, router);
        await apply.setLimit({ ...target, limit: { up: 5, down: 5 } }, router);
        expect(router.rows(RAW)).toHaveLength(1);
        expect(router.rows(SCHEDULER)).toHaveLength(1);
    });

    it("is refused when the router's clock cannot be read: nothing would end it", async () => {
        const router = network();
        clock = null;
        await expect(apply.setTimedOut({ ...target, minutes: 60 }, router)).rejects.toMatchObject({
            code: "clientNoClock"
        });
        expect(router.rows(RAW)).toEqual([]);
    });

    it("refuses a length out of range, and the operator's own device without their yes", async () => {
        for (const minutes of [0, -5, 1.5, 525_601])
            await expect(apply.setTimedOut({ ...target, minutes }, network())).rejects.toThrow();
        const router = network();
        await expect(
            apply.setTimedOut({ ...target, minutes: 5 }, router, "10.99.20.20")
        ).rejects.toMatchObject({ code: "clientSelf" });
        expect(router.rows(RAW)).toEqual([]);
    });

    it("is cleared by the pass when the router was off at its end, and not before", async () => {
        const router = network();
        await apply.setTimedOut({ ...target, minutes: 60 }, router);
        expect(await policies.syncAllPolicies(router)).toEqual({ synced: 0, skipped: 0 });
        expect(router.rows(RAW)).toHaveLength(1);
        clock = { date: "2026-12-22", time: "19:30:00" };
        expect((await seen(router)).timeoutUntil).toBeNull();
        expect(await policies.syncAllPolicies(router)).toEqual({ synced: 1, skipped: 0 });
        for (const menu of [RAW, RAW6, SCHEDULER]) expect(router.rows(menu)).toEqual([]);
    });

    it("crosses a year's end", () => {
        expect(timeouts.endOf("2026-12-31T23:58", 5)).toBe("2027-01-01T00:04");
    });
});

describe("kicking a device", () => {
    it("drops it from the Wi-Fi and writes nothing on the router", async () => {
        station = "wifi";
        const router = network();
        expect(await apply.kickClient(target, router)).toBe("wifi");
        expect(commands).toEqual([`kick-sta ${PC.toLowerCase()}`]);
        expect(router.rows(RAW)).toEqual([]);
    });

    it("cuts off for a minute what no controller has on the air", async () => {
        for (const where of ["cabled", "unknown", "down"] as const) {
            station = where;
            commands.length = 0;
            clients.forgetClients(ROUTER_ID);
            const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
            const router = network();
            expect(await apply.kickClient(target, router)).toBe("minute");
            errors.mockRestore();
            expect(commands).toEqual([]);
            expect(router.rows(RAW)[0]!.comment).toBe(
                `polaris:client:timeout:${PC}:2026-12-22T18:02`
            );
        }
    });

    it("never shortens a time-out already running", async () => {
        const router = network();
        await apply.setTimedOut({ ...target, minutes: 60 }, router);
        await expect(apply.kickClient(target, router)).rejects.toMatchObject({
            code: "clientAlreadyOut"
        });
        expect(router.rows(RAW)[0]!.comment).toContain("T19:01");
    });
});

describe("banning a device", () => {
    it("also keeps it off the Wi-Fi, replaces a time-out, and undoes both", async () => {
        const router = network();
        await apply.setTimedOut({ ...target, minutes: 60 }, router);
        await apply.setBlocked({ ...target, blocked: true }, router);
        expect(router.rows(RAW).map((one) => one.comment)).toEqual([`polaris:client:block:${PC}`]);
        expect(router.rows(SCHEDULER)).toEqual([]);
        await apply.setBlocked({ ...target, blocked: false }, router);
        expect(router.rows(RAW)).toEqual([]);
        expect(commands).toEqual([
            `block-sta ${PC.toLowerCase()}`,
            `unblock-sta ${PC.toLowerCase()}`
        ]);
    });

    it("holds without the controller, and is not shown as lifted until it answers", async () => {
        const router = network();
        station = "down";
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        expect(await apply.setBlocked({ ...target, blocked: true }, router)).toBe("wifiMissed");
        expect(router.rows(RAW)).toHaveLength(1);
        await expect(apply.setBlocked({ ...target, blocked: false }, router)).rejects.toMatchObject(
            { code: "clientWifiDown" }
        );
        errors.mockRestore();
        expect(router.rows(RAW)).toHaveLength(1);
    });

    it.each([
        ["refuses its part", "forbidden"],
        ["no longer takes Polaris's sign-in", "signedOut"]
    ] as const)("says so when a controller %s, and never traps the device", async (_what, how) => {
        const router = network();
        station = how;
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        expect(await apply.setBlocked({ ...target, blocked: true }, router)).toBe("wifiMissed");
        expect(router.rows(RAW)).toHaveLength(1);
        expect(await apply.setBlocked({ ...target, blocked: false }, router)).toBe("wifiMissed");
        errors.mockRestore();
        expect(router.rows(RAW)).toEqual([]);
    });
});
