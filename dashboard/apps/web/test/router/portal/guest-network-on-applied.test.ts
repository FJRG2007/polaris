/**
 * A second network (guests, captive portal, Wi-Fi) added to a router that already
 * holds an applied one. A router answers 400 to a file written into a directory that
 * does not exist, so the directory is made first; and a refused write is logged with
 * the router's own reason, without any secret.
 */

import * as fx from "../equipment/fixtures/replay";
import { EMPTY_WAN_PLAN } from "@/lib/router/equipment/wan";
import { afterEach, describe, expect, it, vi } from "vitest";
import { networkPlanSchema } from "@/lib/router/equipment/networks";
import { RouterOs, loggable } from "@/lib/router/equipment/routeros";
import { applyToRouter } from "@/lib/router/equipment/network-service";

const ROUTER_ID = "0b8f2b1e-6a31-4d1f-a0a4-5d6f9d3b7c11";

const main = {
    id: "main1",
    name: "Home LAN",
    vlan: 30,
    cidr: "10.20.30.0/24",
    gateway: "10.20.30.1",
    dhcp: true,
    role: "trusted",
    internet: true,
    accessPorts: [],
    wifi: { ssid: "Home", security: "wpa2wpa3" },
    homeAutomation: true,
    polarisReach: true
};
const iot = {
    id: "iot1",
    name: "Smart Home",
    vlan: 10,
    cidr: "10.40.0.0/24",
    gateway: "10.40.0.1",
    dhcp: true,
    role: "iot",
    internet: true,
    accessPorts: [],
    wifi: { ssid: "Things", security: "wpa2" },
    polarisReach: true
};
const guest = {
    id: "guest1",
    name: "Guests",
    vlan: 20,
    cidr: "10.88.0.0/24",
    gateway: "10.88.0.1",
    dhcp: true,
    role: "guest",
    internet: true,
    accessPorts: [],
    wifi: { ssid: "Guests", security: "wpa2" },
    polarisReach: true,
    portal: { mode: "both" }
};
const base = { bridge: "bridge-lan", trunkPorts: ["ether9"], serverPort: "ether9" };
const previous = networkPlanSchema.parse({ ...base, networks: [main, iot] });
const next = networkPlanSchema.parse({ ...base, networks: [main, iot, guest] });

type Stored = Record<string, string>;

/** Every menu's records, kept the way the router would: added, set and removed by id. */
function recordStore() {
    const menus = new Map<string, Stored[]>();
    let next = 0x100;
    const route: fx.Route = (request) => {
        const url = new URL(request.url);
        const path = url.pathname.replace(/^\/rest/, "");
        const id = /\/(\*[0-9A-F]+)$/.exec(path)?.[1];
        const menu = id ? path.slice(0, -id.length - 1) : path;
        const records = menus.get(menu) ?? [];
        menus.set(menu, records);
        if (request.method === "GET") {
            const where = [...url.searchParams].filter(([field]) => field !== ".proplist");
            return {
                body: records.filter((one) => where.every(([field, value]) => one[field] === value))
            };
        }
        if (request.method === "PUT") {
            const record = {
                ...(JSON.parse(request.body!) as Stored),
                ".id": `*${(next++).toString(16).toUpperCase()}`
            };
            records.push(record);
            return { status: 201, body: record };
        }
        const at = records.findIndex((one) => one[".id"] === id);
        if (at < 0) return undefined;
        if (request.method === "PATCH") {
            Object.assign(records[at]!, JSON.parse(request.body!) as Stored);
            return { body: records[at] };
        }
        if (request.method === "DELETE") {
            records.splice(at, 1);
            return { status: 204 };
        }
        return undefined;
    };
    return { menus, route };
}

/** A router that, like RouterOS 7, refuses a file whose directory is missing. */
function strictRouter(store = recordStore()) {
    const files: Record<string, string>[] = [];
    const transport = fx.replay(
        fx.on("POST", "/rest/execute", { body: { ret: "*2F" } }),
        fx.on("GET", "/rest/system/script/job", { body: [{ ".id": "*2F" }] }),
        fx.on("DELETE", "/rest/system/script/job/*2F", { status: 204 }),
        fx.on("GET", "/rest/system/resource", { body: fx.ROS_RESOURCE }),
        (request) => {
            if (!request.url.endsWith("/rest/file")) return undefined;
            if (request.method === "GET") return { body: files };
            if (request.method !== "PUT") return undefined;
            const body = JSON.parse(request.body!) as { name: string; type?: string };
            const folder = body.name.split("/").slice(0, -1).join("/");
            if (body.type !== "directory" && folder && !files.some((one) => one.name === folder))
                return {
                    status: 400,
                    body: { error: 400, message: "Bad Request", detail: "no such directory" }
                };
            files.push({
                ".id": `*${files.length + 1}`,
                name: body.name,
                type: body.type ?? "file"
            });
            return { status: 201, body: { ".id": "*9" } };
        },
        fx.on("GET", "/rest/interface/list", { body: [{ ".id": "*2000010", name: "LAN" }] }),
        fx.on("GET", "/rest/interface/bridge", {
            body: [{ ".id": "*20", name: "bridge-lan", "vlan-filtering": "true" }]
        }),
        fx.on("GET", "/rest/ip/dns", { body: { "allow-remote-requests": "true" } }),
        store.route
    );
    const router = new RouterOs(
        { base: "https://192.0.2.1:443", username: "admin", password: "x" },
        transport
    );
    return { router, transport, store };
}

/** Rules the router keeps in order: any change places all of Polaris's again, unchanged. */
const RULES = "/ip/firewall/filter";

/** Each stored record of one network, by menu and id, as it stands now. */
function recordsOf(menus: Map<string, Stored[]>, network: string) {
    return [...menus].flatMap(([menu, records]) =>
        records
            .filter((one) => (one.comment ?? "").includes(`:${network}`))
            .map((one) => ({ menu, record: { ...one } }))
    );
}

afterEach(() => vi.restoreAllMocks());

// The domain the dashboard answers on is read from settings; not what is under test.
vi.mock("@/lib/router/portal/sign-in-host", () => ({ signInHost: async () => null }));

describe("adding Guests (portal) on top of an applied home and smart-home network", () => {
    it("makes the portal directory before writing a page into it", async () => {
        const store = recordStore();
        const first = strictRouter(store);
        expect(
            await applyToRouter(
                first.router,
                previous,
                "192.0.2.10",
                () => first.router,
                undefined,
                undefined,
                null,
                ROUTER_ID
            )
        ).toBe("applied");
        const applied = [...recordsOf(store.menus, "main1"), ...recordsOf(store.menus, "iot1")];
        expect(applied.length).toBeGreaterThan(0);
        const { router, transport } = strictRouter(store);
        const outcome = await applyToRouter(
            router,
            next,
            "192.0.2.10",
            () => router,
            undefined,
            { plan: previous, wan: EMPTY_WAN_PLAN },
            null,
            ROUTER_ID
        );
        expect(outcome).toBe("applied");
        const writes = transport.sent
            .filter((one) => one.method === "PUT" && one.url.endsWith("/rest/file"))
            .map((one) => JSON.parse(one.body!) as { name: string; type?: string });
        expect(writes[0]).toEqual({ name: "polaris-portal-guest1", type: "directory" });
        expect(writes.length).toBeGreaterThan(1);
        const ids = new Set(
            applied.filter((one) => one.menu !== RULES).map((one) => one.record[".id"])
        );
        const touched = transport.sent.filter(
            (one) =>
                (one.method === "PATCH" || one.method === "DELETE") &&
                ids.has(one.url.split("/").pop())
        );
        expect(touched).toEqual([]);
        const contents = (list: typeof applied) =>
            list.map(({ menu, record: { ".id": _id, ...fields } }) => ({ menu, fields }));
        expect(
            contents([...recordsOf(store.menus, "main1"), ...recordsOf(store.menus, "iot1")])
        ).toEqual(contents(applied));
    });
});

describe("a refused write", () => {
    it("is logged with the router's reason and none of its secrets", async () => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const transport = fx.replay(() => ({
            status: 400,
            body: { error: 400, detail: "failure: already have such entry" }
        }));
        const router = new RouterOs(
            { base: "https://192.0.2.1:443", username: "admin", password: "x" },
            transport
        );
        await expect(
            router.add("/ip/hotspot/user", { name: "K7QX-29MD", password: "hunter2" })
        ).rejects.toMatchObject({ code: "rejected" });
        await expect(
            router.set("/ip/hotspot/user", "*1A", { name: "K7QX-29MD" })
        ).rejects.toMatchObject({ code: "rejected" });
        const line = logged.mock.calls.flat().join(" ");
        expect(line).toContain("PUT /ip/hotspot/user");
        expect(line).toContain("PATCH /ip/hotspot/user/*1A");
        expect(line).toContain("already have such entry");
        expect(line).not.toContain("hunter2");
        expect(line).not.toContain("K7QX-29MD");
    });

    it("hides secrets in a body", () => {
        expect(loggable({ name: "x", x_passphrase: "p", script: "s" })).toBe(
            '{"name":"x","x_passphrase":"[hidden]","script":"[hidden]"}'
        );
        expect(loggable({ name: "x", server: "polaris-guest1" }, "/ip/hotspot/user")).toBe(
            '{"name":"[hidden]","server":"polaris-guest1"}'
        );
    });
});
