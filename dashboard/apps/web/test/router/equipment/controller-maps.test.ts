/**
 * A controller serves every router: what Polaris made on it for one router is
 * kept under that router, so applying another router's plan never removes it,
 * and removing a device forgets everything kept for it. Recorded replies only;
 * no hardware.
 */

import * as fx from "./fixtures/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TransportRequest } from "@/lib/router/equipment/transport";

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
vi.mock("@/lib/deploy/dial", () => ({ localDialHost: async () => "host.docker.internal" }));
vi.mock("@/lib/host-address", () => ({ getHostLanIp: async () => "192.168.88.10" }));

const service = await import("@/lib/router/equipment/service");
const { applyNetworkPlan, applyWanPlan, guessTrunkPorts } =
    await import("@/lib/router/equipment/network-service");
const { reconcileSavedWifi } = await import("@/lib/router/equipment/wifi-reconcile");
const drift = await import("@/lib/router/equipment/wifi-drift-state");

const PIN = Array.from({ length: 32 }, () => "AB")
    .join(":")
    .toLowerCase();
const CONTROLLER_HOST = "192.168.10.5";

const deviceInput = (kind: "routeros" | "unifi", host: string) => ({
    kind,
    name: `Device ${host}`,
    host,
    port: null,
    scheme: "https",
    username: "admin",
    password: "s3cret pass",
    site: kind === "unifi" ? "default" : "",
    fingerprint: PIN
});

const planWith = (id: string, vlan: number) => ({
    bridge: "bridge",
    trunkPorts: ["ether5"],
    networks: [
        {
            id,
            name: `Network ${vlan}`,
            vlan,
            cidr: `10.${vlan}.0.0/24`,
            gateway: `10.${vlan}.0.1`,
            dhcp: true,
            role: "iot",
            internet: false,
            accessPorts: [],
            wifi: { ssid: `SSID ${vlan}`, security: "wpa2" },
            homeAutomation: false
        }
    ]
});

const onController = (request: TransportRequest) => request.url.includes(CONTROLLER_HOST);

/** A router that takes any change and answers again, and a controller that makes and deletes records. */
function lan(...first: fx.Route[]) {
    let made = 0;
    return fx.replay(
        ...first,
        (request) =>
            onController(request) && request.url.endsWith("/api/auth/login")
                ? { status: 404, body: "" }
                : undefined,
        (request) =>
            onController(request) && request.url.endsWith("/api/login")
                ? { body: fx.enveloped([]) }
                : undefined,
        (request) => {
            if (!onController(request)) return undefined;
            if (request.method === "GET") return { body: fx.enveloped([]) };
            if (request.method === "POST") {
                made += 1;
                return {
                    body: fx.enveloped([
                        { _id: `65a0000000000000000000${String(made).padStart(2, "0")}` }
                    ])
                };
            }
            return { body: fx.enveloped([]) };
        },
        fx.on("GET", "/rest/system/resource", { body: fx.ROS_RESOURCE }),
        fx.on("GET", "/rest/interface", { body: fx.ROS_INTERFACES }),
        fx.on("GET", "/rest/ip/address", { body: fx.ROS_ADDRESSES }),
        fx.on("GET", "/rest/ip/route", { body: fx.ROS_ROUTES }),
        fx.on("GET", "/rest/ip/dhcp-client", { body: fx.ROS_DHCP_CLIENTS }),
        fx.on("GET", "/rest/interface/list", { body: [{ ".id": "*2000010", name: "LAN" }] }),
        fx.on("GET", "/rest/interface/bridge", {
            body: [{ ".id": "*20", name: "bridge", "vlan-filtering": "false" }]
        }),
        fx.on("GET", "/rest/ip/dns", { body: { "allow-remote-requests": "true" } }),
        fx.on("GET", "/rest/system/script/job", { body: [{ ".id": "*2F" }] }),
        (request) => (request.method === "GET" ? { body: [] } : undefined),
        fx.on("POST", "/rest/execute", { body: { ret: "*2F" } }),
        fx.on("DELETE", "/rest/system/script/job/*2F", { status: 204 }),
        (request) =>
            request.method === "PUT" ? { status: 201, body: { ".id": "*99" } } : undefined,
        (request) => (request.method === "PATCH" ? { body: {} } : undefined)
    );
}

beforeEach(() => settings.clear());

describe("the port an access point is plugged into", () => {
    const AP = fx.UNIFI_DEVICES[0]!.mac;
    const devices: fx.Route = (request) =>
        onController(request) && request.url.endsWith("/stat/device")
            ? { body: fx.enveloped(fx.UNIFI_DEVICES) }
            : undefined;
    const learned = (...rows: object[]) =>
        fx.on("GET", "/rest/interface/bridge/host", { body: rows });
    const seen = (mac: string, port: string) => ({ "mac-address": mac, "on-interface": port });
    const equip = async (transport: ReturnType<typeof lan>) => {
        await service.addEquipment(deviceInput("unifi", CONTROLLER_HOST), transport);
        return service.addEquipment(deviceInput("routeros", "10.99.0.1"), transport);
    };
    const apply = (routerId: string, transport: ReturnType<typeof lan>) =>
        applyNetworkPlan(
            {
                routerId,
                plan: { ...planWith("a1", 30), trunkPorts: [] },
                wifiPasswords: { a1: "a-long-passphrase" }
            },
            transport
        );

    it("is found by the access point's address, and only for one that was adopted", async () => {
        const transport = lan(
            devices,
            learned(seen("AC:8B:A9:00:00:02", "ether3"), seen(AP.toLowerCase(), "ether9"))
        );
        const router = await equip(transport);
        expect(await guessTrunkPorts(router.id, transport)).toEqual(["ether9"]);
    });

    it("is filled in on apply when nobody checked one", async () => {
        const transport = lan(devices, learned(seen(AP, "ether9")));
        const router = await equip(transport);
        expect((await apply(router.id, transport)).plan.trunkPorts).toEqual(["ether9"]);
    });

    it("puts the network on the bridge that port belongs to, whatever it is called", async () => {
        const transport = lan(
            devices,
            learned({ ...seen(AP, "ether9"), bridge: "bridge1" }),
            fx.on("GET", "/rest/interface/bridge", {
                body: [{ ".id": "*20", name: "bridge1", "vlan-filtering": "false" }]
            }),
            fx.on("GET", "/rest/interface/bridge/port", {
                body: [{ ".id": "*21", interface: "ether9", bridge: "bridge1" }]
            })
        );
        const router = await equip(transport);
        expect((await apply(router.id, transport)).plan.bridge).toBe("bridge1");
        const vlan = transport.sent.find(
            (one) => one.method === "PUT" && one.url.endsWith("/rest/interface/vlan")
        );
        expect(JSON.parse(vlan!.body!)).toMatchObject({ interface: "bridge1", "vlan-id": "30" });
    });

    it("is still asked for when the router has not seen the access point", async () => {
        const transport = lan(devices, learned());
        const router = await equip(transport);
        expect(await guessTrunkPorts(router.id, transport)).toEqual([]);
        await expect(apply(router.id, transport)).rejects.toMatchObject({ code: "wifiNeedsTrunk" });
    });
});

describe("a saved plan that cannot be read", () => {
    it("stops the other one from being applied, before anything is written", async () => {
        const transport = lan();
        const router = await service.addEquipment(deviceInput("routeros", "10.99.0.1"), transport);
        const networks = {
            routerId: router.id,
            plan: planWith("a1", 30),
            wifiPasswords: { a1: "a-long-passphrase" }
        };
        const lines = { routerId: router.id, wan: { mode: "failover", lines: [] } };
        await applyNetworkPlan(networks, transport);
        await applyWanPlan(lines, transport);
        const keys = [...settings].filter(([, value]) => /^\{"(mode|bridge)"/.test(value));
        expect(keys).toHaveLength(2);
        const writes = () => transport.sent.filter((one) => one.method !== "GET").length;

        for (const [key, value] of keys) {
            const isLines = value.startsWith('{"mode"');
            for (const broken of ["{", '{"version":9}']) {
                settings.set(key, broken);
                const before = writes();
                await expect(
                    isLines ? applyNetworkPlan(networks, transport) : applyWanPlan(lines, transport)
                ).rejects.toMatchObject({
                    code: isLines ? "linesUnreadable" : "networksUnreadable"
                });
                expect(writes()).toBe(before);
            }
            // Applying the broken one again is the way out.
            await (isLines
                ? applyWanPlan(lines, transport)
                : applyNetworkPlan(networks, transport));
            expect(JSON.parse(settings.get(key)!)).toEqual(JSON.parse(value));
        }
    });

    it("leaves a way out when neither can: the lines first, the networks untouched", async () => {
        const rule = (key: string, id: string) => ({ ".id": id, comment: `polaris:${key}` });
        const dhcp = fx.ROS_DHCP_CLIENTS[0]!;
        const transport = lan(
            fx.on("GET", "/rest/ip/dhcp-client", {
                body: [
                    {
                        ...dhcp,
                        gateway: "203.0.113.1",
                        "add-default-route": "false",
                        script: '[find comment="polaris:wan:old:probe"]'
                    }
                ]
            }),
            fx.on("GET", "/rest/ip/route", { body: [rule("wan:old:default", "*71")] }),
            fx.on("GET", "/rest/interface/vlan", { body: [rule("net:old", "*72")] }),
            fx.on("GET", "/rest/ip/firewall/filter", {
                body: [rule("fw:old:input", "*73"), rule("wan:keep-marks", "*74")]
            }),
            (request) =>
                request.method === "DELETE" && !onController(request) ? { status: 204 } : undefined
        );
        const router = await service.addEquipment(deviceInput("routeros", "10.99.0.1"), transport);
        const networks = {
            routerId: router.id,
            plan: planWith("a1", 30),
            wifiPasswords: { a1: "a-long-passphrase" }
        };
        const line = {
            id: "new1",
            name: "Fiber",
            interface: dhcp.interface,
            addressing: "dhcp",
            gateway: null,
            probe: "1.1.1.1",
            weight: 1,
            distance: null,
            clampMss: false,
            peerDns: null
        };
        const lines = { routerId: router.id, wan: { mode: "failover", lines: [line] } };
        settings.set(service.planKey(router.id), "{");
        settings.set(service.wanKey(router.id), "{");
        await expect(applyNetworkPlan(networks, transport)).rejects.toMatchObject({
            code: "linesUnreadable"
        });

        await applyWanPlan(lines, transport);
        const removed = transport.sent
            .filter((one) => one.method === "DELETE" && !one.url.includes("/script/job/"))
            .map((one) => one.url.split("/").at(-1));
        expect(removed.sort()).toEqual(["*71", "*74"]);
        const routes = transport.sent
            .filter((one) => one.method === "PUT" && one.url.endsWith("/rest/ip/route"))
            .map((one) => JSON.parse(one.body!).comment);
        expect(routes).toEqual(["polaris:wan:new1:probe", "polaris:wan:new1:default"]);
        expect(settings.get(service.planKey(router.id))).toBe("{");

        await applyNetworkPlan(networks, transport);
        expect(JSON.parse(settings.get(service.planKey(router.id))!).networks).toHaveLength(1);
    });
});

describe("a bridge that stopped filtering after the last change", () => {
    it("is only made to filter again once that is accepted", async () => {
        const transport = lan(
            fx.on("GET", "/rest/interface/bridge/port", {
                body: ["ether3", "ether5"].map((name, index) => ({
                    ".id": `*3${index}`,
                    interface: name,
                    bridge: "bridge"
                }))
            })
        );
        const router = await service.addEquipment(deviceInput("routeros", "10.99.0.1"), transport);
        const plan = planWith("a1", 30);
        plan.trunkPorts = ["ether5"];
        plan.networks[0]!.accessPorts = ["ether3"] as never;
        const input = { routerId: router.id, plan, wifiPasswords: { a1: "a-long-passphrase" } };
        // The first time, the screen has already asked.
        await applyNetworkPlan(input, transport);

        const writes = () => transport.sent.filter((one) => one.method !== "GET").length;
        const before = writes();
        await expect(applyNetworkPlan(input, transport)).rejects.toMatchObject({
            code: "filteringOff"
        });
        const wan = { routerId: router.id, wan: { mode: "failover", lines: [] } };
        await expect(applyWanPlan(wan, transport)).rejects.toMatchObject({ code: "filteringOff" });
        expect(writes()).toBe(before);

        await applyNetworkPlan({ ...input, allowFiltering: true }, transport);
        expect(writes()).toBeGreaterThan(before);
    });
});

describe("a controller Polaris runs that is not on the list yet", () => {
    const run = async (wifi: boolean) => {
        const transport = lan();
        const router = await service.addEquipment(
            deviceInput("routeros", "192.168.88.1"), // enigma:allow-private-value - RouterOS factory default address
            transport
        );
        settings.set(
            "router.unifi-controller",
            JSON.stringify({
                active: true,
                username: "polaris",
                sealedPassword: "sealed:cHc=",
                dbUser: "unifi",
                sealedDbPassword: "sealed:cHc=",
                sealedRootPassword: "sealed:cHc=",
                equipmentId: null,
                startedAt: null,
                failure: null,
                setupFinished: true
            })
        );
        const plan = planWith("a1", 30);
        if (!wifi) plan.networks[0]!.wifi = null as never;
        return applyNetworkPlan(
            { routerId: router.id, plan, wifiPasswords: wifi ? { a1: "a-long-passphrase" } : {} },
            transport
        );
    };

    it("reports the Wi-Fi as pending instead of skipping it silently", async () => {
        const result = await run(true);
        expect(result.wifiPending).toBe(true);
        expect(result.wifiFailed).toEqual([]);
    });

    it("says nothing when the plan has no Wi-Fi", async () => {
        expect((await run(false)).wifiPending).toBe(false);
    });
});

describe("one controller, two routers", () => {
    it("keeps each router's Wi-Fi when the other applies, and forgets a removed device's state", async () => {
        const transport = lan();
        const controller = await service.addEquipment(
            deviceInput("unifi", CONTROLLER_HOST),
            transport
        );
        const first = await service.addEquipment(
            deviceInput("routeros", "192.168.88.1"),
            transport
        );
        const second = await service.addEquipment(
            deviceInput("routeros", "192.168.89.1"),
            transport
        );
        const password = "a-long-passphrase";

        await expect(
            applyNetworkPlan(
                { routerId: first.id, plan: planWith("a1", 30), wifiPasswords: { a1: password } },
                transport
            )
        ).resolves.toMatchObject({ wifiFailed: [] });
        const sentBefore = transport.sent.length;
        await expect(
            applyNetworkPlan(
                { routerId: second.id, plan: planWith("b1", 40), wifiPasswords: { b1: password } },
                transport
            )
        ).resolves.toMatchObject({ wifiFailed: [] });

        const deletes = transport.sent
            .slice(sentBefore)
            .filter((one) => onController(one) && one.method === "DELETE");
        expect(deletes).toEqual([]);
        const firstMap = `router.equipment.unifi-map.${first.id}.${controller.id}`;
        const secondMap = `router.equipment.unifi-map.${second.id}.${controller.id}`;
        expect(Object.keys(JSON.parse(settings.get(firstMap)!))).toEqual(["a1"]);
        expect(Object.keys(JSON.parse(settings.get(secondMap)!))).toEqual(["b1"]);

        await service.removeEquipment(first.id);
        expect([...settings.keys()].filter((key) => key.includes(first.id))).toEqual([]);
        expect(settings.has(secondMap)).toBe(true);
        expect(settings.has(`router.equipment.wifi.${second.id}`)).toBe(true);

        await service.removeEquipment(controller.id);
        expect(settings.has(secondMap)).toBe(false);
        expect(settings.has(`router.equipment.networks.${second.id}`)).toBe(true);
    });
});

describe("saved Wi-Fi the controller lacks", () => {
    let listed: object[] = [];
    let down = false;
    const wlanconf: fx.Route = (request) => {
        if (!onController(request) || request.method !== "GET") return undefined;
        if (!request.url.split("?")[0]!.endsWith("/rest/wlanconf")) return undefined;
        return down ? { status: 500, body: "" } : { body: fx.enveloped(listed) };
    };
    const setup = async () => {
        listed = [];
        down = false;
        const transport = lan(wlanconf);
        const controller = await service.addEquipment(
            deviceInput("unifi", CONTROLLER_HOST),
            transport
        );
        const router = await service.addEquipment(
            deviceInput("routeros", "192.168.88.1"),
            transport
        );
        const input = {
            routerId: router.id,
            plan: planWith("a1", 30),
            wifiPasswords: { a1: "a-long-passphrase" }
        };
        await applyNetworkPlan(input, transport);
        const mapKey = `router.equipment.unifi-map.${router.id}.${controller.id}`;
        const map = JSON.parse(settings.get(mapKey)!) as Record<string, { wlan: string }>;
        listed = [{ _id: map.a1!.wlan, name: "SSID 30" }];
        const stuck = () =>
            settings.set(
                drift.driftKey(router.id),
                JSON.stringify({ [controller.id]: { name: controller.name, fails: 3, nextAt: 0 } })
            );
        return { transport, controller, router, input, stuck };
    };
    const writesTo = (transport: ReturnType<typeof lan>, from: number) =>
        transport.sent.slice(from).filter((one) => onController(one) && one.method !== "GET");

    it("stops being reported once the controller has it, without writing to it", async () => {
        const { transport, router, stuck } = await setup();
        stuck();
        const before = transport.sent.length;
        await expect(reconcileSavedWifi(transport)).resolves.toEqual({ applied: 0, failed: 0 });
        expect(writesTo(transport, before)).toEqual([]);
        expect(await drift.stuckControllers(router.id)).toEqual([]);
    });

    it("stops being reported once an Apply puts it on", async () => {
        const { transport, router, input, stuck } = await setup();
        stuck();
        await applyNetworkPlan(input, transport);
        expect(settings.has(drift.driftKey(router.id))).toBe(false);
    });

    it("counts a controller that cannot be listed as a failure, and waits before asking again", async () => {
        const { transport, router, controller } = await setup();
        down = true;
        const now = 1_000_000;
        await expect(reconcileSavedWifi(transport, now)).resolves.toEqual({
            applied: 0,
            failed: 1
        });
        expect((await drift.readDrift(router.id))[controller.id]).toEqual({
            name: controller.name,
            fails: 1,
            nextAt: now + 120_000
        });
        const before = transport.sent.length;
        await reconcileSavedWifi(transport, now + 1000);
        expect(transport.sent.slice(before).filter(onController)).toEqual([]);
    });

    it("puts back only the missing Wi-Fi and forgets the failures", async () => {
        const { transport, router, stuck } = await setup();
        stuck();
        listed = [];
        const before = transport.sent.length;
        await expect(reconcileSavedWifi(transport)).resolves.toEqual({ applied: 1, failed: 0 });
        const writes = writesTo(transport, before);
        expect(writes.some((one) => one.url.includes("/rest/wlanconf"))).toBe(true);
        expect(writes.filter((one) => one.method === "DELETE")).toEqual([]);
        expect(await drift.stuckControllers(router.id)).toEqual([]);
    });

    it("is forgotten when the controller is removed", async () => {
        const { router, controller, stuck } = await setup();
        stuck();
        await service.removeEquipment(controller.id);
        expect(settings.has(drift.driftKey(router.id))).toBe(false);
    });
});
