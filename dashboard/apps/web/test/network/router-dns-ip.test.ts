/**
 * A RouterOS router's DNS, IP Cloud, UPnP and connection table: what its replies
 * say, what a person's input becomes, and the rules that force DNS through it.
 */

import { describe, expect, it } from "vitest";
import * as dns from "@/lib/router/equipment/ros-dns";
import * as net from "@/lib/router/equipment/ros-internet";

const ROUTER = "11111111-1111-4111-8111-111111111111";
const OFFICE = { id: "office", name: "Office-Router", cidr: "10.0.0.0/24", gateway: "10.0.0.1" };
const GUEST = { id: "guest", name: "Guest", cidr: "10.0.1.0/24", gateway: "10.0.1.1" };

describe("DNS settings", () => {
    it("reads what RouterOS prints", () => {
        const settings = dns.readDnsSettings({
            servers: "9.9.9.9,10.0.0.53",
            "dynamic-servers": "10.0.0.254",
            "allow-remote-requests": "true",
            "cache-size": "2048KiB",
            "cache-used": "63KiB",
            "cache-max-ttl": "1w",
            "use-doh-server": "https://dns.quad9.net/dns-query",
            "verify-doh-cert": "true"
        });
        expect(settings).toEqual({
            servers: ["9.9.9.9", "10.0.0.53"],
            dynamicServers: ["10.0.0.254"],
            allowRemote: true,
            cacheKiB: 2048,
            cacheUsedKiB: 63,
            cacheMaxTtl: 604_800,
            doh: { provider: "quad9" },
            verifyDoh: true
        });
    });

    it("keeps a server it does not know as a custom one", () => {
        expect(dns.dohChoiceOf("https://dns.example.test/q")).toEqual({
            provider: "custom",
            url: "https://dns.example.test/q"
        });
        expect(dns.dohChoiceOf("")).toEqual({ provider: "off" });
    });

    const input = {
        routerId: ROUTER,
        servers: ["9.9.9.9"],
        allowRemote: true,
        cacheKiB: 4096,
        cacheMaxTtl: 86_400,
        doh: { provider: "cloudflare" }
    };

    it("always asks the router to check a DoH certificate", () => {
        const fields = dns.dnsSettingsFields(dns.dnsSettingsSchema.parse(input));
        expect(fields).toEqual({
            servers: "9.9.9.9",
            "allow-remote-requests": "yes",
            "cache-size": "4096KiB",
            "cache-max-ttl": "86400s",
            "use-doh-server": "https://cloudflare-dns.com/dns-query",
            "verify-doh-cert": "yes"
        });
    });

    it("refuses what the router would", () => {
        const bad = (patch: object) =>
            dns.dnsSettingsSchema.safeParse({ ...input, ...patch }).success;
        expect(bad({})).toBe(true);
        expect(bad({ servers: ["not-an-address"] })).toBe(false);
        expect(bad({ servers: ["2001:db8::53"] })).toBe(true);
        expect(bad({ servers: Array(9).fill("9.9.9.9") })).toBe(false);
        expect(bad({ cacheKiB: 100 })).toBe(false);
        expect(bad({ cacheMaxTtl: 604_801 })).toBe(false);
        expect(bad({ doh: { provider: "custom", url: "http://dns.example.test/q" } })).toBe(false);
        expect(
            bad({ doh: { provider: "custom", url: "https://user:pw@dns.example.test/q" } })
        ).toBe(false);
        expect(bad({ doh: { provider: "custom", url: "https://dns.example.test/q" } })).toBe(true);
    });

    it("finds a trusted authority, and never a private key", () => {
        expect(dns.hasTrustedAuthorities([])).toBe(false);
        expect(dns.hasTrustedAuthorities([{ trusted: "false" }])).toBe(false);
        expect(dns.hasTrustedAuthorities([{ trusted: "true", "private-key": "true" }])).toBe(false);
        expect(dns.hasTrustedAuthorities([{ trusted: "true", "private-key": "false" }])).toBe(true);
    });
});

describe("static entries", () => {
    it("reads A, AAAA and CNAME, and leaves other kinds read-only", () => {
        const entries = dns.readStaticEntries([
            { ".id": "*2", name: "nas.example.test", address: "10.0.0.20", ttl: "1d" },
            { ".id": "*3", name: "www.example.test", type: "CNAME", cname: "nas.example.test" },
            { ".id": "*4", name: "example.test", type: "MX", "mx-exchange": "mail.example.test" },
            { ".id": "*5", regexp: ".*\\.ads\\.test", address: "0.0.0.0" },
            { ".id": "*6", name: "dyn.example.test", address: "10.0.0.9", dynamic: "true" }
        ]);
        const byId = Object.fromEntries(entries.map((one) => [one.id, one]));
        expect(byId["*2"]).toMatchObject({
            type: "A",
            value: "10.0.0.20",
            ttl: 86_400,
            editable: true
        });
        expect(byId["*3"]).toMatchObject({
            type: "CNAME",
            value: "nas.example.test",
            editable: true
        });
        expect(byId["*4"]!.editable).toBe(false);
        expect(byId["*5"]).toMatchObject({ type: "regexp", editable: false });
        expect(byId["*6"]!.editable).toBe(false);
    });

    it("normalizes a name and builds the fields", () => {
        const parsed = dns.staticEntrySchema.parse({
            routerId: ROUTER,
            type: "A",
            name: "  NAS.Example.Test. ",
            address: "10.0.0.20"
        });
        expect(dns.staticFields(parsed)).toEqual({
            name: "nas.example.test",
            type: "A",
            ttl: "86400s",
            comment: "",
            address: "10.0.0.20"
        });
        const cname = dns.staticEntrySchema.parse({
            routerId: ROUTER,
            type: "CNAME",
            name: "www.example.test",
            cname: "nas.example.test",
            ttl: 300
        });
        expect(dns.staticFields(cname)).toMatchObject({ cname: "nas.example.test", ttl: "300s" });
        expect(dns.staticFields(cname)).not.toHaveProperty("address");
    });

    it("refuses a bad name, address or TTL", () => {
        const bad = (patch: object) =>
            dns.staticEntrySchema.safeParse({
                routerId: ROUTER,
                type: "A",
                name: "nas.example.test",
                address: "10.0.0.20",
                ...patch
            }).success;
        expect(bad({})).toBe(true);
        expect(bad({ name: "has space.test" })).toBe(false);
        expect(bad({ name: "" })).toBe(false);
        expect(bad({ name: `${"a".repeat(64)}.test` })).toBe(false);
        expect(bad({ address: "10.0.0.256" })).toBe(false);
        expect(bad({ address: "2001:db8::1" })).toBe(false);
        expect(bad({ ttl: 0 })).toBe(false);
        expect(bad({ ttl: 604_801 })).toBe(false);
        expect(
            dns.staticEntrySchema.safeParse({
                routerId: ROUTER,
                type: "AAAA",
                name: "nas.example.test",
                address: "2001:db8::1"
            }).success
        ).toBe(true);
    });
});

describe("the DNS cache", () => {
    const records = [
        { name: "b.example.test", type: "A", data: "10.0.0.2", ttl: "5m" },
        { name: "a.example.test", type: "A", data: "10.0.0.1", ttl: "1h" },
        { name: "other.test", type: "AAAA", data: "2001:db8::1", ttl: "30s" }
    ];

    it("sorts, searches names and answers, and counts", () => {
        const all = dns.pageCache(records, "");
        expect(all.rows.map((one) => one.name)).toEqual([
            "a.example.test",
            "b.example.test",
            "other.test"
        ]);
        expect(all.rows[0]!.ttl).toBe(3600);
        const found = dns.pageCache(records, "EXAMPLE");
        expect(found).toMatchObject({ matching: 2, total: 3 });
        expect(dns.pageCache(records, "2001:").rows).toHaveLength(1);
    });

    it("shows one page of a large cache", () => {
        const many = Array.from({ length: 500 }, (_, i) => ({
            name: `h${i}.test`,
            type: "A",
            data: "10.0.0.1"
        }));
        const page = dns.pageCache(many, "");
        expect(page.rows).toHaveLength(dns.CACHE_PAGE);
        expect(page.total).toBe(500);
    });
});

describe("forcing DNS through the router", () => {
    it("writes a udp and a tcp rule per network that spare the router's own address", () => {
        const rules = dns.forceRules([OFFICE]);
        expect(rules).toHaveLength(2);
        expect(rules[0]).toEqual({
            chain: "dstnat",
            action: "dst-nat",
            protocol: "udp",
            "dst-port": "53",
            "src-address": "10.0.0.0/24",
            "dst-address": "!10.0.0.1",
            "to-addresses": "10.0.0.1",
            "to-ports": "53",
            comment: "polaris:dns-force:office:udp"
        });
        expect(rules[1]).toMatchObject({
            protocol: "tcp",
            comment: "polaris:dns-force:office:tcp"
        });
    });

    it("reads which networks are forced, ignoring disabled rules and other rules", () => {
        expect(
            dns.forcedNetworkIds([
                { comment: "polaris:dns-force:office:udp" },
                { comment: "polaris:dns-force:office:tcp" },
                { comment: "polaris:dns-force:guest:udp", disabled: "true" },
                { comment: "polaris:forward:web" },
                {}
            ])
        ).toEqual(["office"]);
    });

    const stored = (wanted: Record<string, string>[]) =>
        wanted.map((rule, index) => ({ ".id": `*${index + 10}`, ...rule, disabled: "false" }));

    it("changes nothing when applied twice", () => {
        const wanted = dns.forceRules([OFFICE, GUEST]);
        expect(dns.planForce(stored(wanted), wanted)).toEqual({ add: [], remove: [] });
    });

    it("adds what is missing and removes what is no longer wanted, and nothing else", () => {
        const both = stored(dns.forceRules([OFFICE, GUEST]));
        const others = [{ ".id": "*99", comment: "port forward", chain: "dstnat" }];
        const now = dns.planForce([...others, ...both], dns.forceRules([OFFICE]));
        expect(now.add).toEqual([]);
        expect(now.remove.sort()).toEqual(["*12", "*13"]);
        const first = dns.planForce(others, dns.forceRules([OFFICE]));
        expect(first.add).toHaveLength(2);
        expect(first.remove).toEqual([]);
        expect(dns.planForce([...others, ...both], [])).toMatchObject({ add: [] });
        expect(dns.planForce([...others, ...both], []).remove).toHaveLength(4);
    });

    it("replaces a rule whose router address changed, and one that was disabled", () => {
        const moved = { ...OFFICE, gateway: "10.0.0.254" };
        const old = stored(dns.forceRules([OFFICE]));
        const changed = dns.planForce(old, dns.forceRules([moved]));
        expect(changed.add).toHaveLength(2);
        expect(changed.remove).toHaveLength(2);
        const off = old.map((rule) => ({ ...rule, disabled: "true" }));
        expect(dns.planForce(off, dns.forceRules([OFFICE])).add).toHaveLength(2);
    });

    it("takes the plan's networks, or else the DHCP servers'", () => {
        expect(
            dns.lanNetworks([OFFICE], [{ address: "10.9.9.0/24", gateway: "10.9.9.1" }])
        ).toEqual([OFFICE]);
        expect(
            dns.lanNetworks(
                [],
                [
                    { address: "10.0.2.0/24", gateway: "10.0.2.1" },
                    { address: "10.0.3.0/24" },
                    { address: "bad", gateway: "10.0.4.1" }
                ]
            )
        ).toEqual([
            { id: "10-0-2-0-24", name: "10.0.2.0/24", cidr: "10.0.2.0/24", gateway: "10.0.2.1" }
        ]);
    });

    it("accepts only well formed input", () => {
        expect(dns.forceSchema.safeParse({ routerId: ROUTER, enabled: true }).success).toBe(true);
        expect(
            dns.forceSchema.safeParse({ routerId: ROUTER, enabled: true, networkIds: ["A b"] })
                .success
        ).toBe(false);
        expect(dns.forceSchema.safeParse({ routerId: "nope", enabled: true }).success).toBe(false);
    });
});

describe("IP Cloud", () => {
    it("reads the name and address", () => {
        expect(
            net.readCloud({
                "ddns-enabled": "true",
                "dns-name": "abc123.sn.mynetname.net",
                "public-address": "203.0.113.7",
                status: "updated"
            })
        ).toEqual({
            enabled: true,
            name: "abc123.sn.mynetname.net",
            address: "203.0.113.7",
            address6: "",
            status: "updated"
        });
        expect(net.readCloud({}).enabled).toBe(false);
        expect(net.cloudFields(false)).toEqual({ "ddns-enabled": "no" });
    });
});

describe("UPnP", () => {
    it("needs both interfaces to be on, and two different ones", () => {
        const parse = (patch: object) =>
            net.upnpSchema.safeParse({
                routerId: ROUTER,
                enabled: true,
                internal: ["bridge"],
                external: "ether1",
                ...patch
            });
        expect(parse({}).success).toBe(true);
        expect(parse({ external: null }).success).toBe(false);
        expect(parse({ internal: [] }).success).toBe(false);
        expect(parse({ external: "bridge" }).success).toBe(false);
        expect(parse({ enabled: false, internal: [], external: null }).success).toBe(true);
    });

    it("reads the interfaces it works between", () => {
        expect(
            net.readUpnp({ enabled: "true" }, [
                { interface: "bridge", type: "internal" },
                { interface: "ether1", type: "external" },
                { interface: "old", type: "internal", disabled: "true" }
            ])
        ).toEqual({ enabled: true, internal: ["bridge"], external: "ether1" });
    });

    it("plans only the changes to its interface list", () => {
        const existing = [
            { ".id": "*1", interface: "bridge", type: "internal" },
            { ".id": "*2", interface: "ether2", type: "external" },
            { ".id": "*3", interface: "bridge", type: "internal" }
        ];
        const plan = net.planUpnpInterfaces(existing, ["bridge"], "ether1");
        expect(plan.remove.sort()).toEqual(["*2", "*3"]);
        expect(plan.add).toEqual([{ interface: "ether1", type: "external" }]);
        expect(net.planUpnpInterfaces(existing.slice(0, 1), ["bridge"], null)).toEqual({
            add: [],
            remove: []
        });
    });

    it("lists only mappings devices made, with the device's name", () => {
        const names = new Map([["10.0.0.20", "Office-Printer"]]);
        const mappings = net.readUpnpMappings(
            [
                {
                    ".id": "*A",
                    dynamic: "true",
                    chain: "dstnat",
                    action: "dst-nat",
                    protocol: "tcp",
                    "dst-port": "8080",
                    "to-addresses": "10.0.0.20",
                    "to-ports": "80",
                    comment: "upnp"
                },
                {
                    ".id": "*B",
                    dynamic: "false",
                    chain: "dstnat",
                    action: "dst-nat",
                    "to-addresses": "10.0.0.30"
                },
                {
                    ".id": "*C",
                    dynamic: "true",
                    chain: "dstnat",
                    action: "dst-nat",
                    comment: "Dummy rule"
                },
                { ".id": "*D", dynamic: "true", chain: "srcnat", action: "masquerade" }
            ],
            names
        );
        expect(mappings).toEqual([
            {
                id: "*A",
                protocol: "tcp",
                externalPort: "8080",
                clientIp: "10.0.0.20",
                clientPort: "80",
                clientName: "Office-Printer",
                description: "upnp"
            }
        ]);
    });

    it("offers enabled interfaces by name", () => {
        expect(
            net.interfaceChoices([
                { name: "ether2" },
                { name: "bridge" },
                { name: "ether9", disabled: "true" },
                {}
            ])
        ).toEqual(["bridge", "ether2"]);
    });
});

describe("connections", () => {
    const records = [
        {
            ".id": "*1",
            protocol: "tcp",
            "src-address": "10.0.0.20:50000",
            "dst-address": "198.51.100.5:443",
            "tcp-state": "established",
            timeout: "1d",
            "orig-bytes": "1000",
            "repl-bytes": "9000"
        },
        {
            ".id": "*2",
            protocol: "udp",
            "src-address": "10.0.0.21:5353",
            "dst-address": "10.0.0.1:53",
            timeout: "10s",
            "orig-bytes": "80",
            "repl-bytes": "120"
        },
        {
            ".id": "*3",
            protocol: "icmp",
            "src-address": "10.0.1.7",
            "dst-address": "198.51.100.9",
            "orig-bytes": "84",
            "repl-bytes": "84"
        },
        {
            ".id": "*4",
            protocol: "tcp",
            "src-address": "10.0.0.20:50001",
            "dst-address": "203.0.113.9:80",
            "orig-bytes": "10",
            "repl-bytes": "20"
        },
        { protocol: "tcp", "src-address": "10.0.0.99:1", "dst-address": "10.0.0.2:1" }
    ];
    const names = new Map([["10.0.0.20", "Office-Laptop"]]);
    const query = (patch: object = {}) =>
        net.connectionQuerySchema.parse({ routerId: ROUTER, ...patch });

    it("splits addresses with and without a port", () => {
        expect(net.splitEndpoint("10.0.0.20:50000")).toEqual({ ip: "10.0.0.20", port: "50000" });
        expect(net.splitEndpoint("10.0.1.7")).toEqual({ ip: "10.0.1.7", port: "" });
        expect(net.splitEndpoint("2001:db8::1")).toEqual({ ip: "2001:db8::1", port: "" });
        expect(net.splitEndpoint(undefined)).toEqual({ ip: "", port: "" });
    });

    it("orders busiest first and counts by protocol, skipping rows without an id", () => {
        const page = net.pageConnections(records, query(), names);
        expect(page.rows.map((one) => one.id)).toEqual(["*1", "*2", "*3", "*4"]);
        expect(page.totals).toEqual({ all: 4, tcp: 2, udp: 1, other: 1, cut: false });
        expect(page.rows[0]).toMatchObject({
            clientName: "Office-Laptop",
            bytes: 10_000,
            timeoutSeconds: 86_400
        });
    });

    it("filters by protocol, source, destination and client", () => {
        const ids = (patch: object) =>
            net.pageConnections(records, query(patch), names).rows.map((one) => one.id);
        expect(ids({ protocol: "udp" })).toEqual(["*2"]);
        expect(ids({ protocol: "other" })).toEqual(["*3"]);
        expect(ids({ src: "10.0.1." })).toEqual(["*3"]);
        expect(ids({ dst: "198.51" })).toEqual(["*1", "*3"]);
        expect(ids({ client: "laptop" })).toEqual(["*1", "*4"]);
        expect(ids({ client: "10.0.0.21" })).toEqual(["*2"]);
        expect(ids({ client: "nobody" })).toEqual([]);
        const filtered = net.pageConnections(records, query({ protocol: "tcp" }), names);
        expect(filtered.matching).toBe(2);
        expect(filtered.totals.all).toBe(4);
    });

    it("pages and never reads more than it bounds", () => {
        const many = Array.from({ length: net.MAX_SCAN + 5 }, (_, i) => ({
            ".id": `*${i.toString(16).toUpperCase()}`,
            protocol: "tcp",
            "src-address": "10.0.0.5:1",
            "dst-address": "10.0.0.6:2",
            "orig-bytes": String(i)
        }));
        const first = net.pageConnections(many, query(), names);
        expect(first.rows).toHaveLength(net.CONNECTION_PAGE);
        expect(first.hasMore).toBe(true);
        expect(first.totals).toMatchObject({ all: net.MAX_SCAN, cut: true });
        const last = net.pageConnections(many, query({ offset: net.MAX_SCAN - 10 }), names);
        expect(last.rows).toHaveLength(10);
        expect(last.hasMore).toBe(false);
    });

    it("refuses odd filters and ids that are not a record", () => {
        expect(
            net.connectionQuerySchema.safeParse({ routerId: ROUTER, src: "10.0.0.1; rm" }).success
        ).toBe(false);
        expect(
            net.connectionQuerySchema.safeParse({ routerId: ROUTER, protocol: "gre" }).success
        ).toBe(false);
        expect(net.connectionQuerySchema.safeParse({ routerId: ROUTER, offset: -1 }).success).toBe(
            false
        );
        expect(net.killSchema.safeParse({ routerId: ROUTER, id: "*1A" }).success).toBe(true);
        expect(net.killSchema.safeParse({ routerId: ROUTER, id: "1A/../x" }).success).toBe(false);
    });

    it("names a device by every address it is known by, first name wins", () => {
        const found = net.namesByAddress([
            { name: "Office-Laptop", ip: "10.0.0.20", ips: ["10.0.0.20", "10.0.0.21"] },
            { name: "Other", ip: "10.0.0.21", ips: [] },
            { name: "", ip: "10.0.0.30", ips: [] }
        ]);
        expect(found.get("10.0.0.21")).toBe("Office-Laptop");
        expect(found.has("10.0.0.30")).toBe(false);
    });
});

describe("certificate authorities for DNS over HTTPS", () => {
    const pem = (body: string) =>
        `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`;

    it("splits a bundle into its certificates and ignores what is between", () => {
        const found = dns.splitPem(`# note\n${pem("AAAA")}\r\ntext\n${pem("BBBB")}`);
        expect(found).toEqual([pem("AAAA"), pem("BBBB")]);
        expect(dns.splitPem("nothing here")).toEqual([]);
    });

    it("splits the set Node trusts, with every certificate kept whole", async () => {
        const { rootCertificates } = await import("node:tls");
        const found = dns.splitPem(rootCertificates.join("\n"));
        expect(found).toHaveLength(rootCertificates.length);
        const chunks = dns.chunkPems(found);
        expect(chunks.join("")).toBe(found.join(""));
        for (const chunk of chunks)
            expect(Buffer.byteLength(chunk)).toBeLessThanOrEqual(dns.CA_CHUNK_BYTES * 2);
    });

    it("groups under the size and keeps an oversized one alone", () => {
        const small = pem("A".repeat(1000));
        const big = pem("B".repeat(5000));
        const chunks = dns.chunkPems([small, small, small, big, small], 2500);
        expect(chunks).toEqual([small + small, small, big, small]);
        expect(dns.chunkPems([])).toEqual([]);
    });

    it("names files and finds only what an earlier run left", () => {
        expect(dns.caFileName(0, "m1x")).toBe("polaris-ca-m1x-1.pem");
        expect(
            dns.leftoverIds([
                { ".id": "*1", name: "polaris-ca-1.pem_0" },
                { ".id": "*2", name: "my-own-ca" },
                { ".id": "*3", name: "polaris-ca-9.pem" },
                { name: "polaris-ca-x" }
            ])
        ).toEqual(["*1", "*3"]);
    });

    it("imports only what the router lacks and retires only an earlier run's leftovers", () => {
        const wanted = [
            { pem: pem("AAAA"), fingerprint: "AB:CD:01" },
            { pem: pem("BBBB"), fingerprint: "EF:01:02" }
        ];
        const plan = dns.planAuthorities(
            [
                { ".id": "*1", name: "polaris-ca-1.pem_0", fingerprint: "abcd01" },
                { ".id": "*2", name: "polaris-ca-1.pem_1", fingerprint: "999999" },
                { ".id": "*3", name: "my-own-ca", fingerprint: "888888" },
                { ".id": "*4", name: "polaris-ca-2.pem_0" }
            ],
            wanted
        );
        expect(plan).toEqual({ missing: [pem("BBBB")], stale: ["*2"] });
    });
});

describe("static entry repeats", () => {
    it("is one record for one kind, name and answer, however it is typed", () => {
        const typed = dns.staticEntrySchema.parse({
            routerId: ROUTER,
            type: "CNAME",
            name: "Printer.Example.Test.",
            cname: "nas.example.test"
        });
        expect(dns.staticInputKey(typed)).toBe(
            dns.staticEntryKey("CNAME", "printer.example.test", "NAS.example.test.")
        );
        expect(dns.staticEntryKey("A", "x.test", "10.0.0.1")).not.toBe(
            dns.staticEntryKey("A", "x.test", "10.0.0.2")
        );
        expect(dns.staticEntryKey("A", "x.test", "10.0.0.1")).not.toBe(
            dns.staticEntryKey("AAAA", "x.test", "10.0.0.1")
        );
    });
});
