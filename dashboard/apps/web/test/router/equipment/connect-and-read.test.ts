/**
 * Network equipment, phase 1: adding a router or a controller only once it has
 * answered, the password never kept in the clear, and the status read back from
 * replies shaped as the vendors document them. No hardware is involved.
 */

import * as fx from "./fixtures/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
const schema = await import("@/lib/router/equipment/schema");
const { RouterOs, cageOf, readStatus } = await import("@/lib/router/equipment/routeros");

const PIN = Array.from({ length: 32 }, () => "AB").join(":");

function routerReplies() {
    return fx.replay(
        fx.on("GET", "/rest/system/resource", { body: fx.ROS_RESOURCE }),
        fx.on("GET", "/rest/interface", { body: fx.ROS_INTERFACES }),
        fx.on("GET", "/rest/ip/address", { body: fx.ROS_ADDRESSES }),
        fx.on("GET", "/rest/ip/route", { body: fx.ROS_ROUTES }),
        fx.on("GET", "/rest/ip/dhcp-client", { body: fx.ROS_DHCP_CLIENTS })
    );
}

const routerInput = {
    kind: "routeros",
    name: " Core router ",
    host: " HTTPS://192.168.88.1/ ",
    port: null,
    scheme: "https",
    username: " admin ",
    password: "s3cret pass",
    site: "",
    fingerprint: PIN.toLowerCase()
};

beforeEach(() => settings.clear());

describe("the equipment form's schema", () => {
    it("normalizes before it checks", () => {
        const parsed = schema.equipmentInputSchema.parse(routerInput);
        expect(parsed.host).toBe("192.168.88.1");
        expect(parsed.name).toBe("Core router");
        expect(parsed.username).toBe("admin");
        expect(parsed.site).toBe("default");
        expect(parsed.fingerprint).toBe(PIN);
        // A password is kept exactly as typed.
        expect(parsed.password).toBe("s3cret pass");
    });

    it("refuses plain HTTP to anything but a private address", () => {
        const plain = { ...routerInput, scheme: "http", fingerprint: null };
        expect(schema.equipmentInputSchema.safeParse(plain).success).toBe(true);
        const issue = schema.equipmentInputSchema.safeParse({ ...plain, host: "1.1.1.1" });
        expect(issue.success).toBe(false);
        expect(issue.error?.issues[0]?.message).toBe("plainPublic");
        expect(
            schema.equipmentInputSchema.safeParse({ ...plain, host: "router.lan" }).success
        ).toBe(false);
    });

    it("refuses a host that carries anything but a name", () => {
        for (const host of ["", "a b", "router.lan:8443", "x".repeat(300)])
            expect(schema.equipmentInputSchema.safeParse({ ...routerInput, host }).success).toBe(
                false
            );
    });

    it("takes a RouterOS router with no password, never a controller", () => {
        expect(
            schema.equipmentInputSchema.safeParse({ ...routerInput, password: "" }).success
        ).toBe(true);
        const controller = { ...routerInput, kind: "unifi", password: "" };
        const issue = schema.equipmentInputSchema.safeParse(controller);
        expect(issue.success).toBe(false);
        expect(issue.error?.issues[0]?.path).toEqual(["password"]);
    });

    it("brackets an IPv6 router in its address", () => {
        expect(schema.baseUrl({ scheme: "https", host: "fd00::1", port: 443 })).toBe(
            "https://[fd00::1]:443"
        );
    });
});

describe("adding a router", () => {
    it("signs in to a router with no password as the user alone", async () => {
        const transport = routerReplies();
        await service.addEquipment({ ...routerInput, password: "" }, transport);
        expect(transport.sent[0]?.headers.authorization).toBe(
            `Basic ${Buffer.from("admin:").toString("base64")}`
        );
    });

    it("keeps it only after it answered, with the password sealed", async () => {
        const transport = routerReplies();
        const added = await service.addEquipment(routerInput, transport);
        expect(added.port).toBe(443);
        expect(added).not.toHaveProperty("sealedPassword");
        const kept = settings.get(service.EQUIPMENT_KEY) ?? "";
        expect(kept).not.toContain("s3cret pass");
        expect(transport.sent[0]?.headers.authorization).toBe(
            `Basic ${Buffer.from("admin:s3cret pass").toString("base64")}`
        );
        expect(
            transport.sent.every((one) => one.url.startsWith("https://192.168.88.1:443/rest/"))
        ).toBe(true);
    });

    it("keeps nothing when the router refuses the password", async () => {
        const transport = fx.replay(() => ({
            status: 401,
            body: { error: 401, message: "Unauthorized" }
        }));
        await expect(service.addEquipment(routerInput, transport)).rejects.toMatchObject({
            code: "auth"
        });
        expect(settings.has(service.EQUIPMENT_KEY)).toBe(false);
    });

    it("will not send credentials over HTTPS before a certificate is trusted", async () => {
        await expect(
            service.addEquipment({ ...routerInput, fingerprint: null }, routerReplies())
        ).rejects.toMatchObject({ code: "needsFingerprint" });
    });

    it("refuses the same router twice", async () => {
        await service.addEquipment(routerInput, routerReplies());
        await expect(service.addEquipment(routerInput, routerReplies())).rejects.toMatchObject({
            code: "duplicate"
        });
    });

    it("keeps an entry it cannot read through an add and a remove", async () => {
        const unreadable = { id: "not-a-uuid", kind: "switch", sealedPassword: "sealed:x" };
        settings.set(service.EQUIPMENT_KEY, JSON.stringify([unreadable]));
        const added = await service.addEquipment(routerInput, routerReplies());
        expect(JSON.parse(settings.get(service.EQUIPMENT_KEY) ?? "[]")).toEqual([
            unreadable,
            expect.objectContaining({ id: added.id })
        ]);
        await service.removeEquipment(added.id);
        expect(JSON.parse(settings.get(service.EQUIPMENT_KEY) ?? "[]")).toEqual([unreadable]);
    });

    it("keeps one of two adds of the same router made at once", async () => {
        const results = await Promise.allSettled([
            service.addEquipment(routerInput, routerReplies()),
            service.addEquipment(routerInput, routerReplies())
        ]);
        expect(results.map((one) => one.status).sort()).toEqual(["fulfilled", "rejected"]);
        expect(await service.listEquipment()).toHaveLength(1);
    });

    it("says a missing policy is a permission, not a wrong password", async () => {
        const transport = fx.replay(() => ({
            status: 403,
            body: { error: 403, message: "Forbidden" }
        }));
        const added = await service.addEquipment(
            { ...routerInput, host: "192.168.88.2" },
            routerReplies()
        );
        const reading = await service.readEquipment(added.id, transport);
        expect(reading).toMatchObject({ ok: false, code: "forbidden" });
    });
});

describe("a router's status", () => {
    it("reads model, load, ports with the SFP+ cages, and which line is in use", () => {
        const status = readStatus({
            resource: fx.ROS_RESOURCE,
            interfaces: fx.ROS_INTERFACES,
            addresses: fx.ROS_ADDRESSES,
            routes: fx.ROS_ROUTES,
            dhcpClients: fx.ROS_DHCP_CLIENTS,
            listMembers: []
        });
        expect(status.board).toBe("CCR2004-16G-2S+");
        expect(status.cpuLoad).toBe(7);
        expect(status.memoryUsed).toBe(1073741824);
        expect(status.ports.map((one) => one.name)).toEqual([
            "ether1",
            "ether2",
            "ether3",
            "sfp-sfpplus1",
            "sfp-sfpplus2"
        ]);
        expect(status.ports.filter((one) => one.sfp).map((one) => one.name)).toEqual([
            "sfp-sfpplus1",
            "sfp-sfpplus2"
        ]);
        expect(status.ports.find((one) => one.name === "sfp-sfpplus2")?.disabled).toBe(true);
        expect(status.wans).toEqual([
            expect.objectContaining({ interface: "ether1", gateway: "203.0.113.1", active: true }),
            expect.objectContaining({ interface: "ether2", gateway: "100.64.0.1", active: false })
        ]);
    });

    it("takes the provider ports from the router's WAN list, with or without a line", () => {
        const { wanPorts, wans } = readStatus({
            resource: {},
            interfaces: [],
            addresses: [],
            routes: [],
            dhcpClients: [{ interface: "ether1", status: "bound" }],
            listMembers: [
                ...[1, 2, 3, 8].map((at) => ({ list: "WAN", interface: `ether${at}` })),
                { list: "WAN", interface: "ether7", disabled: "true" },
                { list: "LAN", interface: "bridge" }
            ]
        });
        expect(wanPorts).toEqual(["ether1", "ether2", "ether3", "ether8"]);
        expect(wans.map((one) => one.interface)).toEqual(["ether1"]);
    });

    it("tells a static line the router cannot reach from one standing by", () => {
        const route = (gateway: string, extra: Record<string, string>) => ({
            "dst-address": "0.0.0.0/0",
            gateway,
            ...extra
        });
        const { wans } = readStatus({
            resource: {},
            interfaces: [],
            addresses: [],
            routes: [
                route("203.0.113.1", { active: "true" }),
                route("198.51.100.1", { active: "false" }),
                route("192.0.2.1", { active: "false", inactive: "true" }),
                route("192.0.2.9", { "gateway-status": "192.0.2.9 unreachable" }),
                route("192.0.2.17", { disabled: "true", inactive: "true" })
            ],
            dhcpClients: [],
            listMembers: []
        });
        expect(wans.map((one) => [one.gateway, one.unreachable])).toEqual([
            ["203.0.113.1", false],
            ["198.51.100.1", false],
            ["192.0.2.1", true],
            ["192.0.2.9", true],
            ["192.0.2.17", false]
        ]);
    });

    it("tells which of two lines on one gateway address is in use", () => {
        const route = (gateway: string, extra: Record<string, string>) => ({
            "dst-address": "0.0.0.0/0",
            gateway,
            ...extra
        });
        const clients = [
            { interface: "ether1", status: "bound", gateway: "192.168.1.1" },
            { interface: "ether2", status: "bound", gateway: "192.168.1.1" }
        ];
        const read = (routes: Record<string, string>[]) =>
            readStatus({
                resource: {},
                interfaces: [],
                addresses: [],
                routes,
                dhcpClients: clients,
                listMembers: []
            }).wans.map((one) => [one.interface, one.active]);
        expect(
            read([
                route("192.168.1.1%ether1", { active: "true", distance: "1" }),
                route("192.168.1.1%ether2", { distance: "2" })
            ])
        ).toEqual([
            ["ether1", true],
            ["ether2", false]
        ]);
        // The first line fails over: the second carries the traffic.
        expect(
            read([
                route("192.168.1.1%ether1", { inactive: "true", distance: "1" }),
                route("192.168.1.1%ether2", { active: "true", distance: "2" })
            ])
        ).toEqual([
            ["ether1", false],
            ["ether2", true]
        ]);
        // A gateway written bare, its port only in `immediate-gw`.
        expect(
            read([route("192.168.1.1", { active: "true", "immediate-gw": "192.168.1.1%ether2" })])
        ).toEqual([
            ["ether1", false],
            ["ether2", true]
        ]);
    });

    it("names each cage by its RouterOS port name", () => {
        expect(
            ["ether1", "sfp1", "sfp-sfpplus1", "sfp28-1", "qsfpplus1-1", "qsfp28-1-1"].map(cageOf)
        ).toEqual([null, "SFP", "SFP+", "SFP28", "QSFP+", "QSFP28"]);
    });

    it("passes the router's own reason through", async () => {
        const router = new RouterOs(
            { base: "https://192.168.88.1:443", username: "admin", password: "x" },
            fx.replay(() => ({
                status: 400,
                body: {
                    detail: "no such command or directory (remove)",
                    error: 400,
                    message: "Bad Request"
                }
            }))
        );
        await expect(router.list("/ip/address")).rejects.toMatchObject({
            code: "rejected",
            detail: "no such command or directory (remove)"
        });
    });

    it("never builds a path out of anything but a menu and a record id", async () => {
        const router = new RouterOs(
            { base: "https://r:443", username: "a", password: "b" },
            routerReplies()
        );
        await expect(router.list("/ip/../system")).rejects.toThrow();
        await expect(router.set("/ip/address", "*1/../../x", {})).rejects.toThrow();
    });
});

describe("adding a UniFi controller", () => {
    const unifiInput = {
        ...routerInput,
        kind: "unifi",
        name: "Controller",
        host: "192.168.10.5",
        site: "default"
    };

    it("signs in to the bare application when there is no console, and reads its access points", async () => {
        const transport = fx.replay(
            fx.on("POST", "/api/auth/login", { status: 404, body: "" }),
            fx.on("POST", "/api/login", {
                body: fx.enveloped([]),
                cookies: ["unifises=abc; Path=/; HttpOnly", "csrf_token=tok; Path=/"]
            }),
            fx.on("GET", "/api/s/default/stat/device", { body: fx.enveloped(fx.UNIFI_DEVICES) }),
            fx.on("GET", "/api/s/default/rest/wlanconf", { body: fx.enveloped(fx.UNIFI_WLANS) }),
            fx.on("GET", "/api/s/default/rest/networkconf", {
                body: fx.enveloped(fx.UNIFI_NETWORKS)
            })
        );
        const added = await service.addEquipment(unifiInput, transport);
        expect(added.port).toBe(8443);
        expect(added.unifiOs).toBe(false);
        const read = transport.sent.find((one) => one.url.endsWith("/stat/device"));
        expect(read?.headers.cookie).toBe("unifises=abc; csrf_token=tok");
        expect(read?.headers["x-csrf-token"]).toBe("tok");

        const reading = await service.readEquipment(added.id, transport);
        if (!reading.ok || reading.reading.kind !== "unifi") throw new Error("no reading");
        const { devices, wlans } = reading.reading.status;
        expect(devices.map((one) => [one.mac, one.state])).toEqual([
            ["ac:8b:a9:00:00:01", "connected"],
            ["ac:8b:a9:00:00:02", "pending"]
        ]);
        expect(devices[0]?.clients).toBe(12);
        expect(wlans[0]).toMatchObject({ name: "Home", wpa3: true, wpa3Transition: true });
        // Known as a bare application now: the console sign-in is not tried again.
        const logins = transport.sent.filter((one) => one.url.endsWith("/api/auth/login"));
        expect(logins).toHaveLength(1);
    });

    it("reuses a sign-in between reads, and signs in again once it is dropped", async () => {
        let dropped = false;
        const transport = fx.replay(
            fx.on("POST", "/api/auth/login", { status: 404, body: "" }),
            fx.on("POST", "/api/login", {
                body: fx.enveloped([]),
                cookies: ["unifises=abc; Path=/; HttpOnly", "csrf_token=tok; Path=/"]
            }),
            (request) => {
                if (!dropped || !request.url.endsWith("/stat/device")) return undefined;
                dropped = false;
                return {
                    status: 401,
                    body: { meta: { rc: "error", msg: "api.err.LoginRequired" }, data: [] }
                };
            },
            fx.on("GET", "/api/s/default/stat/device", { body: fx.enveloped(fx.UNIFI_DEVICES) }),
            fx.on("GET", "/api/s/default/rest/wlanconf", { body: fx.enveloped(fx.UNIFI_WLANS) }),
            fx.on("GET", "/api/s/default/rest/networkconf", {
                body: fx.enveloped(fx.UNIFI_NETWORKS)
            })
        );
        const added = await service.addEquipment(
            { ...unifiInput, host: "192.168.10.6" },
            transport
        );
        const logins = () => transport.sent.filter((one) => one.url.endsWith("/api/login")).length;
        expect(logins()).toBe(1);
        for (let read = 0; read < 3; read++)
            expect(await service.readEquipment(added.id, transport)).toMatchObject({ ok: true });
        expect(logins()).toBe(2);

        dropped = true;
        expect(await service.readEquipment(added.id, transport)).toMatchObject({ ok: true });
        expect(logins()).toBe(3);
        expect(await service.readEquipment(added.id, transport)).toMatchObject({ ok: true });
        expect(logins()).toBe(3);
    });

    it("uses the console's prefix and CSRF token on a UniFi OS console", async () => {
        const transport = fx.replay(
            fx.on("POST", "/api/auth/login", {
                cookies: ["TOKEN=jwt; Path=/; HttpOnly"],
                headers: { "x-csrf-token": "csrf-1" },
                body: {}
            }),
            fx.on("GET", "/proxy/network/api/s/default/stat/device", { body: fx.enveloped([]) }),
            fx.on("GET", "/proxy/network/api/s/default/rest/wlanconf", { body: fx.enveloped([]) }),
            fx.on("GET", "/proxy/network/api/s/default/rest/networkconf", {
                body: fx.enveloped([])
            })
        );
        const added = await service.addEquipment({ ...unifiInput, port: 443 }, transport);
        expect(added.unifiOs).toBe(true);
        const read = transport.sent.find((one) => one.url.endsWith("/stat/device"));
        expect(read?.headers).toMatchObject({ cookie: "TOKEN=jwt", "x-csrf-token": "csrf-1" });
    });

    it("reads a refusal out of the envelope, not the status code", async () => {
        const transport = fx.replay(
            fx.on("POST", "/api/auth/login", { status: 404, body: "" }),
            fx.on("POST", "/api/login", {
                status: 400,
                body: { meta: { rc: "error", msg: "api.err.Invalid" }, data: [] }
            })
        );
        await expect(service.addEquipment(unifiInput, transport)).rejects.toMatchObject({
            code: "rejected"
        });
    });
});
