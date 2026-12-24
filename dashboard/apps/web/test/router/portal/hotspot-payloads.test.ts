/**
 * What the guest network writes to RouterOS, menu by menu: no key a menu does not
 * have (RouterOS answers 400 "unknown parameter"), a Hotspot profile recognized by
 * its name since it has no comment, and an open Wi-Fi network written without a
 * password. Pure, no router.
 */

import { describe, expect, it } from "vitest";
import * as fx from "../equipment/fixtures/replay";
import { UnifiController } from "@/lib/router/equipment/unifi";
import { applyToController } from "@/lib/router/equipment/network-service";
import {
    desiredState,
    networkPlanSchema,
    needsWifiPassword
} from "@/lib/router/equipment/networks";
import { HOTSPOT_WRITABLE } from "@/lib/router/portal/hotspot";
import { COMMENTLESS, diff, inverseScript, type Op } from "@/lib/router/equipment/reconcile";

const context = { polarisAddress: "192.0.2.10", hasLanList: true };

function plan(
    portal: object | null = { mode: "both", terms: "House rules" },
    wifi: object | null = null
) {
    return networkPlanSchema.parse({
        bridge: "bridge",
        trunkPorts: ["ether5"],
        serverPort: "ether4",
        networks: [
            {
                id: "guest1",
                name: "Guests",
                vlan: 20,
                cidr: "10.99.20.0/24",
                gateway: "10.99.20.1",
                dhcp: true,
                role: "guest",
                internet: true,
                accessPorts: [],
                wifi,
                polarisReach: true,
                portal
            }
        ]
    });
}

/** Whether each menu a guest network writes has a `comment` property, per RouterOS 7's Hotspot tables. */
const HAS_COMMENT: Readonly<Record<string, boolean>> = {
    "/ip/hotspot/profile": false,
    "/ip/hotspot": false,
    "/ip/hotspot/walled-garden/ip": true
};

type Add = Extract<Op, { kind: "add" }>;
const adds = (ops: readonly Op[]) => ops.filter((op): op is Add => op.kind === "add");
const held = (list: readonly Add[], extra: Record<string, Record<string, string>> = {}) => {
    const current = new Map<string, Record<string, string>[]>();
    list.forEach((op, index) =>
        current.set(op.menu, [
            ...(current.get(op.menu) ?? []),
            { ".id": `*${index + 1}`, ...op.fields, ...(extra[op.menu] ?? {}) }
        ])
    );
    return current;
};

describe("the Hotspot payloads", () => {
    const ops = diff(desiredState(plan(), context), new Map());
    const hotspot = adds(ops).filter((op) => op.menu.startsWith("/ip/hotspot"));

    it("sends no key a menu does not have, and no comment to a menu without one", () => {
        expect(hotspot).toHaveLength(3);
        for (const op of hotspot) {
            const allowed = [
                ...HOTSPOT_WRITABLE[op.menu]!,
                ...(HAS_COMMENT[op.menu] ? ["comment"] : [])
            ];
            expect(Object.keys(op.fields).filter((key) => !allowed.includes(key))).toEqual([]);
        }
        const profile = hotspot.find((op) => op.menu === "/ip/hotspot/profile")!;
        expect(profile.fields).not.toHaveProperty("comment");
        expect(profile.fields.name).toBe("polaris-guest1");
        const server = hotspot.find((op) => op.menu === "/ip/hotspot")!;
        expect(server.fields).not.toHaveProperty("comment");
        expect(server.fields.name).toBe("polaris-guest1");
        expect(hotspot.find((op) => op.menu === "/ip/hotspot/walled-garden/ip")!.fields.comment).toBe(
            "polaris:hs:guest1"
        );
    });

    it("names the menus that have no comment, and only those", () => {
        expect(Object.keys(COMMENTLESS)).toEqual(["/ip/hotspot/profile", "/ip/hotspot"]);
    });

    it("recognizes the profile by name: a re-apply changes nothing and adds no second one", () => {
        expect(diff(desiredState(plan(), context), held(adds(ops)))).toEqual([]);
    });

    it("sets a profile that drifted instead of adding another, selecting it by name", () => {
        const current = held(adds(ops), { "/ip/hotspot/profile": { "use-radius": "yes" } });
        const next = diff(desiredState(plan(), context), current);
        expect(next).toHaveLength(1);
        expect(next[0]).toMatchObject({
            kind: "set",
            menu: "/ip/hotspot/profile",
            selector: 'name="polaris-guest1"'
        });
    });

    it("removes the profile when the portal goes, and leaves the operator's own alone", () => {
        const current = held(adds(ops));
        const ownId = current.get("/ip/hotspot/profile")![0]![".id"]!;
        current.set("/ip/hotspot/profile", [
            ...current.get("/ip/hotspot/profile")!,
            { ".id": "*90", name: "default" },
            { ".id": "*91", name: "hsprof1" }
        ] as never);
        const removing = diff(desiredState(plan(null), { ...context, portalMenus: true }), current);
        const removed = removing.filter(
            (op) => op.kind === "remove" && op.menu === "/ip/hotspot/profile"
        );
        expect(removed.map((op) => (op.kind === "remove" ? op.id : ""))).toEqual([ownId]);
        const script = inverseScript(removing);
        expect(script).toContain('find name="polaris-guest1"');
        expect(script).not.toMatch(/hotspot profile[^\n]*comment/);
    });

    it("undoes an added profile by name", () => {
        const script = inverseScript(adds(ops));
        expect(script).toContain('/ip hotspot profile remove [find name="polaris-guest1"]');
        expect(script).toContain('/ip hotspot remove [find name="polaris-guest1"]');
    });
});

describe("an open Wi-Fi network", () => {
    const open = { ssid: "Guest", security: "open" };

    it("takes no password and is valid with or without the portal", () => {
        for (const portal of [null, { mode: "both", terms: "" }]) {
            expect(() => plan(portal, open)).not.toThrow();
        }
        const [network] = plan(null, open).networks;
        expect(needsWifiPassword(network!.wifi)).toBe(false);
        expect(needsWifiPassword({ security: "wpa2" })).toBe(true);
        expect(needsWifiPassword(null)).toBe(false);
    });

    it("is written to UniFi as security open, with no passphrase and no WPA mode", async () => {
        const transport = fx.replay(
            fx.on("POST", "/api/auth/login", { status: 404, body: "" }),
            fx.on("POST", "/api/login", { body: fx.enveloped([]), cookies: ["unifises=a"] }),
            fx.on("GET", "/rest/wlanconf", {
                body: fx.enveloped([
                    { _id: "65a000000000000000000010", name: "Home", ap_group_ids: ["g1"] }
                ])
            }),
            fx.on("POST", "/rest/networkconf", {
                body: fx.enveloped([{ _id: "65a000000000000000000030" }])
            }),
            fx.on("POST", "/rest/wlanconf", {
                body: fx.enveloped([{ _id: "65a000000000000000000031" }])
            })
        );
        const controller = new UnifiController(
            {
                base: "https://192.0.2.5:8443",
                username: "u",
                password: "p",
                site: "default",
                unifiOs: null
            },
            transport
        );
        await applyToController(controller, plan(null, open), { guest1: "leftover-word" }, {});
        const wlan = transport.sent.find(
            (one) => one.method === "POST" && one.url.endsWith("/rest/wlanconf")
        );
        const body = JSON.parse(wlan!.body!);
        expect(body).toMatchObject({ name: "Guest", security: "open", wpa3_support: false });
        expect(body).not.toHaveProperty("x_passphrase");
        expect(body).not.toHaveProperty("wpa_mode");
    });
});
