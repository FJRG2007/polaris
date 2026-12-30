// The Router app's recommendations: each check against RouterOS replies, what a
// fix writes and how it is undone, and telling about a finding once.

import { ROS_RESOURCE } from "./fixtures/replay";
import { statefulRouter } from "./fixtures/stateful-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = new Map<string, string>();
const notices: { userId: string; event: string; title: string }[] = [];

vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string | null) => {
        if (value === null) settings.delete(key);
        else settings.set(key, value);
    }
}));
vi.mock("@/lib/tls/managed-certificates", () => ({
    sealText: (value: string) => `sealed:${value}`,
    openText: (stored: string | null) => stored?.slice(7) ?? null
}));
vi.mock("@polaris/auth", () => ({ usersWithPermission: async () => ["admin-1"] }));
vi.mock("@/lib/notifications/dispatch", () => ({
    notify: async (notice: (typeof notices)[number]) => void notices.push(notice)
}));
vi.mock("@/lib/notifications/notice-words", () => ({
    wordsFor: async () => (key: string) => key
}));
vi.mock("@/lib/host-address", () => ({ getHostLanIp: async () => "192.0.2.2" }));
vi.mock("@/lib/router/equipment/inform/service", () => ({
    nativeView: async () => ({ devices: [] })
}));

const { fetchStatus, RouterOs } = await import("@/lib/router/equipment/routeros");
const { detectController, detectRouter } = await import("@/lib/router/recommendations/detect");
const { inputVerdict, interfaceLists } = await import("@/lib/router/recommendations/firewall");
const { fixOps } = await import("@/lib/router/recommendations/fixes");
const { diff, inverseScript } = await import("@/lib/router/equipment/reconcile");
const state = await import("@/lib/router/recommendations/state");
const service = await import("@/lib/router/recommendations/service");

type Facts = Parameters<typeof detectRouter>[0];

const NOW = Date.parse("2026-06-01T12:00:00+00:00");

/** The input chain of RouterOS's default configuration. */
const DEFAULT_FILTER: Record<string, string>[] = [
    {
        ".id": "*1",
        chain: "input",
        action: "accept",
        "connection-state": "established,related,untracked"
    },
    { ".id": "*2", chain: "input", action: "drop", "connection-state": "invalid" },
    { ".id": "*3", chain: "input", action: "accept", protocol: "icmp" },
    { ".id": "*4", chain: "input", action: "drop", "in-interface-list": "!LAN" }
];
const MEMBERS = [
    { list: "LAN", interface: "bridge" },
    { list: "WAN", interface: "ether1" }
];
const SERVICES = [
    { ".id": "*1", name: "winbox", port: "8291", disabled: "false" },
    { ".id": "*2", name: "ssh", port: "22", disabled: "false" },
    { ".id": "*3", name: "telnet", port: "23", disabled: "true" }
];

function facts(change: Partial<Facts> = {}): Facts {
    return {
        status: {
            wans: [{ interface: "ether1", status: "bound", gateway: null, address: null }],
            wanPorts: ["ether1"]
        } as unknown as Facts["status"],
        own: { name: "polaris", emptyPassword: false },
        resource: {
            "free-memory": "800",
            "total-memory": "1000",
            "free-hdd-space": "80",
            "total-hdd-space": "100"
        },
        update: { "installed-version": "7.16", "latest-version": "7.16" },
        board: { routerboard: "true", "current-firmware": "7.16", "upgrade-firmware": "7.16" },
        users: [{ ".id": "*1", name: "polaris", group: "full" }],
        services: SERVICES,
        filter: DEFAULT_FILTER,
        members: MEMBERS,
        nat: [],
        dns: { "allow-remote-requests": "true" },
        upnp: { enabled: "false" },
        proxy: { enabled: "false" },
        socks: { enabled: "false" },
        ntp: { enabled: "true", servers: "pool.ntp.org" },
        clock: { date: "2026-06-01", time: "12:00:00", "gmt-offset": "+00:00" },
        files: [{ name: "polaris-preapply-1.backup" }],
        wifi: [],
        wifiSecurity: [],
        wireless: [],
        wirelessProfiles: [],
        readAt: NOW,
        ...change
    };
}

const codes = (change: Partial<Facts>) => detectRouter(facts(change)).map((one) => one.code);

describe("the input chain", () => {
    const lists = interfaceLists(MEMBERS);
    const probe = { protocol: "tcp", port: 8291, wan: "ether1" } as const;

    it("is blocked by the default configuration and open without it", () => {
        expect(inputVerdict(DEFAULT_FILTER, probe, lists)).toBe("blocked");
        expect(inputVerdict([], probe, lists)).toBe("open");
    });

    it("does not guess about matchers it cannot judge", () => {
        const accept = {
            chain: "input",
            action: "accept",
            "src-address-list": "trusted",
            protocol: "tcp"
        };
        expect(inputVerdict([accept, ...DEFAULT_FILTER], probe, lists)).toBe("unknown");
        const drop = { chain: "input", action: "drop", "src-address-list": "blocked" };
        expect(inputVerdict([drop], probe, lists)).toBe("open");
    });
});

describe("router checks", () => {
    it("say nothing about a router set up well", () => {
        expect(codes({})).toEqual([]);
    });

    it("find management and DNS open to the internet", () => {
        const found = detectRouter(facts({ filter: [] }));
        expect(found.map((one) => one.code)).toEqual(["wanManagement", "wanDns", "noInputFirewall"]);
        expect(found[0]).toMatchObject({ names: ["ssh", "winbox"], severity: "high" });
    });

    it("leave a service limited to private addresses alone", () => {
        const limited = SERVICES.map((one) => ({ ...one, address: "192.168.0.0/16" }));
        expect(codes({ filter: [], services: limited, dns: {} })).toEqual(["noInputFirewall"]);
    });

    it("conclude nothing from a firewall that could not be read", () => {
        expect(codes({ filter: null })).toEqual([]);
    });

    it.each([
        ["noPassword", { own: { name: "admin", emptyPassword: true } }],
        ["defaultAdmin", { users: [{ ".id": "*1", name: "admin", group: "full" }] }],
        ["openProxy", { socks: { enabled: "true" } }],
        ["upnp", { upnp: { enabled: "true" } }],
        ["routerosUpdate", { update: { "installed-version": "7.16", "latest-version": "7.18" } }],
        [
            "firmwareUpdate",
            {
                board: {
                    routerboard: "true",
                    "current-firmware": "7.15",
                    "upgrade-firmware": "7.16"
                }
            }
        ],
        ["ntpOff", { ntp: { enabled: "false" } }],
        ["clockWrong", { clock: { date: "2026-06-01", time: "11:00:00", "gmt-offset": "+00:00" } }],
        ["diskFull", { resource: { "free-hdd-space": "2", "total-hdd-space": "100" } }],
        ["memoryFull", { resource: { "free-memory": "2", "total-memory": "100" } }],
        ["noBackup", { files: [{ name: "flash" }] }],
        ["filterPaused", { nat: [{ comment: "polaris:dns-filter:lan:udp", disabled: "true" }] }],
        [
            "cleartextServices",
            { services: [{ ".id": "*3", name: "telnet", port: "23", disabled: "false" }] }
        ],
        [
            "weakWifi",
            {
                wireless: [{ ssid: "Old", "security-profile": "default" }],
                wirelessProfiles: [{ name: "default", mode: "none" }]
            }
        ],
        [
            "lineDown",
            {
                status: {
                    wanPorts: ["ether1", "ether2"],
                    wans: [
                        { interface: "ether1", status: "bound" },
                        { interface: "ether2", status: "searching..." }
                    ]
                } as unknown as Facts["status"]
            }
        ]
    ] as const)("finds %s", (code, change) => {
        expect(codes(change as unknown as Partial<Facts>)).toContain(code);
    });

    it("finds a controller's open and WPA1 networks", () => {
        const wlan = (name: string, security: string, wpaMode: string) =>
            ({ name, security, wpaMode, enabled: true }) as never;
        const [found] = detectController({
            wlans: [
                wlan("Open", "open", ""),
                wlan("Old", "wpapsk", "wpa1"),
                wlan("Fine", "wpapsk", "wpa2")
            ]
        } as never);
        expect(found).toMatchObject({ code: "weakWifi", names: ["Open", "Old"], place: null });
    });
});

describe("fixes", () => {
    it("block the exposed ports from the internet side only, ahead of every rule", () => {
        const open = [{ ".id": "*9", chain: "input", action: "accept" }];
        const [op, ...rest] = fixOps("wanManagement", facts({ filter: open }));
        expect(rest).toEqual([]);
        expect(op).toMatchObject({
            kind: "add",
            placeBefore: "*9",
            fields: {
                chain: "input",
                action: "drop",
                "dst-port": "22,8291",
                "in-interface-list": "WAN"
            }
        });
        expect(inverseScript([op!])).toContain("/ip firewall filter remove");
    });

    it("are left standing by a network or internet plan", () => {
        const rule = { ".id": "*9", chain: "input", comment: "polaris:rec-mgmt-tcp-22-WAN" };
        const desired = {
            menus: ["/ip/firewall/filter"],
            owned: [],
            foreign: [],
            ordered: [],
            writable: {}
        };
        expect(diff(desired, new Map([["/ip/firewall/filter", [rule]]]))).toEqual([]);
    });

    it("never turn off the account Polaris signs in with", () => {
        expect(fixOps("defaultAdmin", facts({ own: { name: "admin", emptyPassword: false } }))).toEqual(
            []
        );
    });
});

describe("telling about a finding", () => {
    const found = detectRouter(facts({ filter: [] }));

    it("tells high ones once, and again only after they were long gone", () => {
        const first = state.afterScan(state.EMPTY_STATE, found, NOW);
        expect(first.news.map((one) => one.code)).toContain("wanDns");
        const second = state.afterScan(first.next, found, NOW + 1000);
        expect(second.news).toEqual([]);
        const gone = state.afterScan(second.next, [], NOW + 2000);
        expect(state.afterScan(gone.next, found, NOW + 3000).news).toEqual([]);
        const later = NOW + state.FORGET_TOLD_MS + 5000;
        expect(state.afterScan(gone.next, found, later).news.length).toBe(found.length);
    });

    it("keeps quiet about one put off, and drops the snooze when it ends", () => {
        const off = { ...state.EMPTY_STATE, dismissed: { wanDns: NOW + 100, noInputFirewall: null } };
        const scanned = state.afterScan(off, found, NOW);
        expect(scanned.news.map((one) => one.code)).toEqual([found[0]!.code]);
        expect(state.hidden(scanned.next, "wanDns", NOW + 200)).toBe(false);
        expect(state.hidden(scanned.next, "noInputFirewall", NOW + 10 ** 12)).toBe(true);
    });
});

describe("scanning a router", () => {
    const ID = "00000000-0000-4000-8000-000000000001";
    const router = () =>
        statefulRouter({
            "/system/resource": [ROS_RESOURCE],
            "/ip/firewall/filter": [],
            "/ip/service": [{ ".id": "*1", name: "winbox", port: "8291", disabled: "false" }],
            "/interface/list/member": [{ ".id": "*1", list: "WAN", interface: "ether1" }],
            "/ip/dhcp-client": [{ ".id": "*1", interface: "ether1", status: "bound" }]
        });

    beforeEach(() => {
        notices.length = 0;
        settings.clear();
        settings.set(
            "router.equipment",
            JSON.stringify([
                {
                    id: ID,
                    kind: "routeros",
                    name: "Office",
                    host: "192.0.2.1",
                    port: 443,
                    scheme: "https",
                    username: "polaris",
                    sealedPassword: "sealed:x",
                    fingerprint: null,
                    site: "default",
                    unifiOs: false,
                    addedAt: "2026-01-01T00:00:00.000Z"
                }
            ])
        );
    });

    it("keeps what it found, notifies once, and waits its turn", async () => {
        const fake = router();
        expect((await fetchStatus(new RouterOs({ base: "https://192.0.2.1", username: "a", password: "b" }, fake))).wans.length).toBeGreaterThan(0);
        expect(await service.scanDueRouters(NOW, fake)).toBe(1);
        expect(await service.scanDueRouters(NOW + 60_000, fake)).toBe(0);
        expect(await service.scanDueRouters(NOW + service.SCAN_EVERY_MS, fake)).toBe(1);
        expect(notices).toHaveLength(1);
        expect(notices[0]).toMatchObject({ event: "network.routerRecommendation" });

        const [listed] = await service.listRecommendations(NOW);
        const item = listed!.items.find((one) => one.code === "wanManagement")!;
        await service.dismiss({ routerId: ID, id: item.id, days: 7 }, NOW);
        const [after] = await service.listRecommendations(NOW);
        expect(after!.dismissed.map((one) => one.id)).toEqual([item.id]);
        await service.dismiss({ routerId: ID, id: item.id, days: 0 }, NOW);
        expect((await service.listRecommendations(NOW))[0]!.dismissed).toEqual([]);
    });

    it("applies a fix under the router's own undo", async () => {
        const fake = router();
        await service.applyFix({ routerId: ID, code: "wanManagement" }, fake);
        expect(fake.menus.get("/ip/firewall/filter")).toMatchObject([
            { action: "drop", "dst-port": "8291", "in-interface-list": "WAN" }
        ]);
        const sent = fake.sent.map((one) => `${one.method} ${one.url.replace(/^.*\/rest/, "")}`);
        expect(sent.indexOf("POST /execute")).toBeLessThan(sent.indexOf("PUT /ip/firewall/filter"));
        expect(sent).toContain("DELETE /system/script/job/*5F");
        const [listed] = await service.listRecommendations();
        expect(listed!.items.map((one) => one.code)).not.toContain("wanManagement");
    });
});
