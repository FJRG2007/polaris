/**
 * Domains at other DNS hosts, through the functions every feature writes records with.
 *
 * Each host is a small server standing in for its API, which keeps records the way the
 * real one does - apart or in sets, relative names or whole ones - and refuses a body
 * the real one would not understand. The same story runs against all five.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    accounts: [] as Array<Record<string, unknown>>,
    aliases: [] as Array<{ zoneId: string; currentId: string; recordId: string }>,
    servedBy: null as string | null
}));

type Where = Record<string, unknown>;
const matches = (row: Record<string, unknown>, where: Where = {}) =>
    Object.entries(where).every(([key, value]) => row[key] === value);

vi.mock("@polaris/db", () => ({
    prisma: {
        dnsAccount: {
            findFirst: async () => state.accounts[0] ?? null,
            findMany: async ({ where }: { where?: Where } = {}) =>
                state.accounts.filter((row) => matches(row, where)),
            create: async ({ data }: { data: Record<string, unknown> }) => {
                const row = { id: `account-${state.accounts.length + 1}`, ...data };
                state.accounts.push(row);
                return row;
            },
            update: async ({ where, data }: { where: Where; data: Record<string, unknown> }) =>
                Object.assign(state.accounts.find((row) => matches(row, where)) ?? {}, data),
            updateMany: async ({ where, data }: { where: Where; data: Record<string, unknown> }) => {
                for (const row of state.accounts) if (matches(row, where)) Object.assign(row, data);
            },
            deleteMany: async ({ where }: { where: Where }) => {
                state.accounts = state.accounts.filter((row) => !matches(row, where));
            }
        },
        dnsRecordAlias: {
            findMany: async ({ where }: { where: Where }) =>
                state.aliases.filter((row) => matches(row, where)),
            findFirst: async ({ where }: { where: Where }) =>
                state.aliases.find((row) => matches(row, where)) ?? null,
            deleteMany: async ({ where }: { where: Where }) => {
                state.aliases = state.aliases.filter((row) => !matches(row, where));
            },
            upsert: async ({ create }: { create: (typeof state.aliases)[number] }) => {
                state.aliases = state.aliases.filter(
                    (row) => !(row.zoneId === create.zoneId && row.currentId === create.currentId)
                );
                state.aliases.push({ ...create });
            }
        }
    }
}));
vi.mock("@/lib/tls/managed-certificates", () => ({
    sealText: (text: string) => `sealed:${Buffer.from(text).toString("base64")}`,
    openText: (text: string | null) =>
        text ? Buffer.from(text.replace("sealed:", ""), "base64").toString() : null
}));
vi.mock("@/lib/dns-provider", () => ({
    detectDnsProvider: async () =>
        state.servedBy ? { id: state.servedBy, label: state.servedBy } : null
}));

const cf = await import("@/lib/integrations/cloudflare-api");
const accounts = await import("@/lib/dns/providers/accounts");

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
type Handler = (method: string, url: URL, body: string, headers: Headers) => Response;

/** Records with an id each, stored in whatever shape the host's own body has. */
function rowsOf<T extends object>() {
    let next = 1;
    const rows = new Map<string, T & { id: string }>();
    return {
        rows,
        add: (row: T) => {
            const id = String(next++);
            const kept = { ...row, id };
            rows.set(id, kept);
            return kept;
        }
    };
}

function digitalOceanServer(): Handler {
    const { rows, add } = rowsOf<Record<string, unknown>>();
    add({ type: "SOA", name: "@", data: "1800", ttl: 1800 });
    const out = (row: Record<string, unknown>) => ({
        ...row,
        id: Number(row.id),
        data: String(row.data).replace(/\.$/, "")
    });
    return (method, url, body, headers) => {
        if (headers.get("authorization") !== "Bearer good")
            return json({ id: "Unauthorized", message: "Unable to authenticate you" }, 401);
        if (url.pathname === "/v2/domains") return json({ domains: [{ name: "example.com" }] });
        const id = /^\/v2\/domains\/example\.com\/records(?:\/(\d+))?$/.exec(url.pathname);
        if (!id) return json({ id: "not_found", message: "not found" }, 404);
        if (method === "GET")
            return json({
                domain_records: [...rows.values()]
                    .filter((row) => {
                        const name = row.name === "@" ? "example.com" : `${row.name}.example.com`;
                        return (
                            name === (url.searchParams.get("name") ?? name) &&
                            row.type === (url.searchParams.get("type") ?? row.type)
                        );
                    })
                    .map(out)
            });
        if (method === "DELETE") {
            rows.delete(id[1] ?? "");
            return new Response(null, { status: 204 });
        }
        const sent = JSON.parse(body) as Record<string, unknown>;
        if (["CNAME", "MX", "SRV"].includes(String(sent.type)) && !String(sent.data).endsWith("."))
            return json({ id: "unprocessable_entity", message: "Data needs to end with a dot" }, 422);
        if (method === "POST") return json({ domain_record: out(add(sent)) }, 201);
        rows.set(id[1] ?? "", { ...sent, id: id[1] ?? "" });
        return json({ domain_record: out({ ...sent, id: id[1] }) });
    };
}

function porkbunServer(): Handler {
    const { rows, add } = rowsOf<Record<string, string>>();
    const whole = (name = "") => (name ? `${name}.example.com` : "example.com");
    return (_method, url, body) => {
        const sent = JSON.parse(body) as Record<string, string>;
        if (sent.apikey !== "good" || sent.secretapikey !== "secret")
            return json({ status: "ERROR", message: "Invalid API key." }, 400);
        const [, , , , area, action, domain, id] = url.pathname.split("/");
        if (area === "domain")
            return json({ status: "SUCCESS", domains: [{ domain: "example.com" }] });
        if (domain !== "example.com") return json({ status: "ERROR", message: "Invalid domain." }, 400);
        const { apikey: _key, secretapikey: _secret, ...fields } = sent;
        if (action === "retrieve") return json({ status: "SUCCESS", records: [...rows.values()] });
        if (action === "delete") rows.delete(id ?? "");
        else if (Object.values(fields).some((value) => typeof value !== "string"))
            return json({ status: "ERROR", message: "Fields are text." }, 400);
        else if (action === "create") {
            const row = add({ ...fields, name: whole(fields.name) });
            return json({ status: "SUCCESS", id: Number(row.id) });
        } else rows.set(id ?? "", { ...fields, name: whole(fields.name), id: id ?? "" });
        return json({ status: "SUCCESS" });
    };
}

function vercelServer(): Handler {
    const { rows, add } = rowsOf<Record<string, unknown>>();
    const kept = (sent: Record<string, unknown>) => {
        const srv = sent.srv as Record<string, unknown> | undefined;
        const { srv: _srv, ...rest } = sent;
        return srv
            ? { ...rest, value: `${srv.priority} ${srv.weight} ${srv.port} ${srv.target}` }
            : rest;
    };
    return (method, url, body, headers) => {
        if (headers.get("authorization") !== "Bearer good")
            return json({ error: { code: "forbidden", message: "Not authorized" } }, 403);
        if (url.pathname === "/v2/teams") return json({ teams: [{ id: "team_1" }] });
        // The domain is the team's: asked for without it, there is nothing there.
        const mine = url.searchParams.get("teamId") === "team_1";
        if (url.pathname === "/v5/domains")
            return json({ domains: mine ? [{ name: "example.com" }] : [], pagination: { next: null } });
        if (!mine) return json({ error: { code: "not_found", message: "Domain not found" } }, 404);
        if (method === "GET")
            return json({ records: [...rows.values()], pagination: { next: null } });
        const id = url.pathname.split("/").at(-1) ?? "";
        if (method === "DELETE") rows.delete(id);
        else if (method === "POST") return json({ uid: add(kept(JSON.parse(body))).id });
        else rows.set(id, { ...kept(JSON.parse(body)), id });
        return json({});
    };
}

function hetznerServer(): Handler {
    type Rrset = { name: string; type: string; ttl: number | null; records: { value: string }[] };
    let sets: Rrset[] = [{ name: "@", type: "NS", ttl: null, records: [{ value: "ns1.host." }] }];
    return (method, url, body, headers) => {
        if (headers.get("authorization") !== "Bearer good")
            return json({ error: { code: "unauthorized", message: "unable to authenticate" } }, 401);
        if (url.pathname === "/v1/zones") return json({ zones: [{ id: 42, name: "example.com" }] });
        const [, , , zone, , name, type, , action] = url.pathname.split("/").map(decodeURIComponent);
        if (zone !== "42") return json({ error: { message: "zone not found" } }, 404);
        if (method === "GET")
            return json({
                rrsets: sets.filter(
                    (set) =>
                        set.name === (url.searchParams.get("name") ?? set.name) &&
                        set.type === (url.searchParams.get("type") ?? set.type)
                )
            });
        const sent = body ? (JSON.parse(body) as Partial<Rrset>) : {};
        const found = sets.find((set) => set.name === name && set.type === type);
        if (method === "DELETE") sets = sets.filter((set) => set !== found);
        else if (!action) {
            if (sets.some((set) => set.name === sent.name && set.type === sent.type))
                return json({ error: { message: "RRSet already exists" } }, 409);
            if (sent.type === "TXT" && !sent.records?.every(({ value }) => value.startsWith('"')))
                return json({ error: { message: "TXT values are quoted" } }, 422);
            sets.push(sent as Rrset);
        } else if (!found) return json({ error: { message: "RRSet not found" } }, 404);
        else if (action === "set_records") found.records = sent.records ?? [];
        else if (action === "change_ttl") found.ttl = sent.ttl ?? null;
        return json({ action: {} });
    };
}

function route53Server(): Handler {
    type Rrset = { name: string; type: string; ttl: string; values: string[] };
    const sets = new Map<string, Rrset>();
    const fail = (message: string, status: number) =>
        new Response(
            `<?xml version="1.0"?><ErrorResponse><Error><Code>X</Code><Message>${message}</Message></Error></ErrorResponse>`,
            { status }
        );
    return (method, url, body, headers) => {
        const auth = headers.get("authorization") ?? "";
        if (!auth.includes("Credential=good/") || !auth.includes("/us-east-1/route53/aws4_request"))
            return fail("The security token included in the request is invalid.", 403);
        if (url.pathname === "/2013-04-01/hostedzone")
            return new Response(
                `<?xml version="1.0"?>\n<ListHostedZonesResponse><HostedZones><HostedZone><Id>/hostedzone/Z1</Id><Name>example.com.</Name><Config><PrivateZone>false</PrivateZone></Config></HostedZone>` +
                    `<HostedZone><Id>/hostedzone/Z2</Id><Name>inside.example.com.</Name><Config><PrivateZone>true</PrivateZone></Config></HostedZone></HostedZones><IsTruncated>false</IsTruncated></ListHostedZonesResponse>`
            );
        if (method === "GET") {
            const from = url.searchParams.get("name") ?? "";
            const listed = [...sets.values()]
                .filter((set) => !from || set.name === from)
                .map(
                    (set) =>
                        `<ResourceRecordSet><Name>${set.name.replace("*", "\\052")}</Name><Type>${set.type}</Type><TTL>${set.ttl}</TTL><ResourceRecords>${set.values.map((value) => `<ResourceRecord><Value>${value}</Value></ResourceRecord>`).join("")}</ResourceRecords></ResourceRecordSet>`
                );
            return new Response(
                `<ListResourceRecordSetsResponse><ResourceRecordSets>${listed.join("")}` +
                    `<ResourceRecordSet><Name>zz.example.com.</Name><Type>A</Type><AliasTarget><DNSName>x.</DNSName></AliasTarget></ResourceRecordSet>` +
                    `</ResourceRecordSets><IsTruncated>false</IsTruncated></ListResourceRecordSetsResponse>`
            );
        }
        const read = (tag: string) => new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(body)?.[1] ?? "";
        const set: Rrset = {
            name: read("Name"),
            type: read("Type"),
            ttl: read("TTL"),
            values: [...body.matchAll(/<Value>([^<]*)<\/Value>/g)].map((match) => match[1] ?? "")
        };
        const key = `${set.name} ${set.type}`;
        const held = sets.get(key);
        const action = read("Action");
        if (action === "CREATE" && held) return fail("it already exists", 400);
        if (action === "DELETE") {
            // The real one refuses a deletion that does not repeat what is there.
            if (JSON.stringify(held) !== JSON.stringify(set)) return fail("values do not match", 400);
            sets.delete(key);
        } else sets.set(key, set);
        return new Response("<ChangeResourceRecordSetsResponse/>");
    };
}

const HOSTS = {
    digitalocean: { at: "api.digitalocean.com", server: digitalOceanServer, secret: "" },
    hetzner: { at: "api.hetzner.cloud", server: hetznerServer, secret: "" },
    porkbun: { at: "api.porkbun.com", server: porkbunServer, secret: "secret" },
    route53: { at: "route53.amazonaws.com", server: route53Server, secret: "secret" },
    vercel: { at: "api.vercel.com", server: vercelServer, secret: "" }
} as const;
type HostId = keyof typeof HOSTS;

const servers = new Map<string, Handler>();
const token = cf.withEveryHost(null);

async function connect(id: HostId) {
    servers.set(HOSTS[id].at, HOSTS[id].server());
    return accounts.connectDnsAccount({ provider: id, key: "good", secret: HOSTS[id].secret });
}

beforeEach(() => {
    state.accounts = [];
    state.aliases = [];
    state.servedBy = null;
    servers.clear();
    vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit = {}) => {
        const url = new URL(input);
        const server = servers.get(url.host);
        if (!server) throw new Error(`nothing answers at ${url.host}`);
        return server(init.method ?? "GET", url, String(init.body ?? ""), new Headers(init.headers));
    });
});

describe.each(Object.keys(HOSTS) as HostId[])("records at %s", (id) => {
    it("connects with a key that works, and says why with one that does not", async () => {
        const { account, domains } = await connect(id);
        expect(domains).toEqual(["example.com"]);
        expect(account).toMatchObject({ provider: id, label: "example.com", error: null });
        await expect(
            accounts.connectDnsAccount({ provider: id, key: "bad", secret: "secret" })
        ).rejects.toThrow(/unable|invalid|not authorized/i);
        expect(state.accounts).toHaveLength(1);
        expect(JSON.stringify(state.accounts)).not.toContain('"good"');
    });

    it("writes, reads, changes and removes an address", async () => {
        await connect(id);
        const zone = await cf.resolveZoneForHostname(token, "app.example.com");
        expect(zone.name).toBe("example.com");
        for (const name of ["app.example.com", "example.com", "*.example.com"]) {
            const record = await cf.upsertARecord(token, zone.id, name, "192.0.2.1");
            expect(await cf.findDnsRecords(token, zone.id, "A", name)).toMatchObject([
                { id: record, content: "192.0.2.1", proxied: false }
            ]);
            // The id somebody kept still names it after its address changed, twice.
            for (const ip of ["192.0.2.2", "192.0.2.1"]) {
                await cf.repointRecord(token, zone.id, record, ip);
                expect(await cf.findDnsRecords(token, zone.id, "A", name)).toMatchObject([
                    { id: record, content: ip }
                ]);
            }
            await cf.setRecordTtl(token, zone.id, record, 900);
            expect((await cf.findDnsRecords(token, zone.id, "A", name))[0]?.ttl).toBe(900);
            expect(await cf.deleteDnsRecordIfPresent(token, zone.id, record)).toBe("deleted");
            expect(await cf.deleteDnsRecordIfPresent(token, zone.id, record)).toBe("absent");
        }
        expect(await cf.listDnsRecords(token, zone.id)).toEqual([]);
        expect(state.aliases).toEqual([]);
    });

    it("keeps two values at one name apart, as a certificate needs", async () => {
        await connect(id);
        const zone = await cf.resolveZoneForHostname(token, "example.com");
        const name = "_acme-challenge.example.com";
        const [first, second] = await Promise.all([
            cf.createTxtRecord(token, zone.id, name, "one"),
            cf.createTxtRecord(token, zone.id, name, "two")
        ]);
        const values = async () =>
            (await cf.listZoneRecords(token, zone.id, "TXT", name)).map((row) => row.content).sort();
        expect(await values()).toEqual(["one", "two"]);
        await cf.deleteDnsRecord(token, zone.id, first);
        expect(await values()).toEqual(["two"]);
        await cf.deleteDnsRecord(token, zone.id, second);
        expect(await values()).toEqual([]);
    });

    it("carries mail, service and long text records whole", async () => {
        await connect(id);
        const zone = await cf.resolveZoneForHostname(token, "example.com");
        const key = `v=DKIM1; k=rsa; p=${"Ab/+".repeat(100)}`;
        await cf.createZoneRecord(token, zone.id, {
            type: "TXT",
            name: "s1._domainkey.example.com",
            value: key,
            priority: null
        });
        await cf.createZoneRecord(token, zone.id, {
            type: "MX",
            name: "example.com",
            value: "mail.example.com",
            priority: 20
        });
        const srv = "_minecraft._tcp.play.example.com";
        const service = await cf.upsertSrvRecord(token, zone.id, srv, "play.example.com", 25570);
        const again = await cf.upsertSrvRecord(token, zone.id, srv, "play.example.com", 25571);
        expect(again).toBe(service);

        expect(
            (await cf.listZoneRecords(token, zone.id, "TXT", "s1._domainkey.example.com"))[0]?.content
        ).toBe(key);
        expect(await cf.listZoneRecords(token, zone.id, "MX", "example.com")).toMatchObject([
            { content: "mail.example.com", priority: 20 }
        ]);
        const found = await cf.listSrvRecordsPage(
            token,
            zone.id,
            { startsWith: "_minecraft._tcp.", endsWith: ".example.com" },
            1
        );
        expect(found.records).toEqual([
            { id: service, name: srv, target: "play.example.com", port: 25571 }
        ]);
    });

    it("refuses what only Cloudflare does, and leaves the record as it was", async () => {
        await connect(id);
        const zone = await cf.resolveZoneForHostname(token, "example.com");
        const record = await cf.upsertARecord(token, zone.id, "app.example.com", "192.0.2.1");
        await expect(cf.setRecordProxied(token, zone.id, record, true)).rejects.toThrow(
            /managed at Cloudflare/
        );
        await expect(cf.upsertTunnelCname(token, zone.id, "t.example.com", "x")).rejects.toThrow(
            /managed at Cloudflare/
        );
        await expect(cf.purgeCache(token, zone.id, { hosts: ["a"] } as never)).rejects.toThrow(
            /managed at Cloudflare/
        );
        await expect(
            cf.upsertARecord(token, zone.id, "app.elsewhere.com", "192.0.2.1")
        ).rejects.toThrow(/not under example.com/);
        expect(await cf.listDnsRecords(token, zone.id)).toHaveLength(1);
    });
});

describe("a record at an account that does not answer", () => {
    it("is not taken for one that is gone", async () => {
        const { account } = await connect("digitalocean");
        const zone = await cf.resolveZoneForHostname(token, "example.com");
        const record = await cf.upsertARecord(token, zone.id, "app.example.com", "192.0.2.1");
        await accounts.disconnectDnsAccount(account.id);
        await expect(cf.deleteDnsRecordIfPresent(token, zone.id, record)).rejects.toThrow(
            /No connected account/
        );
    });
});

describe("a value put back beside the one that replaced it", () => {
    it.each(["hetzner", "route53"] as const)("stays its own record at %s", async (id) => {
        await connect(id);
        const zone = await cf.resolveZoneForHostname(token, "example.com");
        const moved = await cf.upsertARecord(token, zone.id, "app.example.com", "192.0.2.1");
        await cf.repointRecord(token, zone.id, moved, "192.0.2.2");
        const back = await cf.createAddressRecord(token, zone.id, {
            type: "A",
            name: "app.example.com",
            content: "192.0.2.1",
            proxied: false
        });
        expect(back).not.toBe(moved);
        await cf.deleteDnsRecord(token, zone.id, back);
        expect(await cf.findDnsRecords(token, zone.id, "A", "app.example.com")).toMatchObject([
            { id: moved, content: "192.0.2.2" }
        ]);
    });
});

describe("which account a domain is written in", () => {
    it("is the one its nameservers name, when two hold it", async () => {
        await connect("digitalocean");
        await connect("vercel");
        const at = async () => {
            const zone = await cf.resolveZoneForHostname(token, "app.example.com");
            return Buffer.from(zone.id.slice(2), "base64url").toString();
        };
        state.servedBy = "vercel";
        expect(await at()).toContain("vercel");
        state.servedBy = "digitalocean";
        expect(await at()).toContain("digitalocean");
    });

    it("is none, said plainly, when the domain is served somewhere else", async () => {
        await connect("porkbun");
        state.servedBy = "Gandi";
        await expect(cf.resolveZoneForHostname(token, "app.example.com")).rejects.toThrow(
            /served by Gandi/
        );
    });

    it("still finds the others when one account stops answering", async () => {
        await connect("digitalocean");
        await connect("hetzner");
        servers.delete(HOSTS.digitalocean.at);
        vi.setSystemTime(Date.now() + 120_000);
        const quiet = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        state.servedBy = "hetzner";
        expect((await cf.resolveZoneForHostname(token, "example.com")).name).toBe("example.com");
        expect((await accounts.listDnsAccounts()).map((row) => row.error)).toEqual([
            "DigitalOcean could not be reached",
            null
        ]);
        quiet.mockRestore();
        vi.useRealTimers();
    });

    it("pages the other hosts' domains ahead of Cloudflare's", async () => {
        await connect("digitalocean");
        servers.set("api.cloudflare.com", (_method, url) =>
            json({
                success: true,
                result:
                    url.searchParams.get("page") === "1"
                        ? [{ id: "a".repeat(32), name: "example.org" }]
                        : []
            })
        );
        const both = cf.withEveryHost("cloudflare-token");
        const first = await cf.listZonesPage(both, { query: "", page: 1, perPage: 25 });
        expect(first).toMatchObject({ zones: [{ name: "example.com" }], more: true });
        const second = await cf.listZonesPage(both, { query: "", page: 2, perPage: 25 });
        expect(second).toMatchObject({ zones: [{ name: "example.org" }], more: false });
    });

    it("never answers another host's domain for a token that is only Cloudflare's", async () => {
        await connect("digitalocean");
        const zone = await cf.resolveZoneForHostname(token, "example.com");
        servers.set("api.cloudflare.com", () => json({ success: false, errors: [] }, 404));
        await expect(cf.listDnsRecords("cloudflare-token", zone.id)).rejects.toThrow();
    });
});
