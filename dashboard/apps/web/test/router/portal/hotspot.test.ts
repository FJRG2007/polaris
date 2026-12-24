/**
 * What a portal network is on the router: records, login pages, users, sessions,
 * the edge route and the guest page. All pure, asserted without a router.
 */

import { describe, expect, it } from "vitest";
import { diff } from "@/lib/router/equipment/reconcile";
import { renderPortalRoute } from "@/lib/router/portal/edge";
import { desiredState, networkPlanSchema } from "@/lib/router/equipment/networks";
import {
    hotspotUser,
    loginRedirect,
    portalFiles,
    portalRecords,
    readSessions,
    rosDuration
} from "@/lib/router/portal/hotspot";
import { portalLanguage, renderPortalPage } from "@/lib/router/portal/pages";

const ROUTER = "0b8f2b1e-6a31-4d1f-a0a4-5d6f9d3b7c11";
const TARGET = { id: "guest1", gateway: "10.99.20.1", leg: "10.99.20.2" };

function plan(portal: object | null = { mode: "both", terms: "House rules" }) {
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
                wifi: null,
                polarisReach: true,
                portal
            }
        ]
    });
}
const context = { polarisAddress: "192.0.2.10", hasLanList: true };

describe("the Hotspot records", () => {
    it("adds the sign-in host to the walled garden on 443, only when there is one", () => {
        const records = portalRecords(TARGET, "vlan20-guest1", "", "polaris.example.com");
        expect(records.at(-1)).toMatchObject({
            key: "hs:guest1:signin",
            fields: { "dst-host": "polaris.example.com", "dst-port": "443", protocol: "tcp" }
        });
        expect(portalRecords(TARGET, "vlan20-guest1").map((one) => one.key)).not.toContain(
            "hs:guest1:signin"
        );
    });

    it("runs the Hotspot on the network's VLAN interface with the walled garden to Polaris", () => {
        const records = portalRecords(TARGET, "vlan20-guest1");
        expect(records.map((one) => one.menu)).toEqual([
            "/ip/hotspot/profile",
            "/ip/hotspot",
            "/ip/hotspot/walled-garden/ip"
        ]);
        expect(records[0]!.fields).toMatchObject({
            "hotspot-address": "10.99.20.1",
            "html-directory": "polaris-portal-guest1",
            "login-by": "http-pap",
            "use-radius": "no"
        });
        expect(records[1]!.fields).toMatchObject({
            interface: "vlan20-guest1",
            profile: "polaris-guest1",
            "address-pool": "none"
        });
        expect(records[2]!.fields).toMatchObject({
            action: "accept",
            "dst-address": "10.99.20.2",
            "dst-port": "80",
            protocol: "tcp",
            server: "polaris-guest1"
        });
    });

    it("names the page directory under flash/ on a router that keeps its files there", () => {
        expect(portalRecords(TARGET, "v", "flash/")[0]!.fields["html-directory"]).toBe(
            "flash/polaris-portal-guest1"
        );
        expect(portalFiles(ROUTER, TARGET, "flash/")[0]!.name).toMatch(
            /^flash\/polaris-portal-guest1\//
        );
    });

    it("is part of the network's desired state, keyed so it is found and removed again", () => {
        const state = desiredState(plan(), context);
        const keys = state.owned.filter((one) => one.menu.startsWith("/ip/hotspot"));
        expect(keys.map((one) => one.key)).toEqual(["hs:guest1", "hs:guest1", "hs:guest1"]);
        expect(state.menus).toEqual(
            expect.arrayContaining(["/ip/hotspot/profile", "/ip/hotspot", "/ip/hotspot/walled-garden/ip"])
        );
        // Referenced things go before the thing that references them.
        expect(state.menus.indexOf("/ip/hotspot/profile")).toBeLessThan(
            state.menus.indexOf("/ip/hotspot")
        );
    });

    it("leaves a router with no portal alone: no Hotspot menu is even read", () => {
        const state = desiredState(plan(null), context);
        expect(state.menus.some((menu) => menu.startsWith("/ip/hotspot"))).toBe(false);
        expect(state.owned.some((one) => one.menu.startsWith("/ip/hotspot"))).toBe(false);
    });

    it("adds the records to a router that has none, and removes them when the portal goes", () => {
        const adds = diff(desiredState(plan(), context), new Map());
        expect(adds.filter((op) => op.kind === "add" && op.menu === "/ip/hotspot")).toHaveLength(1);
        const current = new Map(
            adds
                .filter((op) => op.kind === "add" && op.menu.startsWith("/ip/hotspot"))
                .map((op, index) => [
                    op.menu,
                    [{ ".id": `*${index + 1}`, ...(op as { fields: Record<string, string> }).fields }]
                ])
        );
        const removing = diff(
            desiredState(plan(null), { ...context, portalMenus: true }),
            current
        );
        expect(
            removing.filter((op) => op.kind === "remove").map((op) => op.menu)
        ).toEqual(
            expect.arrayContaining(["/ip/hotspot", "/ip/hotspot/profile", "/ip/hotspot/walled-garden/ip"])
        );
        // The server goes before the profile it uses.
        const order = removing.filter((op) => op.kind === "remove").map((op) => op.menu);
        expect(order.indexOf("/ip/hotspot")).toBeLessThan(order.indexOf("/ip/hotspot/profile"));
    });

    it("changes nothing when the router already has them", () => {
        const first = diff(desiredState(plan(), context), new Map());
        const now = new Map<string, Record<string, string>[]>();
        first.forEach((op, index) => {
            if (op.kind !== "add") return;
            now.set(op.menu, [...(now.get(op.menu) ?? []), { ".id": `*${index}`, ...op.fields }]);
        });
        expect(diff(desiredState(plan(), context), now)).toEqual([]);
    });
});

describe("the login pages", () => {
    const files = portalFiles(ROUTER, TARGET);

    it("writes every page the Hotspot may ask for, under the network's directory", () => {
        expect(files.map((one) => one.name.replace("polaris-portal-guest1/", ""))).toEqual(
            expect.arrayContaining([
                "login.html",
                "rlogin.html",
                "redirect.html",
                "logout.html",
                "alogin.html",
                "status.html",
                "error.html"
            ])
        );
        expect(files.every((one) => one.name.startsWith("polaris-portal-guest1/"))).toBe(true);
    });

    it("sends the login page to Polaris on its address on the network, carrying the Hotspot variables", () => {
        const login = files.find((one) => one.name.endsWith("/login.html"))!.contents;
        expect(login).toContain(`http://10.99.20.2/guest-portal?r=${ROUTER}`);
        expect(login).toContain("n=guest1");
        expect(login).toContain("mac=$(mac)");
        expect(login).toContain("dst=$(link-orig-esc)");
        expect(login).toContain("$(if error)e=1$(endif)");
    });

    it("stays small enough for a file written over REST", () => {
        for (const file of files) expect(file.contents.length).toBeLessThan(1500);
    });
});

describe("the Hotspot user", () => {
    it("writes durations as RouterOS reads them", () => {
        expect(rosDuration(30)).toBe("30m");
        expect(rosDuration(90)).toBe("1h30m");
        expect(rosDuration(1440)).toBe("1d");
        expect(rosDuration(1500)).toBe("1d1h");
    });

    it("carries the voucher's limits, its server and a comment that says whose it is", () => {
        expect(
            hotspotUser({
                name: "ABCDEFGHJK",
                password: "",
                server: "polaris-guest1",
                limitMinutes: 120,
                limitMegabytes: 500,
                comment: "polaris-portal:v:1"
            })
        ).toEqual({
            name: "ABCDEFGHJK",
            password: "",
            server: "polaris-guest1",
            "limit-uptime": "2h",
            "limit-bytes-total": String(500 * 1024 * 1024),
            comment: "polaris-portal:v:1"
        });
    });

    it("leaves a limit out when there is none", () => {
        const user = hotspotUser({
            name: "g-1",
            password: "x",
            server: "s",
            limitMinutes: null,
            limitMegabytes: null,
            comment: "c"
        });
        expect(user).not.toHaveProperty("limit-uptime");
        expect(user).not.toHaveProperty("limit-bytes-total");
    });

    it("sends the browser to the Hotspot's own login with the credentials encoded", () => {
        const url = loginRedirect("10.99.20.1", { name: "g-1", password: "a&b c" }, "http://example.com/x?y=1");
        expect(url.startsWith("http://10.99.20.1/login?")).toBe(true);
        const query = new URL(url).searchParams;
        expect(query.get("username")).toBe("g-1");
        expect(query.get("password")).toBe("a&b c");
        expect(query.get("dst")).toBe("http://example.com/x?y=1");
        expect(new URL(loginRedirect("10.99.20.1", { name: "a", password: "" }, "")).searchParams.has("dst")).toBe(false);
    });
});

describe("sessions", () => {
    it("lists this Hotspot's sessions with the voucher or guest each belongs to", () => {
        const sessions = readSessions(
            [
                {
                    ".id": "*A",
                    server: "polaris-guest1",
                    user: "ABCDEFGHJK",
                    address: "10.99.20.50",
                    "mac-address": "AA:BB:CC:00:11:22",
                    uptime: "5m",
                    "bytes-in": "1000",
                    "bytes-out": "oops"
                },
                { ".id": "*B", server: "other", user: "x" }
            ],
            [{ name: "ABCDEFGHJK", comment: "polaris-portal:v:123" }, { name: "admin" }],
            "polaris-guest1"
        );
        expect(sessions).toEqual([
            {
                id: "*A",
                user: "ABCDEFGHJK",
                address: "10.99.20.50",
                mac: "AA:BB:CC:00:11:22",
                uptime: "5m",
                bytesIn: 1000,
                bytesOut: 0,
                owner: "v:123"
            }
        ]);
    });
});

describe("the edge route", () => {
    it("is a host-less path router with an explicit priority, private sources only", () => {
        const file = renderPortalRoute("http://web:3000");
        expect(file).toContain("Path(`/guest-portal`)");
        expect(file).toContain("priority: 100");
        expect(file).toContain("entryPoints: [web]");
        expect(file).toContain("ipAllowList");
        expect(file).toContain('path: "/api/router/portal"');
        expect(file).toContain('url: "http://web:3000"');
    });

    it("refuses an origin that could inject configuration", () => {
        expect(() => renderPortalRoute('http://x"\n  evil: true')).toThrow();
    });
});

describe("the guest page", () => {
    const base = {
        language: "en-US" as const,
        name: "Guests",
        config: { mode: "both" as const, access: "anyone" as const, terms: "No <b>parties</b>", sessionMinutes: 1440, retentionDays: 14 },
        ref: { r: ROUTER, n: "guest1" },
        mac: "",
        dst: "",
        problem: null
    };

    it("offers a code and a registration in both mode, and only one in the others", () => {
        const both = renderPortalPage(base);
        expect(both).toContain('name="code"');
        expect(both).toContain('name="contact"');
        const voucher = renderPortalPage({ ...base, config: { ...base.config, mode: "voucher" } });
        expect(voucher).toContain('name="code"');
        expect(voucher).not.toContain('name="contact"');
        const register = renderPortalPage({ ...base, config: { ...base.config, mode: "register" } });
        expect(register).not.toContain('name="code"');
        expect(register).toContain('name="accept"');
    });

    it("asks for no acceptance when there are no terms, and says how long details are kept", () => {
        const page = renderPortalPage({ ...base, config: { ...base.config, terms: "" } });
        expect(page).not.toContain('name="accept"');
        expect(page).toContain("14 days");
    });

    it("escapes the terms, the network name and what the guest typed", () => {
        const page = renderPortalPage({
            ...base,
            name: '<script>alert("x")</script>',
            dst: '"><img src=x>',
            typed: { name: '"><svg>', contact: "<i>" }
        });
        expect(page).not.toContain("<script>");
        expect(page).not.toContain("<img");
        expect(page).not.toContain("<svg>");
        expect(page).toContain("No &lt;b&gt;parties&lt;/b&gt;");
    });

    it("shows a problem, in the guest's language", () => {
        expect(renderPortalPage({ ...base, problem: "badCode" })).toContain("That code is not valid");
        const spanish = renderPortalPage({ ...base, language: "es-ES", problem: "badCode" });
        expect(spanish).toContain("Ese código no es válido");
        expect(spanish).toContain('lang="es"');
    });

    it("picks Spanish only when the browser prefers it", () => {
        expect(portalLanguage("es-MX,es;q=0.9,en;q=0.8")).toBe("es-ES");
        expect(portalLanguage("en-GB,es;q=0.5")).toBe("en-US");
        expect(portalLanguage(null)).toBe("en-US");
    });
});
