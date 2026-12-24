/**
 * A protected site's route: built by a pure function, rendered by the same renderer as
 * every deployed service, with an explicit Traefik priority (the repo's "edge" rule),
 * a transport that matches the encryption mode and a TLS floor for visitors. Plus
 * the DNS probe, with the resolver and the address Polaris knows for itself mocked.
 */

import { describe, expect, it, vi } from "vitest";
import { parseAppEdgeConfig, type ResolvedWaf } from "@polaris/core";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/safe-fetch", () => ({
    reachable: vi.fn(),
    resolveName: vi.fn(),
    vettedAddresses: vi.fn()
}));
vi.mock("@/lib/waf-service", () => ({ resolveSiteWafBatch: vi.fn() }));
vi.mock("@/lib/deploy/edge-state", () => ({ challengeActive: vi.fn() }));
vi.mock("@/lib/dns/authoritative", () => ({ publicA: vi.fn() }));
vi.mock("@/lib/deploy/dial", () => ({ edgeOrigin: () => "http://edge.invalid:80" }));
vi.mock("@/lib/serving-address", () => ({
    acceptedAddresses: vi.fn(),
    publishableAddress: vi.fn()
}));

import { publicA } from "@/lib/dns/authoritative";
import { renderDynamicConfig, type AppRoute } from "@/lib/deploy/router";
import { judgeOriginStatus, probeDns } from "@/lib/firewall/site-probes";
import { judgeTunnelStatus } from "@/lib/firewall/site-connector";
import { acceptedAddresses, publishableAddress } from "@/lib/serving-address";
import { siteRoute, type RoutableSite, type SiteRouteContext } from "@/lib/firewall/site-routes";

const NOW = new Date("2026-12-21T10:00:00Z");

function site(over: Partial<RoutableSite> = {}): RoutableSite {
    return {
        id: "0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001",
        hostname: "www.example.com",
        originUrl: "https://203.0.113.10:443",
        tlsMode: "full",
        minTls: "1.2",
        mode: "dns",
        enabled: true,
        edgeConfig: null,
        dnsOkAt: NOW,
        certOkAt: null,
        originOkAt: null,
        liveAt: null,
        ...over
    };
}

const RULE = {
    allowLists: [],
    deny: [],
    presets: [],
    rules: [],
    requireLogin: false,
    loginAllowLists: [],
    loginDeny: [],
    browserIntegrity: false,
    sqlInjectionProtection: false,
    xssProtection: false
} as unknown as ResolvedWaf;

const CONTEXT: SiteRouteContext = {
    rule: RULE,
    loginUrl: "https://polaris.example.net",
    loginKeys: undefined as unknown as SiteRouteContext["loginKeys"],
    challenge: false
};

function block(config: string, name: string): string {
    const start = config.indexOf(`    ${name}:\n`);
    if (start < 0) return "";
    const rest = config.slice(start + 1);
    const end = rest.search(/\n {4}\S/);
    return end < 0 ? rest : rest.slice(0, end);
}

function render(routes: (AppRoute | null)[]): string {
    return renderDynamicConfig(routes.filter((entry): entry is AppRoute => entry !== null));
}

describe("siteRoute", () => {
    it("is built only once the name has resolved here, and only while switched on", () => {
        expect(siteRoute(site({ dnsOkAt: null }), CONTEXT)).toBeNull();
        expect(siteRoute(site({ enabled: false }), CONTEXT)).toBeNull();
        expect(siteRoute(site(), CONTEXT)).not.toBeNull();
    });

    it("is dropped when the stored origin is not a usable address", () => {
        expect(siteRoute(site({ originUrl: "not an origin" }), CONTEXT)).toBeNull();
    });

    it("dials the foreign origin by its own scheme and port, never the host's own", () => {
        const route = siteRoute(site({ originUrl: "http://203.0.113.10:8080", tlsMode: "flexible" }), CONTEXT);
        expect(route?.dialHost).toBe("203.0.113.10");
        expect(route?.dialPort).toBe(8080);
        expect(route?.origin).toEqual({ scheme: "http", verify: false, minTls: "1.2" });
        expect(route?.id.startsWith("site-")).toBe(true);
    });

    it("brackets an IPv6 origin and falls back to 1.2 for an unknown TLS floor", () => {
        const route = siteRoute(site({ originUrl: "https://[2001:db8::1]:443", minTls: "9.9" }), CONTEXT);
        expect(route?.dialHost).toBe("[2001:db8::1]");
        expect(route?.origin?.minTls).toBe("1.2");
    });

    it("verifies the origin's certificate only in strict mode", () => {
        expect(siteRoute(site({ tlsMode: "strict" }), CONTEXT)?.origin?.verify).toBe(true);
        expect(siteRoute(site({ tlsMode: "full" }), CONTEXT)?.origin?.verify).toBe(false);
    });

    it("carries the site's own edge settings through the same parser a service uses", () => {
        const route = siteRoute(site({ edgeConfig: JSON.stringify({ rateLimit: { average: 5, burst: 10 } }) }), CONTEXT);
        expect(route?.edge).toEqual(parseAppEdgeConfig(JSON.stringify({ rateLimit: { average: 5, burst: 10 } })));
    });
});

describe("a protected site on the edge", () => {
    it("states an explicit rank and the certificate resolver, like every app router", () => {
        const config = render([siteRoute(site(), CONTEXT)]);
        const router = block(config, "polaris-app-site-0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001");
        expect(router).toContain("priority: 40");
        expect(router).toContain("certResolver: letsencrypt");
        expect(router).toContain("options: polaris-site-tls12");
        expect(router).toContain("www.example.com");
    });

    it("sends the origin over HTTPS through the transport that matches the mode", () => {
        const full = render([siteRoute(site({ tlsMode: "full" }), CONTEXT)]);
        expect(full).toContain('url: "https://203.0.113.10:443"');
        expect(full).toContain("serversTransport: polaris-site-full");
        expect(full).toMatch(/polaris-site-full:\n\s+insecureSkipVerify: true/);

        const strict = render([siteRoute(site({ tlsMode: "strict" }), CONTEXT)]);
        expect(strict).toContain("serversTransport: polaris-site-strict");
        expect(strict).toMatch(/polaris-site-strict:\n\s+insecureSkipVerify: false/);
    });

    it("sends a flexible origin as plain HTTP with no transport", () => {
        const config = render([siteRoute(site({ originUrl: "http://203.0.113.10:80", tlsMode: "flexible" }), CONTEXT)]);
        expect(config).toContain('url: "http://203.0.113.10:80"');
        expect(config).not.toContain("serversTransport");
        expect(config).not.toContain("serversTransports");
    });

    it("holds visitors to the chosen TLS floor, once per version however many sites use it", () => {
        const config = render([
            siteRoute(site({ minTls: "1.3" }), CONTEXT),
            siteRoute(site({ id: "0190aaaa-bbbb-7ccc-8ddd-eeeeffff0002", hostname: "b.example.com", minTls: "1.3" }), CONTEXT),
            siteRoute(site({ id: "0190aaaa-bbbb-7ccc-8ddd-eeeeffff0003", hostname: "c.example.com", minTls: "1.0" }), CONTEXT)
        ]);
        expect(config).toContain("minVersion: VersionTLS13");
        expect(config).toContain("minVersion: VersionTLS10");
        expect(config.match(/polaris-site-tls13:\n/g)).toHaveLength(1);
        expect(config).not.toContain("VersionTLS12");
    });

    it("renders nothing site-specific for a deployed service", () => {
        const config = render([
            { id: "d1", hostname: "shop.example.com", certResolver: "le", dialHost: "host.docker.internal", dialPort: 20001 }
        ]);
        expect(config).not.toContain("serversTransport");
        expect(config).not.toContain("polaris-site-tls");
        expect(config).toContain('url: "http://host.docker.internal:20001"');
    });
});

describe("probeDns", () => {
    function resolves(answers: string[], accepted: string[], target: string | null) {
        vi.mocked(publicA).mockResolvedValue(answers);
        vi.mocked(acceptedAddresses).mockResolvedValue(accepted);
        vi.mocked(publishableAddress).mockResolvedValue(target);
    }

    it("passes when the name answers with Polaris's address", async () => {
        resolves(["198.51.100.7"], [], "198.51.100.7");
        expect(await probeDns("www.example.com")).toEqual({ ok: true, detail: null });
    });

    it("accepts any of the addresses the instance answers on", async () => {
        resolves(["198.51.100.8"], ["198.51.100.8"], "198.51.100.7");
        expect((await probeDns("www.example.com")).ok).toBe(true);
    });

    it("stores why it failed as a code", async () => {
        resolves([], [], "198.51.100.7");
        expect(await probeDns("www.example.com")).toEqual({ ok: false, detail: "none" });
        resolves(["192.0.2.1"], [], "198.51.100.7");
        expect(await probeDns("www.example.com")).toEqual({ ok: false, detail: "elsewhere:192.0.2.1" });
        resolves(["198.51.100.7", "192.0.2.1"], [], "198.51.100.7");
        expect(await probeDns("www.example.com")).toEqual({ ok: false, detail: "partial:192.0.2.1" });
    });

    it("does not call it a mismatch when Polaris does not know its own address", async () => {
        resolves(["192.0.2.1"], [], null);
        expect(await probeDns("www.example.com")).toEqual({ ok: false, detail: "noAddress" });
    });
});

describe("origin status", () => {
    it("counts anything under 500 as the server being there", () => {
        expect(judgeOriginStatus(200)).toBeNull();
        expect(judgeOriginStatus(404)).toBeNull();
        expect(judgeOriginStatus(403)).toBeNull();
        expect(judgeOriginStatus(502)).toBe("status:502");
    });
});
describe("a tunnel-mode site on the edge", () => {
    const SHARE = "0190bbbb-cccc-7ddd-8eee-ffff00000009";
    const tunnel = (over: Partial<RoutableSite> = {}) =>
        site({ mode: "tunnel", originUrl: "http://10.0.0.5:3000", tlsMode: "flexible", shareId: SHARE, connectorOkAt: NOW, ...over });

    it("is published only once the connector was seen, and has a tunnel to dial", () => {
        expect(siteRoute(tunnel({ connectorOkAt: null }), CONTEXT)).toBeNull();
        expect(siteRoute(tunnel({ shareId: null }), CONTEXT)).toBeNull();
        expect(siteRoute(tunnel({ dnsOkAt: null }), CONTEXT)).toBeNull();
        expect(siteRoute(tunnel(), CONTEXT)).not.toBeNull();
    });

    it("dials the tunnel's public end, never the origin's own (private) address", () => {
        const route = siteRoute(tunnel(), CONTEXT);
        expect(route?.dialHost).toBe("wg-pub-ffff00000009");
        expect(route?.dialPort).toBe(8080);
        const config = render([route]);
        expect(config).toContain('url: "http://wg-pub-ffff00000009:8080"');
        expect(config).not.toContain("10.0.0.5");
    });

    it("keeps the explicit rank and the visitors' TLS floor", () => {
        const router = block(render([siteRoute(tunnel(), CONTEXT)]), "polaris-app-site-0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001");
        expect(router).toContain("priority: 40");
        expect(router).toContain("options: polaris-site-tls12");
    });

    it("never verifies a certificate against the tunnel's name", () => {
        const route = siteRoute(tunnel({ originUrl: "https://10.0.0.5:443", tlsMode: "strict" }), CONTEXT);
        expect(route?.origin?.verify).toBe(false);
        expect(render([route])).toContain("serversTransport: polaris-site-full");
    });
});

describe("tunnel origin status", () => {
    it("tells a tunnel that got no answer from an application error", () => {
        expect(judgeTunnelStatus(200)).toBeNull();
        expect(judgeTunnelStatus(404)).toBeNull();
        expect(judgeTunnelStatus(502)).toBe("tunnel:502");
        expect(judgeTunnelStatus(504)).toBe("tunnel:504");
        expect(judgeTunnelStatus(500)).toBe("status:500");
    });
});
