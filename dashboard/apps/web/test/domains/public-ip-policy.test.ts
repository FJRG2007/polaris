/**
 * Who the public address answers to (BUG-0320): the access-link-only default,
 * open to everybody, or by the rules shared links and API keys already use; the
 * access links an administrator creates and revokes; and the edge route the
 * dashboard renders so an existing install follows the policy with no `.env`.
 */

import { parse } from "yaml";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/setting-store", () => ({ getSetting: vi.fn(async () => null), getSettings: vi.fn(async () => new Map()), setSetting: vi.fn() }));
vi.mock("@/lib/geo-service", () => ({ resolveGeo: vi.fn(async () => ({ countryCode: "ES" })) }));
vi.mock("@polaris/auth", () => ({ resolveEnforcedRules: vi.fn() }));

import { lanSources, renderPublicIpConfig, PRIVATE_SOURCES, PUBLIC_IP_PRIORITY } from "@/lib/public-ip-edge";
import { accessLinkUrl, carriedCredential, decidePublicIpRequest, publicIpOpen } from "@/lib/public-ip-access";
import {
    accessLinkLive,
    ACCESS_LINKS_MAX,
    DEFAULT_PUBLIC_IP_POLICY,
    EMPTY_PUBLIC_IP_RULES,
    publicIpPolicySchema,
    readAccessLinks,
    readPublicIpPolicy,
    withAccessLink,
    type StoredAccessLink
} from "@/lib/public-ip-policy";
import { IP_ACCESS_MAX_AGE_S, readAccessLink, readIpAccess, signAccessLink, signIpAccess, signLinkGrant } from "@/lib/public-ip-access-token";

const SECRET = "a-secret-that-is-long-enough-for-this";
const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

function link(id: string, overrides: Partial<StoredAccessLink> = {}): StoredAccessLink {
    return { id, label: "", createdAt: NOW - HOUR, expiresAt: NOW + HOUR, revokedAt: null, createdBy: "admin", ...overrides };
}

describe("an access link's token", () => {
    it("reads back while it can be opened, and not after, forged or under another secret", async () => {
        const token = await signAccessLink(SECRET, { id: "abcdefgh1234", issued: NOW, expires: NOW + HOUR });
        expect(await readAccessLink(SECRET, token, NOW + 1)).toEqual({ id: "abcdefgh1234", issued: NOW, expires: NOW + HOUR });
        expect(await readAccessLink(SECRET, token, NOW + HOUR)).toBeNull();
        expect(await readAccessLink("another-secret-of-enough-length", token, NOW)).toBeNull();
        expect(await readAccessLink(SECRET, token.replace(".abcdefgh1234.", ".abcdefgh1235."), NOW)).toBeNull();
        expect(await readAccessLink(SECRET, "a1.1.2.abcdefgh.forged", NOW)).toBeNull();
        expect(await readAccessLink(undefined, token, NOW)).toBeNull();
    });
});

describe("a credential (cookie or header)", () => {
    it("is the setup link's, an access link's, or nothing", async () => {
        expect(await readIpAccess(SECRET, await signIpAccess(SECRET, NOW), NOW)).toEqual({ kind: "setup" });
        expect(await readIpAccess(SECRET, await signLinkGrant(SECRET, "abcdefgh1234", NOW), NOW)).toEqual({ kind: "link", id: "abcdefgh1234" });
        const grant = await signLinkGrant(SECRET, "abcdefgh1234", NOW);
        expect(await readIpAccess(SECRET, grant.replace(/.$/, (last) => (last === "A" ? "B" : "A")), NOW)).toBeNull();
        expect(await readIpAccess(SECRET, grant, NOW + IP_ACCESS_MAX_AGE_S * 1000 + 1)).toBeNull();
        expect(await readIpAccess(SECRET, "v2.1.abcdefgh.forged", NOW)).toBeNull();
        expect(await readIpAccess(SECRET, null, NOW)).toBeNull();
    });

    it("is read from the apps' header first, then from the cookie", () => {
        expect(carriedCredential(new Headers({ "x-polaris-ip-access": "v2.header", cookie: "polaris.ip_access=v2.cookie" }))).toBe("v2.header");
        expect(carriedCredential(new Headers({ cookie: "a=b; polaris.ip_access=v2.cookie" }))).toBe("v2.cookie");
        expect(carriedCredential(new Headers({ cookie: "polarisXip_access=v2.cookie" }))).toBeNull();
    });
});

describe("the stored policy", () => {
    it("defaults to the access link alone, also when it no longer parses", () => {
        expect(readPublicIpPolicy(null)).toEqual(DEFAULT_PUBLIC_IP_POLICY);
        expect(readPublicIpPolicy("{not json")).toEqual(DEFAULT_PUBLIC_IP_POLICY);
        expect(readPublicIpPolicy(JSON.stringify({ mode: "everyone" }))).toEqual(DEFAULT_PUBLIC_IP_POLICY);
        expect(readPublicIpPolicy(JSON.stringify({ mode: "open" })).mode).toBe("open");
    });

    it("refuses rules that let nobody in, and normalizes what it keeps", () => {
        expect(publicIpPolicySchema.safeParse({ mode: "rules", rules: EMPTY_PUBLIC_IP_RULES }).success).toBe(false);
        expect(publicIpPolicySchema.safeParse({ mode: "rules", rules: { ...EMPTY_PUBLIC_IP_RULES, deniedUserAgents: ["curl"] } }).success).toBe(false);
        const parsed = publicIpPolicySchema.parse({ mode: "rules", rules: { ...EMPTY_PUBLIC_IP_RULES, allowedCountries: [" es "] } });
        expect(parsed.rules.allowedCountries).toEqual(["ES"]);
        expect(publicIpPolicySchema.safeParse({ mode: "rules", rules: { ...EMPTY_PUBLIC_IP_RULES, allowedCidrs: ["not an address"] } }).success).toBe(false);
    });
});

describe("the access link list", () => {
    it("drops spent links before live ones once it is full", () => {
        const full = Array.from({ length: ACCESS_LINKS_MAX }, (_, index) => link(`link${String(index).padStart(6, "0")}`));
        full[5] = link("spent00005", { revokedAt: NOW - 1 });
        const next = withAccessLink(full, link("newest0001"), NOW);
        expect(next).toHaveLength(ACCESS_LINKS_MAX);
        expect(next.some((entry) => entry.id === "spent00005")).toBe(false);
        expect(next.at(-1)?.id).toBe("newest0001");
    });

    it("keeps a link's devices in after it expires, and out once revoked or gone", () => {
        expect(accessLinkLive([link("abcdefgh1234", { expiresAt: NOW - 1 })], "abcdefgh1234")).toBe(true);
        expect(accessLinkLive([link("abcdefgh1234", { revokedAt: NOW })], "abcdefgh1234")).toBe(false);
        expect(accessLinkLive([], "abcdefgh1234")).toBe(false);
    });

    it("skips stored entries that no longer parse", () => {
        expect(readAccessLinks(JSON.stringify([link("abcdefgh1234"), { id: "bad" }]))).toHaveLength(1);
        expect(readAccessLinks("nope")).toEqual([]);
    });

    it("is opened on the setup path, the one the edge lets through, with the CA when there is one", () => {
        const url = new URL(accessLinkUrl("203.0.113.10", "a1.token", "a".repeat(64)));
        expect(`${url.origin}${url.pathname}`).toBe("https://203.0.113.10/oauth/setup");
        expect(url.searchParams.get("access")).toBe("a1.token");
        expect(url.searchParams.get("ca")).toBe("a".repeat(64));
        expect(new URL(accessLinkUrl("203.0.113.10", "a1.token", "not-a-fingerprint")).searchParams.has("ca")).toBe(false);
    });
});

describe("a request on the public address", () => {
    const base = { credential: null, accessToken: null, ip: "203.0.113.50", userAgent: "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0" };
    const deps = (policy = DEFAULT_PUBLIC_IP_POLICY, links: StoredAccessLink[] = [link("abcdefgh1234")]) => ({ secret: SECRET, policy, links, now: NOW });

    it("is refused under the default with nothing to show", async () => {
        expect(await decidePublicIpRequest(base, deps())).toEqual({ action: "refuse", reason: "no-access" });
    });

    it("passes with the setup link's cookie, or a live access link's credential, in every mode", async () => {
        expect(await decidePublicIpRequest({ ...base, credential: await signIpAccess(SECRET, NOW) }, deps())).toEqual({ action: "pass" });
        const grant = await signLinkGrant(SECRET, "abcdefgh1234", NOW);
        expect(await decidePublicIpRequest({ ...base, credential: grant }, deps())).toEqual({ action: "pass" });
        expect(await decidePublicIpRequest({ ...base, credential: grant }, deps(DEFAULT_PUBLIC_IP_POLICY, [link("abcdefgh1234", { revokedAt: NOW })]))).toEqual({
            action: "refuse",
            reason: "no-access"
        });
    });

    it("exchanges a live access link for a credential bound to it, and refuses a revoked or expired one", async () => {
        const token = await signAccessLink(SECRET, { id: "abcdefgh1234", issued: NOW - HOUR, expires: NOW + HOUR });
        const verdict = await decidePublicIpRequest({ ...base, accessToken: token }, deps());
        expect(verdict.action).toBe("grant");
        if (verdict.action === "grant") expect(await readIpAccess(SECRET, verdict.credential, NOW)).toEqual({ kind: "link", id: "abcdefgh1234" });
        expect(await decidePublicIpRequest({ ...base, accessToken: token }, deps(DEFAULT_PUBLIC_IP_POLICY, [link("abcdefgh1234", { revokedAt: NOW })]))).toEqual({
            action: "refuse",
            reason: "link-invalid"
        });
        const expired = await signAccessLink(SECRET, { id: "abcdefgh1234", issued: NOW - 2 * HOUR, expires: NOW - HOUR });
        expect((await decidePublicIpRequest({ ...base, accessToken: expired }, deps())).action).toBe("refuse");
    });

    it("passes everybody when open", async () => {
        expect(await decidePublicIpRequest(base, deps({ mode: "open", rules: EMPTY_PUBLIC_IP_RULES }))).toEqual({ action: "pass" });
    });

    it("passes only the clients the rules allow", async () => {
        const byRange = { mode: "rules" as const, rules: { ...EMPTY_PUBLIC_IP_RULES, allowedCidrs: ["203.0.113.0/28"] } };
        expect((await decidePublicIpRequest({ ...base, ip: "203.0.113.5" }, deps(byRange))).action).toBe("pass");
        expect((await decidePublicIpRequest({ ...base, ip: "203.0.113.50" }, deps(byRange))).action).toBe("refuse");
        expect((await decidePublicIpRequest({ ...base, ip: undefined }, deps(byRange))).action).toBe("refuse");

        const byClient = { mode: "rules" as const, rules: { ...EMPTY_PUBLIC_IP_RULES, allowedUserAgents: ["Linux"], deniedUserAgents: ["curl"] } };
        expect((await decidePublicIpRequest(base, deps(byClient))).action).toBe("pass");
        expect((await decidePublicIpRequest({ ...base, userAgent: "curl/8.4.0 Linux" }, deps(byClient))).action).toBe("refuse");
        expect((await decidePublicIpRequest({ ...base, userAgent: "Mozilla/5.0 (Windows NT 10.0)" }, deps(byClient))).action).toBe("refuse");

        const byCountry = { mode: "rules" as const, rules: { ...EMPTY_PUBLIC_IP_RULES, allowedCountries: ["ES"] } };
        expect((await decidePublicIpRequest(base, deps(byCountry))).action).toBe("pass");
        const elsewhere = { mode: "rules" as const, rules: { ...EMPTY_PUBLIC_IP_RULES, allowedCountries: ["PT"] } };
        expect((await decidePublicIpRequest(base, deps(elsewhere))).action).toBe("refuse");
    });

    it("refuses everybody under rules that let nobody in, should such a value ever be read", async () => {
        expect((await decidePublicIpRequest(base, deps({ mode: "rules", rules: EMPTY_PUBLIC_IP_RULES }))).action).toBe("refuse");
    });
});

describe("whether the address is open at the edge", () => {
    it("is open before a domain, and beside one only when kept or opened by the policy", () => {
        expect(publicIpOpen({ hasDomain: false, keep: false, mode: "link" })).toBe(true);
        expect(publicIpOpen({ hasDomain: true, keep: false, mode: "link" })).toBe(false);
        expect(publicIpOpen({ hasDomain: true, keep: true, mode: "link" })).toBe(true);
        expect(publicIpOpen({ hasDomain: true, keep: false, mode: "open" })).toBe(true);
        expect(publicIpOpen({ hasDomain: true, keep: false, mode: "rules" })).toBe(true);
    });
});

describe("the public address's edge route", () => {
    type Config = {
        http: {
            routers: Record<string, { rule: string; priority: number; entryPoints: string[]; middlewares: string[]; tls?: unknown }>;
            middlewares: Record<string, { headers?: { customRequestHeaders: Record<string, string> }; redirectScheme?: { scheme: string } }>;
        };
    };
    const COMPOSE = readFileSync(new URL("../../../../docker/docker-compose.yml", import.meta.url), "utf8");

    it("holds no routes once a domain closed the address", () => {
        expect(renderPublicIpConfig({ mode: "link", open: false })).toBe("# No routes.\n");
    });

    it("lets the apps' header through under the access-link policy, stamped like the labels' router", () => {
        const config = parse(renderPublicIpConfig({ mode: "link", open: true })) as Config;
        const router = config.http.routers["polaris-public-ip"]!;
        expect(router.rule).toBe("HostRegexp(`^[0-9]{1,3}(\\.[0-9]{1,3}){3}$`) && HeaderRegexp(`X-Polaris-Ip-Access`, `.+`)");
        expect(config.http.middlewares["polaris-public-ip-stamp"]?.headers?.customRequestHeaders["X-Polaris-Public-Ip"]).toBe("1");
        expect(config.http.routers["polaris-public-ip-http"]?.middlewares).toEqual(["polaris-public-ip-redirect-https"]);
    });

    it("sends every public source to the dashboard under an open or rules policy, stamped for the policy", () => {
        for (const mode of ["open", "rules"] as const) {
            const config = parse(renderPublicIpConfig({ mode, open: true })) as Config;
            const router = config.http.routers["polaris-public-ip"]!;
            expect(router.rule.startsWith("HostRegexp(`^[0-9]{1,3}(\\.[0-9]{1,3}){3}$`) && ")).toBe(true);
            // LAN and Tailscale sources keep the allow-listed router they always had.
            for (const range of ["10.0.0.0/8", "192.168.0.0/16", "100.64.0.0/10", "127.0.0.0/8"]) expect(router.rule).toContain(`!ClientIP(\`${range}\`)`);
            expect(router.entryPoints).toEqual(["websecure"]);
            expect(router.tls).toEqual({});
            expect(config.http.middlewares["polaris-public-ip-stamp"]?.headers?.customRequestHeaders["X-Polaris-Public-Ip"]).toBe("policy");
            expect(config.http.middlewares["polaris-public-ip-redirect-https"]?.redirectScheme?.scheme).toBe("https");
        }
    });

    it("has an explicit priority above the labels' (11) and the domain's closing router (12), under every path router", () => {
        expect(PUBLIC_IP_PRIORITY).toBe(13);
        for (const mode of ["link", "open", "rules"] as const) {
            const config = parse(renderPublicIpConfig({ mode, open: true })) as Config;
            for (const router of Object.values(config.http.routers)) expect(router.priority).toBe(13);
        }
        expect(COMPOSE).toContain('"traefik.http.routers.polaris-web-ip-open.priority=11"');
        expect(COMPOSE).toContain('"traefik.http.routers.polaris-ws.priority=100"');
    });

    it("leaves alone every source the install's LAN allow list serves, its defaults when unset", () => {
        expect(lanSources(undefined)).toEqual([...PRIVATE_SOURCES]);
        expect(lanSources("  ")).toEqual([...PRIVATE_SOURCES]);
        expect(lanSources("10.0.0.0/8, 203.0.113.0/24,fd00::/8,not-a-range")).toEqual(["10.0.0.0/8", "203.0.113.0/24", "fd00::/8"]);
        expect(lanSources("nothing,useful")).toEqual([...PRIVATE_SOURCES]);
        const rule = (parse(renderPublicIpConfig({ mode: "rules", open: true, lan: lanSources("203.0.113.0/24,::1/128") })) as Config).http.routers["polaris-public-ip"]!.rule;
        expect(rule).toContain("!ClientIP(`203.0.113.0/24`)");
        expect(rule).toContain("!ClientIP(`::1/128`)");
        expect(rule).not.toContain("!ClientIP(`10.0.0.0/8`)");
    });
});
