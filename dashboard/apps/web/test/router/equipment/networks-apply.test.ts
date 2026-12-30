/**
 * Applying networks: the router's undo job is started before anything changes,
 * canceled only once the router answers again, and run at once when a change
 * fails half-way; Wi-Fi networks land on the controller mapped to their VLAN.
 * Recorded replies only; no hardware.
 */

import * as fx from "./fixtures/replay";
import { describe, expect, it } from "vitest";
import { RouterOs } from "@/lib/router/equipment/routeros";
import { UnifiController } from "@/lib/router/equipment/unifi";
import { networkPlanSchema } from "@/lib/router/equipment/networks";
import type { TransportRequest } from "@/lib/router/equipment/transport";
import { applyToController, applyToRouter, jobIdOf } from "@/lib/router/equipment/network-service";

const plan = networkPlanSchema.parse({
    bridge: "bridge",
    trunkPorts: ["ether5"],
    networks: [
        {
            id: "iot1",
            name: "Home automation",
            vlan: 30,
            cidr: "10.30.30.0/24",
            gateway: "10.30.30.1",
            dhcp: true,
            role: "iot",
            internet: false,
            accessPorts: [],
            wifi: { ssid: "Polaris IoT", security: "wpa2" },
            homeAutomation: true
        }
    ]
});

function routerWith(extra: fx.Route[] = []) {
    const transport = fx.replay(
        ...extra,
        fx.on("POST", "/rest/execute", { body: { ret: "*2F" } }),
        fx.on("GET", "/rest/system/script/job", { body: [{ ".id": "*2F" }] }),
        fx.on("DELETE", "/rest/system/script/job/*2F", { status: 204 }),
        fx.on("GET", "/rest/system/resource", { body: fx.ROS_RESOURCE }),
        fx.on("GET", "/rest/interface/list", { body: [{ ".id": "*2000010", name: "LAN" }] }),
        fx.on("GET", "/rest/interface/bridge", {
            body: [{ ".id": "*20", name: "bridge", "vlan-filtering": "false" }]
        }),
        fx.on("GET", "/rest/ip/dns", { body: { "allow-remote-requests": "true" } }),
        (request) => (request.method === "GET" ? { body: [] } : undefined),
        (request) =>
            request.method === "PUT" ? { status: 201, body: { ".id": "*99" } } : undefined,
        (request) => (request.method === "PATCH" ? { body: {} } : undefined)
    );
    const router = new RouterOs(
        { base: "https://192.168.88.1:443", username: "admin", password: "x" },
        transport
    );
    return { router, transport };
}

/** What writes the router's configuration: the copy kept beforehand changes none of it. */
const changes = (sent: readonly TransportRequest[]) =>
    sent.filter((one) => one.method !== "GET" && !one.url.endsWith("/system/backup/save"));

describe("applying to the router", () => {
    it("starts the undo job before the first change and cancels it once the router answers", async () => {
        const { router, transport } = routerWith();
        // A port of its own, so the bridge is changed too.
        const ported = { ...plan, networks: [{ ...plan.networks[0]!, accessPorts: ["ether3"] }] };
        expect(await applyToRouter(router, ported, "192.168.88.10")).toBe("applied");
        const sent = changes(transport.sent);
        // A copy of the configuration is kept before anything is touched.
        const written = transport.sent.filter((one) => one.method !== "GET");
        expect(written[0]?.url).toMatch(/\/rest\/system\/backup\/save$/);
        expect(sent[0]?.url).toMatch(/\/rest\/execute$/);
        const job = JSON.parse(sent[0]!.body!) as { script: string };
        expect(job.script.startsWith(":delay 120s")).toBe(true);
        expect(job.script).toContain(
            '/interface bridge set [find name="bridge"] vlan-filtering="false"'
        );
        expect(sent.at(-1)).toMatchObject({ method: "DELETE" });
        expect(sent.at(-1)?.url).toMatch(/\/rest\/system\/script\/job\/\*2F$/);
        // The bridge starts filtering after the VLAN it needs exists.
        const urls = sent.map((one) => `${one.method} ${one.url.replace(/^.*\/rest/, "")}`);
        expect(urls.indexOf("PATCH /interface/bridge/*20")).toBeGreaterThan(
            urls.indexOf("PUT /interface/bridge/vlan")
        );
    });

    it("changes nothing, and starts no job, when there is no rollback to start", async () => {
        const { router, transport } = routerWith([fx.on("POST", "/rest/execute", { body: {} })]);
        await expect(applyToRouter(router, plan, null)).rejects.toMatchObject({ code: "rejected" });
        expect(changes(transport.sent)).toHaveLength(1);
    });

    it("undoes at once what it did when a change fails half-way", async () => {
        const { router, transport } = routerWith([
            fx.on("PUT", "/rest/ip/address", {
                status: 400,
                body: { error: 400, message: "Bad Request", detail: "already have such address" }
            })
        ]);
        await expect(applyToRouter(router, plan, null)).rejects.toMatchObject({ code: "rejected" });
        const sent = changes(transport.sent);
        const undo = sent.filter((one) => one.url.endsWith("/rest/execute")).at(-1);
        const body = JSON.parse(undo!.body!) as { script: string; "as-string"?: string };
        expect(body["as-string"]).toBe("");
        expect(body.script).toContain('/interface vlan remove [find comment="polaris:net:iot1"]');
        expect(body.script).not.toContain(":delay");
        expect(sent.some((one) => one.method === "DELETE" && one.url.endsWith("/job/*2F"))).toBe(
            true
        );
    });

    it("leaves the undo job running when the router stops answering after the change", async () => {
        const { router, transport } = routerWith();
        const unreachable = new RouterOs(
            { base: "https://192.168.88.1:443", username: "admin", password: "x" },
            async () => {
                throw new Error("connect ETIMEDOUT");
            }
        );
        await expect(applyToRouter(router, plan, null, () => unreachable)).rejects.toMatchObject({
            code: "unconfirmed"
        });
        expect(
            changes(transport.sent).some(
                (one) => one.method === "DELETE" && one.url.endsWith("/job/*2F")
            )
        ).toBe(false);
    });

    it("reads the job id only in the shape the router gives it", () => {
        expect(jobIdOf({ ret: "*2F" })).toBe("*2F");
        expect(jobIdOf({ ret: "done" })).toBeNull();
        expect(jobIdOf(null)).toBeNull();
    });
});

describe("applying Wi-Fi to a controller", () => {
    it("creates a VLAN-only network and a Wi-Fi network bound to it", async () => {
        const transport = fx.replay(
            fx.on("POST", "/api/auth/login", { status: 404, body: "" }),
            fx.on("POST", "/api/login", { body: fx.enveloped([]), cookies: ["unifises=a"] }),
            fx.on("GET", "/rest/wlanconf", {
                body: fx.enveloped([
                    {
                        _id: "65a000000000000000000010",
                        name: "Home",
                        ap_group_ids: ["65a0000000000000000000aa"]
                    }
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
                base: "https://192.168.10.5:8443",
                username: "u",
                password: "p",
                site: "default",
                unifiOs: null
            },
            transport
        );
        const map = await applyToController(controller, plan, { iot1: "a-long-passphrase" }, {});
        expect(map).toEqual({
            iot1: { network: "65a000000000000000000030", wlan: "65a000000000000000000031" }
        });
        const network = transport.sent.find(
            (one) => one.method === "POST" && one.url.endsWith("/rest/networkconf")
        );
        expect(JSON.parse(network!.body!)).toEqual({
            name: "Home automation",
            purpose: "vlan-only",
            vlan_enabled: true,
            vlan: 30,
            enabled: true
        });
        const wlan = transport.sent.find(
            (one) => one.method === "POST" && one.url.endsWith("/rest/wlanconf")
        );
        expect(JSON.parse(wlan!.body!)).toEqual({
            ap_group_ids: ["65a0000000000000000000aa"],
            name: "Polaris IoT",
            enabled: true,
            security: "wpapsk",
            wpa_mode: "wpa2",
            wpa3_support: false,
            wpa3_transition: false,
            pmf_mode: "disabled",
            wlan_bands: ["2g", "5g"],
            hide_ssid: false,
            l2_isolation: false,
            networkconf_id: "65a000000000000000000030",
            x_passphrase: "a-long-passphrase"
        });
    });

    it("puts the first Wi-Fi network on every access point, past the controller's hidden one", async () => {
        const transport = fx.replay(
            fx.on("POST", "/api/login", { body: fx.enveloped([]) }),
            fx.on("GET", "/rest/wlanconf", {
                body: fx.enveloped([
                    {
                        _id: "65a000000000000000000010",
                        name: "element-0000000000000000",
                        attr_hidden_id: "element_wlan",
                        hide_ssid: true
                    }
                ])
            }),
            fx.on("GET", "/v2/api/site/default/apgroups", {
                body: [
                    { _id: "65a0000000000000000000ab", name: "Garden" },
                    {
                        _id: "65a0000000000000000000aa",
                        name: "All APs",
                        attr_hidden_id: "default"
                    }
                ]
            }),
            fx.on("GET", "/rest/usergroup", {
                body: fx.enveloped([
                    { _id: "65a0000000000000000000bb", name: "Default", attr_hidden_id: "Default" }
                ])
            }),
            fx.on("POST", "/rest/wlanconf", {
                body: fx.enveloped([{ _id: "65a000000000000000000031" }])
            }),
            fx.on("PUT", "/rest/networkconf/65a000000000000000000030", { body: fx.enveloped([]) })
        );
        const controller = new UnifiController(
            {
                base: "https://192.168.10.5:8443",
                username: "u",
                password: "p",
                site: "default",
                unifiOs: false
            },
            transport
        );
        // The network was made by an earlier try, whose Wi-Fi the controller refused.
        const map = await applyToController(
            controller,
            plan,
            { iot1: "a-long-passphrase" },
            { iot1: { network: "65a000000000000000000030" } }
        );
        expect(map).toEqual({
            iot1: { network: "65a000000000000000000030", wlan: "65a000000000000000000031" }
        });
        const wlan = transport.sent.find(
            (one) => one.method === "POST" && one.url.endsWith("/rest/wlanconf")
        );
        expect(JSON.parse(wlan!.body!)).toMatchObject({
            name: "Polaris IoT",
            ap_group_ids: ["65a0000000000000000000aa"],
            ap_group_mode: "all",
            usergroup_id: "65a0000000000000000000bb",
            networkconf_id: "65a000000000000000000030"
        });
    });

    it("updates in place with PUT and removes what left the plan", async () => {
        const transport = fx.replay(
            fx.on("POST", "/api/login", { body: fx.enveloped([]) }),
            fx.on("GET", "/rest/wlanconf", { body: fx.enveloped([]) }),
            (request) =>
                request.method === "PUT" || request.method === "DELETE"
                    ? { body: fx.enveloped([]) }
                    : undefined
        );
        const controller = new UnifiController(
            {
                base: "https://c:8443",
                username: "u",
                password: "p",
                site: "default",
                unifiOs: false
            },
            transport
        );
        await applyToController(
            controller,
            plan,
            {},
            {
                iot1: { network: "65a000000000000000000030", wlan: "65a000000000000000000031" },
                gone: { network: "65a000000000000000000040", wlan: "65a000000000000000000041" }
            }
        );
        const urls = transport.sent
            .filter((one) => one.method !== "GET" && !one.url.endsWith("/api/login"))
            .map((one) => `${one.method} ${one.url.replace(/^.*\/rest/, "")}`);
        expect(urls).toEqual([
            "PUT /networkconf/65a000000000000000000030",
            "PUT /wlanconf/65a000000000000000000031",
            "DELETE /wlanconf/65a000000000000000000041",
            "DELETE /networkconf/65a000000000000000000040"
        ]);
        // No password typed: the one the controller holds is left alone.
        const wlan = transport.sent.find(
            (one) => one.method === "PUT" && one.url.includes("/wlanconf/")
        );
        expect(JSON.parse(wlan!.body!)).not.toHaveProperty("x_passphrase");
    });

    it("writes only the networks named, and removes none of the others", async () => {
        const transport = fx.replay(
            fx.on("POST", "/api/login", { body: fx.enveloped([]) }),
            fx.on("GET", "/rest/wlanconf", { body: fx.enveloped([]) })
        );
        const controller = new UnifiController(
            {
                base: "https://c:8443",
                username: "u",
                password: "p",
                site: "default",
                unifiOs: false
            },
            transport
        );
        const known = {
            iot1: { network: "65a000000000000000000030", wlan: "65a000000000000000000031" },
            gone: { network: "65a000000000000000000040", wlan: "65a000000000000000000041" }
        };
        const map = await applyToController(
            controller,
            plan,
            {},
            known,
            async () => undefined,
            new Set()
        );
        expect(map).toEqual(known);
        expect(
            transport.sent.filter((one) => one.method !== "GET" && !one.url.endsWith("/api/login"))
        ).toEqual([]);
    });

    it("makes again a record deleted on the controller instead of failing on it every time", async () => {
        const transport = fx.replay(
            fx.on("POST", "/api/login", { body: fx.enveloped([]) }),
            fx.on("GET", "/rest/wlanconf", { body: fx.enveloped([]) }),
            fx.on("PUT", "/rest/networkconf/65a000000000000000000030", { body: fx.enveloped([]) }),
            fx.on("POST", "/rest/wlanconf", {
                body: fx.enveloped([{ _id: "65a000000000000000000051" }])
            })
        );
        const controller = new UnifiController(
            {
                base: "https://c:8443",
                username: "u",
                password: "p",
                site: "default",
                unifiOs: false
            },
            transport
        );
        const saved: unknown[] = [];
        const map = await applyToController(
            controller,
            plan,
            { iot1: "a-long-passphrase" },
            { iot1: { network: "65a000000000000000000030", wlan: "65a000000000000000000031" } },
            async (one) => void saved.push(structuredClone(one))
        );
        expect(map).toEqual({
            iot1: { network: "65a000000000000000000030", wlan: "65a000000000000000000051" }
        });
        expect(saved).toEqual([map]);
    });

    it("keeps a removed network it could not delete, to try again, and says so", async () => {
        const busy = {
            status: 500,
            body: { meta: { rc: "error", msg: "api.err.Busy" }, data: [] }
        };
        const transport = fx.replay(
            fx.on("POST", "/api/login", { body: fx.enveloped([]) }),
            fx.on("GET", "/rest/wlanconf", { body: fx.enveloped([]) }),
            fx.on("DELETE", "/rest/wlanconf/65a000000000000000000041", busy),
            (request) =>
                request.method === "PUT" || request.method === "DELETE"
                    ? { body: fx.enveloped([]) }
                    : undefined
        );
        const controller = new UnifiController(
            {
                base: "https://c:8443",
                username: "u",
                password: "p",
                site: "default",
                unifiOs: false
            },
            transport
        );
        const saved: unknown[] = [];
        const known = {
            iot1: { network: "65a000000000000000000030", wlan: "65a000000000000000000031" },
            gone: { network: "65a000000000000000000040", wlan: "65a000000000000000000041" },
            stale: { network: "65a000000000000000000060", wlan: "65a000000000000000000061" }
        };
        await expect(
            applyToController(
                controller,
                plan,
                {},
                known,
                async (one) => void saved.push(structuredClone(one))
            )
        ).rejects.toMatchObject({ code: "rejected" });
        expect(saved.at(-1)).toEqual({ iot1: known.iot1, gone: known.gone });
        const deleted = transport.sent
            .filter((one) => one.method === "DELETE")
            .map((one) => one.url.replace(/^.*\/rest/, ""));
        expect(deleted).not.toContain("/networkconf/65a000000000000000000040");
    });

    it("counts a record already gone from the controller as removed", async () => {
        const transport = fx.replay(
            fx.on("POST", "/api/login", { body: fx.enveloped([]) }),
            fx.on("GET", "/rest/wlanconf", { body: fx.enveloped([]) }),
            (request) => (request.method === "PUT" ? { body: fx.enveloped([]) } : undefined)
        );
        const controller = new UnifiController(
            {
                base: "https://c:8443",
                username: "u",
                password: "p",
                site: "default",
                unifiOs: false
            },
            transport
        );
        const map = await applyToController(
            controller,
            plan,
            {},
            {
                iot1: { network: "65a000000000000000000030", wlan: "65a000000000000000000031" },
                gone: { network: "65a000000000000000000040", wlan: "65a000000000000000000041" }
            }
        );
        expect(map).toEqual({
            iot1: { network: "65a000000000000000000030", wlan: "65a000000000000000000031" }
        });
    });

    it("keeps the id of what it made when the next step fails", async () => {
        const transport = fx.replay(
            fx.on("POST", "/api/login", { body: fx.enveloped([]) }),
            fx.on("GET", "/rest/wlanconf", { body: fx.enveloped([]) }),
            fx.on("POST", "/rest/networkconf", {
                body: fx.enveloped([{ _id: "65a000000000000000000030" }])
            }),
            fx.on("POST", "/rest/wlanconf", {
                status: 400,
                body: { meta: { rc: "error", msg: "api.err.Invalid" }, data: [] }
            })
        );
        const controller = new UnifiController(
            {
                base: "https://c:8443",
                username: "u",
                password: "p",
                site: "default",
                unifiOs: false
            },
            transport
        );
        const saved: unknown[] = [];
        await expect(
            applyToController(
                controller,
                plan,
                { iot1: "a-long-passphrase" },
                {},
                async (one) => void saved.push(structuredClone(one))
            )
        ).rejects.toBeTruthy();
        expect(saved).toEqual([{ iot1: { network: "65a000000000000000000030" } }]);
    });
});
