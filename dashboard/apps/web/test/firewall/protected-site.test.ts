/**
 * The pure half of protected sites: what a name and an origin are, how the two
 * encryption facts stay one fact, where onboarding stands, and what a DNS answer or a
 * presented certificate means. No database, no network.
 */

import { describe, expect, it } from "vitest";
import * as shape from "@/lib/firewall/protected-site";

const NOW = new Date("2026-12-21T10:00:00Z");

function facts(over: Partial<shape.SiteFacts> = {}): shape.SiteFacts {
    return {
        mode: "dns",
        enabled: true,
        dnsOkAt: null,
        certOkAt: null,
        originOkAt: null,
        liveAt: null,
        ...over
    };
}

describe("shape.normalizeSiteHostname", () => {
    it("takes what people paste: scheme, path, port, capitals, a trailing dot", () => {
        expect(shape.normalizeSiteHostname("  HTTPS://WWW.Example.COM:8443/shop?a=1#x ")).toBe("www.example.com");
        expect(shape.normalizeSiteHostname("example.com.")).toBe("example.com");
    });

    it("refuses what is not a name a record can point at", () => {
        for (const bad of ["", "localhost", "*.example.com", "203.0.113.10", "[::1]", "a_b.example.com", "-a.example.com", "example.123"]) {
            expect(shape.normalizeSiteHostname(bad), bad).toBeNull();
        }
        expect(shape.normalizeSiteHostname(`${"a".repeat(64)}.example.com`)).toBeNull();
    });
});

describe("shape.normalizeOrigin", () => {
    it("fills the scheme's default port and lowercases the host", () => {
        expect(shape.normalizeOrigin("Origin.Example.com")?.url).toBe("https://origin.example.com:443");
        expect(shape.normalizeOrigin("http://203.0.113.10")?.url).toBe("http://203.0.113.10:80");
        expect(shape.normalizeOrigin("https://203.0.113.10:8443")?.port).toBe(8443);
    });

    it("refuses what would silently be ignored", () => {
        for (const bad of ["", "ftp://x.example.com", "https://u:p@x.example.com", "https://x.example.com/admin", "https://x.example.com/?a=1", "https://x.example.com:99999"]) {
            expect(shape.normalizeOrigin(bad), bad).toBeNull();
        }
    });
});

describe("shape.reconcileOrigin", () => {
    const current = "https://origin.example.com:443";

    it("keeps both when nothing changes", () => {
        expect(shape.reconcileOrigin(current, "full", {})?.tlsMode).toBe("full");
    });

    it("re-schemes the origin when only the mode changes, and moves a default port with it", () => {
        const flexible = shape.reconcileOrigin(current, "full", { tlsMode: "flexible" });
        expect(flexible?.origin.url).toBe("http://origin.example.com:80");
        const custom = shape.reconcileOrigin("https://origin.example.com:8443", "full", { tlsMode: "flexible" });
        expect(custom?.origin.url).toBe("http://origin.example.com:8443");
    });

    it("picks the mode an origin's scheme implies when only the origin changes", () => {
        expect(shape.reconcileOrigin(current, "strict", { origin: "http://o.example.com" })?.tlsMode).toBe("flexible");
        expect(shape.reconcileOrigin("http://o.example.com:80", "flexible", { origin: "https://o.example.com" })?.tlsMode).toBe("full");
        expect(shape.reconcileOrigin(current, "strict", { origin: "https://other.example.com" })?.tlsMode).toBe("strict");
    });

    it("refuses an origin and a mode that disagree", () => {
        expect(shape.reconcileOrigin(current, "full", { origin: "http://o.example.com", tlsMode: "strict" })).toBeNull();
        expect(shape.reconcileOrigin(current, "full", { origin: "https://o.example.com", tlsMode: "flexible" })).toBeNull();
    });
});

describe("shape.protectedSiteInputSchema", () => {
    const ok = { hostname: " WWW.Example.com ", origin: "203.0.113.10:8443" };

    it("normalizes before it checks and settles the mode from the origin", () => {
        const parsed = shape.protectedSiteInputSchema.parse(ok);
        expect(parsed).toMatchObject({
            hostname: "www.example.com",
            mode: "dns",
            tlsMode: "full",
            minTls: "1.2"
        });
        expect(parsed.origin.url).toBe("https://203.0.113.10:8443");
        expect(shape.protectedSiteInputSchema.parse({ ...ok, origin: "http://203.0.113.10" }).tlsMode).toBe("flexible");
        expect(shape.defaultTlsMode("http")).toBe("flexible");
    });

    it("refuses an origin that is the site itself, a mismatched mode and unknown fields", () => {
        const issue = (input: unknown) => {
            const result = shape.protectedSiteInputSchema.safeParse(input);
            return result.success ? null : result.error.issues[0]?.message;
        };
        expect(issue({ hostname: "a.example.com", origin: "https://a.example.com" })).toBe("loop");
        expect(issue({ ...ok, tlsMode: "flexible" })).toBe("scheme");
        expect(issue({ ...ok, hostname: "nope" })).toBe("hostname");
        expect(issue({ ...ok, origin: "" })).toBe("origin");
        expect(issue({ ...ok, extra: 1 })).not.toBeNull();
    });
});

describe("onboarding state machine", () => {
    it("starts on the record and routes nothing", () => {
        const progress = shape.siteProgress(facts());
        expect(progress.current).toBe("dns");
        expect(progress.routed).toBe(false);
        expect(progress.state).toBe("setup");
    });

    it("moves one step per proof, in order", () => {
        const dns = shape.siteProgress(facts({ dnsOkAt: NOW }));
        expect(dns.current).toBe("certificate");
        expect(dns.routed).toBe(true);
        const cert = shape.siteProgress(facts({ dnsOkAt: NOW, certOkAt: NOW }));
        expect(cert.current).toBe("origin");
        const origin = shape.siteProgress(facts({ dnsOkAt: NOW, certOkAt: NOW, originOkAt: NOW }));
        expect(origin.current).toBe("live");
        expect(origin.state).toBe("setup");
        const live = shape.siteProgress(facts({ dnsOkAt: NOW, certOkAt: NOW, originOkAt: NOW, liveAt: NOW }));
        expect(live.state).toBe("live");
        expect(live.current).toBe("live");
    });

    it("never routes a name that has not resolved here, and stops routing when switched off", () => {
        expect(shape.siteProgress(facts({ certOkAt: NOW })).routed).toBe(false);
        const off = shape.siteProgress(facts({ dnsOkAt: NOW, liveAt: NOW, enabled: false }));
        expect(off.routed).toBe(false);
        expect(off.state).toBe("off");
    });

    it("does not let a link skip ahead of what is proven", () => {
        const progress = shape.siteProgress(facts({ dnsOkAt: NOW }));
        expect(shape.stepReachable(progress, "dns")).toBe(true);
        expect(shape.stepReachable(progress, "certificate")).toBe(true);
        expect(shape.stepReachable(progress, "origin")).toBe(false);
        expect(shape.stepReachable(progress, "live")).toBe(false);
    });
});

describe("dns judgment", () => {
    const ours = ["198.51.100.7"];

    it("passes only when every answer is ours", () => {
        expect(shape.judgeDns(["198.51.100.7"], ours)).toEqual({ ok: true });
        expect(shape.judgeDns(["198.51.100.7", "198.51.100.7"], ours)).toEqual({ ok: true });
    });

    it("says which way it failed", () => {
        expect(shape.judgeDns([], ours)).toEqual({ ok: false, reason: "none" });
        expect(shape.judgeDns(["192.0.2.1"], ours)).toEqual({ ok: false, reason: "elsewhere", found: ["192.0.2.1"] });
        expect(shape.judgeDns(["198.51.100.7", "192.0.2.1"], ours)).toEqual({
            ok: false,
            reason: "partial",
            found: ["192.0.2.1"]
        });
    });

    it("round-trips a verdict through the code that is stored", () => {
        expect(shape.encodeDetail({ ok: true })).toBeNull();
        expect(shape.encodeDetail({ ok: false, reason: "none" })).toBe("none");
        const stored = shape.encodeDetail({ ok: false, reason: "elsewhere", found: ["192.0.2.1", "192.0.2.2"] });
        expect(stored).toBe("elsewhere:192.0.2.1,192.0.2.2");
        expect(shape.decodeDetail(stored)).toEqual({ reason: "elsewhere", found: ["192.0.2.1", "192.0.2.2"] });
        expect(shape.decodeDetail("none")).toEqual({ reason: "none", found: [] });
        expect(shape.decodeDetail(null)).toBeNull();
    });

    it("hands the registrar the exact record", () => {
        expect(shape.dnsInstruction("www.example.com", "198.51.100.7")).toEqual({
            type: "A",
            name: "www.example.com",
            value: "198.51.100.7"
        });
    });
});

describe("certificate judgment", () => {
    const good = {
        authorized: true,
        names: ["www.example.com"],
        issuer: "R11 Let's Encrypt",
        validTo: new Date("2027-03-01T00:00:00Z")
    };

    it("accepts a trusted certificate that names the site", () => {
        expect(shape.judgeCertificate("www.example.com", good, NOW)).toEqual({ ok: true, validTo: good.validTo });
    });

    it("tells a connect failure, the edge's placeholder, a wrong name and an untrusted one apart", () => {
        const reason = (presented: Parameters<typeof shape.judgeCertificate>[1]) => {
            const verdict = shape.judgeCertificate("www.example.com", presented, NOW);
            return verdict.ok ? "ok" : verdict.reason;
        };
        expect(reason(null)).toBe("unreachable");
        expect(reason({ ...good, issuer: "TRAEFIK DEFAULT CERT" })).toBe("default");
        expect(reason({ ...good, names: ["other.example.com"] })).toBe("name");
        expect(reason({ ...good, authorized: false })).toBe("untrusted");
        expect(reason({ ...good, validTo: new Date("2026-01-01T00:00:00Z") })).toBe("untrusted");
    });

    it("lets a wildcard cover exactly one label", () => {
        expect(shape.certNameCovers("*.example.com", "www.example.com")).toBe(true);
        expect(shape.certNameCovers("*.example.com", "a.b.example.com")).toBe(false);
        expect(shape.certNameCovers("*.example.com", "example.com")).toBe(false);
    });
});
describe("tunnel mode", () => {
    const ok = { hostname: "a.example.com", origin: "http://localhost:3000", mode: "tunnel" };

    it("goes through the connector first, then the same steps a record does", () => {
        const base = { mode: "tunnel" };
        expect(shape.stepsFor("tunnel")).toEqual(["method", "connector", "dns", "certificate", "origin", "live"]);
        expect(shape.stepsFor("dns")).not.toContain("connector");
        expect(shape.siteProgress(facts(base)).current).toBe("connector");
        const connected = shape.siteProgress(facts({ ...base, connectorOkAt: NOW }));
        expect(connected.current).toBe("dns");
        expect(shape.siteProgress(facts({ ...base, connectorOkAt: NOW, dnsOkAt: NOW })).current).toBe("certificate");
        const live = shape.siteProgress(
            facts({ ...base, connectorOkAt: NOW, dnsOkAt: NOW, certOkAt: NOW, originOkAt: NOW, liveAt: NOW })
        );
        expect(live.state).toBe("live");
    });

    it("publishes the route only when the name resolves here and the connector was seen", () => {
        const base = { mode: "tunnel" };
        expect(shape.siteProgress(facts({ ...base, dnsOkAt: NOW })).routed).toBe(false);
        expect(shape.siteProgress(facts({ ...base, connectorOkAt: NOW })).routed).toBe(false);
        expect(shape.siteProgress(facts({ ...base, dnsOkAt: NOW, connectorOkAt: NOW })).routed).toBe(true);
        expect(shape.siteProgress(facts({ ...base, dnsOkAt: NOW, connectorOkAt: NOW, enabled: false })).routed).toBe(false);
        // A record-mode site has no connector to wait for.
        expect(shape.siteProgress(facts({ dnsOkAt: NOW })).routed).toBe(true);
    });

    it("does not let a link skip the connector, nor open it on a record-mode site", () => {
        const tunnel = shape.siteProgress(facts({ mode: "tunnel" }));
        expect(shape.stepReachable(tunnel, "connector")).toBe(true);
        expect(shape.stepReachable(tunnel, "dns")).toBe(false);
        expect(shape.stepReachable(shape.siteProgress(facts()), "connector")).toBe(false);
    });

    it("takes a private origin, which is the point, but only one the connector can dial", () => {
        const parsed = shape.protectedSiteInputSchema.safeParse(ok);
        expect(parsed.success && parsed.data.origin.host).toBe("localhost");
        const priv = shape.protectedSiteInputSchema.safeParse({ ...ok, origin: "http://192.168.1.20:8080" });
        expect(priv.success).toBe(true);
        const v6 = shape.protectedSiteInputSchema.safeParse({ ...ok, origin: "http://[fd00::1]:80" });
        expect(v6.success ? null : v6.error.issues[0]?.message).toBe("target");
    });

    it("refuses strict encryption, which has no name to verify against", () => {
        const strict = shape.protectedSiteInputSchema.safeParse({ ...ok, origin: "https://app.lan", tlsMode: "strict" });
        expect(strict.success ? null : strict.error.issues[0]?.message).toBe("strict");
        expect(shape.protectedSiteInputSchema.safeParse({ ...ok, origin: "https://app.lan", tlsMode: "full" }).success).toBe(true);
    });
});

describe("shape.isOwnAddress", () => {
    const own = ["198.51.100.7", "192.168.1.2", "polaris.example.net"];

    it("refuses Polaris's own addresses, names and internal services", () => {
        expect(shape.isOwnAddress("198.51.100.7", own)).toBe(true);
        expect(shape.isOwnAddress("Polaris.Example.NET", own)).toBe(true);
        expect(shape.isOwnAddress("postgres", own)).toBe(true);
        expect(shape.isOwnAddress("host.docker.internal", own)).toBe(true);
        expect(shape.isOwnAddress("polaris-edge-guard", own)).toBe(true);
        expect(shape.isOwnAddress("wg-pub-0123456789ab", own)).toBe(true);
        expect(shape.isOwnAddress("db.corp.internal", own)).toBe(true);
    });

    it("lets the origin's own machine and network through", () => {
        expect(shape.isOwnAddress("localhost", own)).toBe(false);
        expect(shape.isOwnAddress("127.0.0.1", own)).toBe(false);
        expect(shape.isOwnAddress("10.0.0.5", own)).toBe(false);
        expect(shape.isOwnAddress("nas.lan", own)).toBe(false);
    });
});
