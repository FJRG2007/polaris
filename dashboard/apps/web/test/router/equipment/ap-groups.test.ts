/**
 * Placing a Wi-Fi network on groups of access points: none named is exactly what
 * was sent before groups existed, named groups go to the controller, and going
 * back to none puts the network on every access point again.
 */

import * as fx from "./fixtures/replay";
import { describe, expect, it } from "vitest";
import { UnifiController } from "@/lib/router/equipment/unifi";
import { busiestAccessPoint, networkPlanSchema } from "@/lib/router/equipment/networks";
import { applyToController, readApGroups } from "@/lib/router/equipment/network-service";

const base = {
    id: "iot1",
    name: "Home automation",
    vlan: 30,
    cidr: "10.30.30.0/24",
    gateway: "10.30.30.1",
    dhcp: true,
    role: "iot",
    internet: false,
    accessPorts: []
};

const planWith = (wifi: Record<string, unknown>) =>
    networkPlanSchema.parse({
        bridge: "bridge",
        trunkPorts: ["ether5"],
        networks: [{ ...base, wifi: { ssid: "Polaris IoT", security: "wpa2", ...wifi } }]
    });

const GROUPS = [
    { _id: "65a0000000000000000000aa", name: "All APs", attr_hidden_id: "default", device_macs: [] },
    { _id: "65a0000000000000000000ab", name: "Floor 2", device_macs: ["aa", "bb", "cc"] }
];

const NET = "65a000000000000000000030";
const WLAN = "65a000000000000000000031";
const FLOOR = "65a0000000000000000000ab";
const ALL = "65a0000000000000000000aa";

type Transport = ReturnType<typeof fx.replay>;

function controllerOf(transport: Transport) {
    return new UnifiController(
        {
            base: "https://192.0.2.5:8443",
            username: "u",
            password: "p",
            site: "default",
            unifiOs: false
        },
        transport
    );
}

function routes(...extra: ((request: never) => unknown)[]) {
    return fx.replay(
        fx.on("POST", "/api/login", { body: fx.enveloped([]) }),
        fx.on("GET", "/rest/wlanconf", { body: fx.enveloped([]) }),
        fx.on("GET", "/v2/api/site/default/apgroups", { body: GROUPS }),
        ...(extra as fx.Route[])
    );
}

const created = () => [
    fx.on("POST", "/rest/networkconf", { body: fx.enveloped([{ _id: NET }]) }),
    fx.on("POST", "/rest/wlanconf", { body: fx.enveloped([{ _id: WLAN }]) })
];
const updated = () => [
    fx.on("PUT", `/rest/networkconf/${NET}`, { body: fx.enveloped([]) }),
    fx.on("PUT", `/rest/wlanconf/${WLAN}`, { body: fx.enveloped([]) })
];

const wlanCall = (transport: Transport, method: string) =>
    JSON.parse(
        transport.sent.find((one) => one.method === method && one.url.includes("/rest/wlanconf"))!
            .body!
    );

describe("access point groups", () => {
    it("is every access point by default, and old plans still parse", () => {
        expect(planWith({}).networks[0]!.wifi!.apGroups).toEqual([]);
        const old = networkPlanSchema.parse({
            bridge: "bridge",
            trunkPorts: [],
            networks: [{ ...base, wifi: { ssid: "Old", security: "wpa2", bands: [] } }]
        });
        expect(old.networks[0]!.wifi!.apGroups).toEqual([]);
    });

    it("gives a new network with none named the controller's own default, as before", async () => {
        const transport = routes(...created());
        const map = await applyToController(
            controllerOf(transport),
            planWith({}),
            { iot1: "a-long-passphrase" },
            {}
        );
        expect(wlanCall(transport, "POST")).toMatchObject({
            ap_group_mode: "all",
            ap_group_ids: [ALL]
        });
        expect(map.iot1).toEqual({ network: NET, wlan: WLAN });
    });

    it("puts a network on the groups named, and remembers it", async () => {
        const transport = routes(...created());
        const map = await applyToController(
            controllerOf(transport),
            planWith({ apGroups: [FLOOR] }),
            { iot1: "a-long-passphrase" },
            {}
        );
        expect(wlanCall(transport, "POST")).toMatchObject({
            ap_group_mode: "groups",
            ap_group_ids: [FLOOR]
        });
        expect(map.iot1).toMatchObject({ grouped: true });
    });

    it("leaves the controller's placement alone for an existing network never grouped", async () => {
        const transport = routes(...updated());
        await applyToController(
            controllerOf(transport),
            planWith({}),
            { iot1: "a-long-passphrase" },
            { iot1: { network: NET, wlan: WLAN } }
        );
        const body = wlanCall(transport, "PUT");
        expect(body).not.toHaveProperty("ap_group_mode");
        expect(body).not.toHaveProperty("ap_group_ids");
    });

    it("puts a network that was grouped back on every access point", async () => {
        const transport = routes(...updated());
        const map = await applyToController(
            controllerOf(transport),
            planWith({}),
            { iot1: "a-long-passphrase" },
            { iot1: { network: NET, wlan: WLAN, grouped: true } }
        );
        expect(wlanCall(transport, "PUT")).toMatchObject({
            ap_group_mode: "all",
            ap_group_ids: [ALL]
        });
        expect(map.iot1).not.toHaveProperty("grouped");
    });

    it("refuses a group id that is not one, and the same group twice", () => {
        const parse = (apGroups: string[]) =>
            networkPlanSchema.safeParse({
                bridge: "bridge",
                trunkPorts: [],
                networks: [{ ...base, wifi: { ssid: "x", security: "wpa2", apGroups } }]
            }).success;
        expect(parse(["a b"])).toBe(false);
        expect(parse(["abc", "abc"])).toBe(false);
        expect(parse(["abc", "def"])).toBe(true);
    });

    it("reads the groups with their access points", () => {
        expect(readApGroups(GROUPS)).toEqual([
            { id: ALL, name: "All APs", devices: 0 },
            { id: FLOOR, name: "Floor 2", devices: 3 }
        ]);
        expect(readApGroups([{ name: "no id" }])).toEqual([]);
    });

    it("counts the most Wi-Fi networks one access point is asked for", () => {
        const network = (index: number, apGroups: string[]) => ({
            ...base,
            id: `n${index}`,
            vlan: 2 + index,
            cidr: `10.40.${index}.0/24`,
            gateway: `10.40.${index}.1`,
            wifi: { ssid: `w${index}`, security: "wpa2", apGroups }
        });
        const plan = networkPlanSchema.parse({
            bridge: "bridge",
            trunkPorts: [],
            networks: [
                ...Array.from({ length: 6 }, (_, at) => network(at, [])),
                ...Array.from({ length: 5 }, (_, at) => network(10 + at, [FLOOR])),
                network(20, [ALL])
            ]
        });
        // Six on every access point, and the busiest group adds five.
        expect(busiestAccessPoint(plan)).toBe(11);
        expect(busiestAccessPoint({ networks: [] })).toBe(0);
    });
});
