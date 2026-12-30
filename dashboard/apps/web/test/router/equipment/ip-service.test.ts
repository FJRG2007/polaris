/**
 * The writes the DNS, UPnP and Connections panels make on a RouterOS router,
 * against recorded replies: what is refused before anything is sent, the order
 * certificate authorities are replaced in, and when a whole table is read again.
 * Addresses are the documentation ranges.
 */

import * as fx from "./fixtures/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TransportRequest } from "@/lib/router/equipment/transport";

const settings = new Map<string, string>();
const ROUTER_ID = "0b6f1c0e-5a3d-4c1e-9d7a-2f4b8c6d1e91";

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
vi.mock("@/lib/router/equipment/clients/service", () => ({
    readClients: async () => null
}));

const service = await import("@/lib/router/equipment/service");
const ip = await import("@/lib/router/equipment/ros-ip-service");
const dns = await import("@/lib/router/equipment/ros-dns");
const { rootCertificates } = await import("node:tls");
const { X509Certificate } = await import("node:crypto");

const FORCED = [
    {
        ".id": "*F1",
        chain: "dstnat",
        action: "dst-nat",
        protocol: "udp",
        "dst-port": "53",
        "src-address": "192.0.2.0/24",
        "dst-address": "!192.0.2.1",
        "to-addresses": "192.0.2.1",
        "to-ports": "53",
        comment: "polaris:dns-force:office:udp",
        disabled: "false"
    }
];

const SETTINGS = {
    routerId: ROUTER_ID,
    servers: [],
    allowRemote: true,
    cacheKiB: 2048,
    cacheMaxTtl: 86_400,
    doh: { provider: "off" }
};

const isWrite = (one: TransportRequest) => one.method !== "GET";
const path = (one: TransportRequest) => one.url.split("/rest")[1]!.split("?")[0]!;
const writes = (sent: TransportRequest[]) =>
    sent.filter(isWrite).map((one) => `${one.method} ${path(one)}`);

beforeEach(() => {
    settings.clear();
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
});

describe("DNS settings", () => {
    it("refuses to stop answering devices while their DNS is forced through the router", async () => {
        const transport = fx.replay(
            fx.on("GET", "/rest/ip/firewall/nat", { body: FORCED }),
            fx.on("POST", "/rest/ip/dns/set", { body: {} })
        );
        await expect(
            ip.saveDnsSettings({ ...SETTINGS, allowRemote: false }, transport)
        ).rejects.toMatchObject({ code: "forcedNeedsRemote" });
        expect(writes(transport.sent)).toEqual([]);
    });

    it("turns remote requests off when nothing is forced", async () => {
        const transport = fx.replay(
            fx.on("GET", "/rest/ip/firewall/nat", { body: [] }),
            fx.on("POST", "/rest/ip/dns/set", { body: {} })
        );
        await ip.saveDnsSettings({ ...SETTINGS, allowRemote: false }, transport);
        expect(writes(transport.sent)).toEqual(["POST /ip/dns/set"]);
    });

    const doh = { ...SETTINGS, doh: { provider: "quad9" } };
    const trusted = fx.on("GET", "/rest/certificate", {
        body: [{ ".id": "*C", trusted: "true", "private-key": "false" }]
    });

    it("lets DNS over HTTPS find its server through the internet line's own servers", async () => {
        const transport = fx.replay(
            trusted,
            fx.on("GET", "/rest/ip/dns", { body: { "dynamic-servers": "198.51.100.53" } }),
            fx.on("POST", "/rest/ip/dns/set", { body: {} })
        );
        await ip.saveDnsSettings(doh, transport);
        expect(writes(transport.sent)).toEqual(["POST /ip/dns/set"]);
    });

    it("refuses DNS over HTTPS with no server at all to find it through", async () => {
        const transport = fx.replay(
            trusted,
            fx.on("GET", "/rest/ip/dns", { body: { "dynamic-servers": "" } })
        );
        await expect(ip.saveDnsSettings(doh, transport)).rejects.toMatchObject({
            code: "noServers"
        });
        expect(writes(transport.sent)).toEqual([]);
    });

    it("refuses DNS over HTTPS while the router trusts no authority", async () => {
        const transport = fx.replay(
            fx.on("GET", "/rest/certificate", { body: [] }),
            fx.on("GET", "/rest/ip/dns", { body: { servers: "9.9.9.9" } })
        );
        await expect(
            ip.saveDnsSettings({ ...doh, servers: ["9.9.9.9"] }, transport)
        ).rejects.toMatchObject({ code: "noCertificates" });
        expect(writes(transport.sent)).toEqual([]);
    });
});

describe("forcing DNS", () => {
    it("turns remote requests on before devices are sent to the router", async () => {
        settings.set(
            service.planKey(ROUTER_ID),
            JSON.stringify({
                bridge: "bridge",
                trunkPorts: [],
                networks: [
                    {
                        id: "office",
                        name: "Office",
                        cidr: "192.0.2.0/24",
                        gateway: "192.0.2.1",
                        vlan: 1
                    }
                ]
            })
        );
        const transport = fx.replay(
            fx.on("GET", "/rest/ip/firewall/nat", { body: [] }),
            fx.on("GET", "/rest/ip/dhcp-server/network", {
                body: [{ ".id": "*1", address: "192.0.2.0/24", gateway: "192.0.2.1" }]
            }),
            fx.on("GET", "/rest/ip/dns", { body: { "allow-remote-requests": "false" } }),
            fx.on("POST", "/rest/ip/dns/set", { body: {} }),
            fx.on("PUT", "/rest/ip/firewall/nat", { body: {} })
        );
        await ip.setForceDns({ routerId: ROUTER_ID, enabled: true }, transport);
        const sent = writes(transport.sent);
        expect(sent[0]).toBe("POST /ip/dns/set");
        expect(sent.slice(1)).toEqual(["PUT /ip/firewall/nat", "PUT /ip/firewall/nat"]);
    });
});

describe("forcing the filter", () => {
    const office = { id: "192-0-2-0-24", name: "Office", cidr: "192.0.2.0/24", gateway: "192.0.2.1" };
    const guests = {
        id: "198-51-100-0-24",
        name: "Guests",
        cidr: "198.51.100.0/24",
        gateway: "198.51.100.1"
    };
    const answers = (address: string | null) => async () => address;
    const marked = (rules: Record<string, string>[]) =>
        rules.map((rule, at) => ({ ...rule, ".id": `*${at + 1}` }));

    /** A router already filtering `networks` through 192.0.2.9. */
    function router(
        networks = [office, guests],
        failWatch = false,
        version = "7.16.2 (stable)",
        ...extra: Parameters<typeof fx.replay>
    ) {
        const held = dns.filterRules(networks, "192.0.2.9");
        return fx.replay(
            ...extra,
            fx.on("GET", "/rest/ip/dhcp-server/network", {
                body: [office, guests].map((one, at) => ({
                    ".id": `*${at + 1}`,
                    address: one.cidr,
                    gateway: one.gateway
                }))
            }),
            fx.on("GET", "/rest/system/resource", { body: { version } }),
            fx.on("GET", "/rest/ip/dns", { body: { "allow-remote-requests": "true" } }),
            fx.on("GET", "/rest/ip/firewall/nat", { body: marked(held.nat) }),
            fx.on("GET", "/rest/ip/firewall/filter", { body: marked(held.filter) }),
            fx.on("GET", "/rest/tool/netwatch", { body: marked(held.watch) }),
            (request) => {
                if (request.method === "GET") return undefined;
                if (failWatch && path(request) === "/tool/netwatch")
                    return { status: 400, body: { detail: "no" } };
                return { body: {} };
            }
        );
    }

    const force = (networkIds: string[]) => ({
        routerId: ROUTER_ID,
        enabled: true,
        target: "filter",
        networkIds
    });

    it("rewrites rules from before the fallback once, and nothing after", async () => {
        const current = router([office]);
        expect(await ip.refreshFilterRules(ROUTER_ID, current, answers("192.0.2.9"))).toBe(false);
        expect(writes(current.sent)).toEqual([]);

        const held = dns.filterRules([office], "192.0.2.9");
        const earlier = router(
            [office],
            false,
            undefined,
            fx.on("GET", "/rest/tool/netwatch", {
                body: marked(held.watch.map((one) => ({ ...one, "down-script": "old" })))
            })
        );
        expect(await ip.refreshFilterRules(ROUTER_ID, earlier, answers("192.0.2.9"))).toBe(true);
        const sent = writes(earlier.sent);
        expect(sent).toContain("PUT /tool/netwatch");
        expect(sent.indexOf("PUT /tool/netwatch")).toBeLessThan(
            sent.indexOf("DELETE /tool/netwatch/*1")
        );
    });

    it("puts a public resolver behind a router whose only upstream is the filter", async () => {
        const transport = router(
            [office],
            false,
            undefined,
            fx.on("GET", "/rest/ip/dns", {
                body: { "allow-remote-requests": "true", servers: "192.0.2.9" }
            })
        );
        await ip.setForceDns(force([office.id]), transport, answers("192.0.2.9"));
        const set = transport.sent.find((one) => path(one) === "/ip/dns/set");
        expect(JSON.parse(set!.body!).servers).toMatch(/^192\.0\.2\.9,./);
    });

    it("keeps the old watch when the new one cannot be written", async () => {
        const transport = router([office], true);
        await expect(
            ip.setForceDns(force([office.id]), transport, answers("192.0.2.10"))
        ).rejects.toThrow();
        expect(writes(transport.sent).filter((one) => one.startsWith("DELETE /tool"))).toEqual([]);
    });

    it("adds a new watch before removing the old one, after a moved filter's rules", async () => {
        const transport = router([office]);
        await ip.setForceDns(force([office.id]), transport, answers("192.0.2.10"));
        const sent = writes(transport.sent);
        const added = sent.indexOf("PUT /tool/netwatch");
        expect(added).toBeGreaterThan(0);
        expect(added).toBeLessThan(sent.indexOf("DELETE /tool/netwatch/*1"));
        expect(sent.slice(0, added).every((one) => one.startsWith("DELETE /ip/firewall"))).toBe(
            true
        );
    });

    it("takes a network out while the filter is silent, leaving the rest off", async () => {
        const transport = router();
        await ip.setForceDns(force([office.id]), transport, answers(null));
        const added = transport.sent.filter(
            (one) => one.method === "PUT" && path(one).startsWith("/ip/firewall")
        );
        expect(added.length).toBeGreaterThan(0);
        for (const one of added) expect(JSON.parse(one.body!).disabled).toBe("yes");
    });

    it("refuses a router too old to watch the filter, and takes its rules off", async () => {
        const transport = router([office], false, "7.15.3 (stable)");
        await expect(
            ip.setForceDns(force([office.id, guests.id]), transport, answers("192.0.2.9"))
        ).rejects.toMatchObject({ code: "filterNeedsUpdate" });
        const sent = writes(transport.sent);
        expect(sent.length).toBeGreaterThan(0);
        expect(sent.every((one) => one.startsWith("DELETE"))).toBe(true);
        expect(sent.at(-1)).toContain("/tool/netwatch");
    });

    it("turns it off on a router too old to watch the filter", async () => {
        const transport = router([office], false, "7.15.3 (stable)");
        await ip.setForceDns({ ...force([]), enabled: false }, transport, answers(null));
        expect(writes(transport.sent).some((one) => one.startsWith("DELETE /tool"))).toBe(true);
    });

    it("withdraws rules an older router already has when its DNS is read", async () => {
        const transport = router(
            [office],
            false,
            "7.12.1 (stable)",
            fx.on("GET", "/rest/ip/dns/static", { body: [] })
        );
        const view = await ip.readDns(ROUTER_ID, transport, answers("192.0.2.9"));
        expect(view.force.filterSupported).toBe(false);
        expect(view.force.networks.some((one) => one.filtered)).toBe(false);
        expect(writes(transport.sent).some((one) => one.startsWith("DELETE /tool"))).toBe(true);
    });

    it("still refuses to add a network while the filter is silent", async () => {
        const transport = router([office]);
        await expect(
            ip.setForceDns(force([office.id, guests.id]), transport, answers(null))
        ).rejects.toMatchObject({ code: "filterOff" });
        expect(writes(transport.sent)).toEqual([]);
    });
});

describe("certificate authorities", () => {
    const fingerprintOf = (pem: string) =>
        dns.fingerprintKey(new X509Certificate(pem).fingerprint256);
    const roots = dns.splitPem(rootCertificates.join("\n"));

    function router(held: Record<string, string>[], importAnswer: () => fx.Recorded) {
        let afterImport = false;
        return fx.replay(
            (request) => {
                if (request.method !== "GET" || !request.url.includes("/rest/certificate"))
                    return undefined;
                return request.url.includes("fingerprint")
                    ? { body: held }
                    : { body: afterImport ? [{ ".id": "*B4", trusted: "true" }] : [] };
            },
            fx.on("GET", "/rest/file", { body: [{ ".id": "*A1", name: "polaris-ca-old-1.pem" }] }),
            fx.on("PUT", "/rest/file", { body: { ".id": "*A2" } }),
            fx.on("DELETE", "/rest/file/*A2", { body: {} }),
            fx.on("DELETE", "/rest/file/*A1", { body: {} }),
            (request) => {
                if (request.method !== "POST" || !request.url.endsWith("/certificate/import"))
                    return undefined;
                afterImport = true;
                return importAnswer();
            },
            fx.on("DELETE", "/rest/certificate/*B1", { body: {} })
        );
    }

    it("imports what is missing first and removes a retired one only once the new set is trusted", async () => {
        const transport = router(
            [
                {
                    ".id": "*B2",
                    name: "polaris-ca-old-1.pem_0",
                    fingerprint: fingerprintOf(roots[0]!)
                },
                { ".id": "*B1", name: "polaris-ca-old-1.pem_1", fingerprint: "00ff" },
                { ".id": "*B3", name: "my-own-ca", fingerprint: "11ee" }
            ],
            () => ({ body: {} })
        );
        await ip.installAuthorities(ROUTER_ID, transport);
        const sent = writes(transport.sent);
        const imports = sent.filter((one) => one === "POST /certificate/import");
        expect(imports).toHaveLength(dns.chunkPems(roots.slice(1)).length);
        expect(sent.at(-1)).toBe("DELETE /certificate/*B1");
        expect(sent.filter((one) => one.startsWith("DELETE /certificate"))).toEqual([
            "DELETE /certificate/*B1"
        ]);
        const uploaded = transport.sent
            .filter((one) => one.method === "PUT")
            .map((one) => JSON.parse(one.body ?? "{}") as { contents: string });
        expect(uploaded.some((one) => one.contents.includes(roots[0]!.trim()))).toBe(false);
    });

    it("leaves the earlier set in place when an import fails", async () => {
        const transport = router(
            [{ ".id": "*B1", name: "polaris-ca-old-1.pem_0", fingerprint: "00ff" }],
            () => ({ status: 400, body: { error: 400, message: "failure" } })
        );
        await expect(ip.installAuthorities(ROUTER_ID, transport)).rejects.toBeDefined();
        expect(writes(transport.sent).some((one) => one.startsWith("DELETE /certificate"))).toBe(
            false
        );
    });
});

describe("static entries", () => {
    const ENTRIES = [
        { ".id": "*1", name: "nas.example.test", type: "A", address: "192.0.2.10" },
        { ".id": "*2", name: "dyn.example.test", address: "192.0.2.11", dynamic: "true" }
    ];
    const entry = (patch: object = {}) => ({
        routerId: ROUTER_ID,
        type: "A",
        name: "NAS.example.test",
        address: "192.0.2.10",
        ...patch
    });
    const routerWith = () =>
        fx.replay(
            fx.on("GET", "/rest/ip/dns/static", { body: ENTRIES }),
            fx.on("PUT", "/rest/ip/dns/static", { body: {} }),
            fx.on("PATCH", "/rest/ip/dns/static/*1", { body: {} }),
            fx.on("DELETE", "/rest/ip/dns/static/*1", { body: {} })
        );

    it("refuses a repeat of an entry the router has, and adds a second answer for one name", async () => {
        const transport = routerWith();
        await expect(ip.saveStaticEntry(entry(), null, transport)).rejects.toMatchObject({
            code: "listed"
        });
        await ip.saveStaticEntry(entry({ address: "192.0.2.12" }), null, transport);
        expect(writes(transport.sent)).toEqual(["PUT /ip/dns/static"]);
    });

    it("lets an entry be saved as it is, and refuses to change one the router manages", async () => {
        const transport = routerWith();
        await ip.saveStaticEntry(entry({ comment: "rack" }), "*1", transport);
        await expect(ip.saveStaticEntry(entry(), "*2", transport)).rejects.toMatchObject({
            code: "notEditable"
        });
        await expect(ip.removeStaticEntry(ROUTER_ID, "*2", transport)).rejects.toMatchObject({
            code: "notEditable"
        });
        await ip.removeStaticEntry(ROUTER_ID, "*1", transport);
        expect(writes(transport.sent)).toEqual([
            "PATCH /ip/dns/static/*1",
            "DELETE /ip/dns/static/*1"
        ]);
    });
});

describe("connections", () => {
    const TABLE = [
        {
            ".id": "*1",
            protocol: "tcp",
            "src-address": "192.0.2.20:5000",
            "dst-address": "198.51.100.5:443",
            "orig-bytes": "10",
            "repl-bytes": "10"
        },
        {
            ".id": "*2",
            protocol: "udp",
            "src-address": "192.0.2.21:5353",
            "dst-address": "192.0.2.1:53",
            "orig-bytes": "5",
            "repl-bytes": "5"
        }
    ];
    const reads = (sent: TransportRequest[]) =>
        sent.filter((one) => one.method === "GET" && one.url.includes("/firewall/connection"))
            .length;

    it("counts every protocol while one is filtered, and pages from one read", async () => {
        const transport = fx.replay(
            fx.on("GET", "/rest/ip/firewall/connection", { body: TABLE }),
            fx.on("DELETE", "/rest/ip/firewall/connection/*1", { body: {} })
        );
        const query = { routerId: ROUTER_ID, fresh: true };
        const first = await ip.readConnections({ ...query, protocol: "tcp" }, transport);
        expect(first.totals).toMatchObject({ all: 2, tcp: 1, udp: 1 });
        expect(first.rows.map((one) => one.id)).toEqual(["*1"]);
        const url = transport.sent.find((one) => one.url.includes("/firewall/connection"))!.url;
        expect(url).not.toContain("protocol=");
        await ip.readConnections({ routerId: ROUTER_ID, protocol: "udp" }, transport);
        expect(reads(transport.sent)).toBe(1);
        await ip.killConnection({ routerId: ROUTER_ID, id: "*1" }, transport);
        await ip.readConnections({ routerId: ROUTER_ID }, transport);
        expect(reads(transport.sent)).toBe(2);
        await ip.readConnections(query, transport);
        expect(reads(transport.sent)).toBe(3);
    });
});

describe("handing the filter out", () => {
    const served = (dnsServer?: string) => ({
        ".id": "*1",
        address: "192.0.2.0/24",
        gateway: "192.0.2.1",
        ...(dnsServer ? { "dns-server": dnsServer } : {})
    });
    function router(dnsServer: string | undefined, nat: unknown[] = []) {
        return fx.replay(
            fx.on("GET", "/rest/ip/dhcp-server/network", { body: [served(dnsServer)] }),
            fx.on("GET", "/rest/system/resource", { body: { version: "7.16.2 (stable)" } }),
            fx.on("GET", "/rest/ip/dns", { body: { "allow-remote-requests": "true" } }),
            fx.on("GET", "/rest/ip/firewall/nat", { body: nat }),
            fx.on("GET", "/rest/ip/firewall/filter", { body: [] }),
            fx.on("GET", "/rest/tool/netwatch", { body: [] }),
            (request) => (request.method === "GET" ? undefined : { body: {} })
        );
    }
    const handed = (sent: TransportRequest[]) =>
        sent
            .filter((one) => isWrite(one) && path(one).startsWith("/ip/dhcp-server/network"))
            .map((one) => JSON.parse(one.body!)["dns-server"]);
    const input = { routerId: ROUTER_ID, target: "filter", networkIds: [] };

    it("gives the network the filter first, keeping the router behind it", async () => {
        const transport = router(undefined);
        await ip.setForceDns({ ...input, enabled: true }, transport, async () => "192.0.2.9");
        expect(handed(transport.sent)).toEqual(["192.0.2.9,192.0.2.1"]);
    });

    it("takes it back when the filter is turned off", async () => {
        const nat = dns
            .filterRules(
                dns.lanNetworks([], [served()]),
                "192.0.2.9"
            )
            .nat.map((rule, at) => ({ ".id": `*${at + 1}`, ...rule }));
        const transport = router("192.0.2.9,192.0.2.1", nat);
        await ip.setForceDns({ ...input, enabled: false }, transport, async () => null);
        expect(handed(transport.sent)).toEqual(["192.0.2.1"]);
    });
});
