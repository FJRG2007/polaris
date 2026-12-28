/**
 * A VPS reached on its public IP before it has a domain (BUG-0315): the edge
 * lets the address through only for the setup page and a browser holding the
 * access cookie the setup link hands out, the dashboard verifies that cookie,
 * and a domain closes the address again unless an administrator keeps it.
 */

import { parse } from "yaml";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderDashboardConfig } from "@/lib/domain-edge";
import { decidePublicIp, refusedLanguage, publicIpv4Host, signIpAccess, verifyIpAccess, IP_ACCESS_MAX_AGE_S } from "@/lib/public-ip-access-token";

const COMPOSE = readFileSync(new URL("../../../../docker/docker-compose.yml", import.meta.url), "utf8");

function labels(prefix: string): Map<string, string> {
    const found = new Map<string, string>();
    for (const line of COMPOSE.split("\n")) {
        const match = /^\s*-\s*"([^"=]+)=(.*)"\s*$/.exec(line);
        if (!match || !match[1].startsWith(prefix)) continue;
        found.set(match[1].slice(prefix.length), match[2]);
    }
    return found;
}

/** A compose label as Traefik reads it: YAML double-quoted, then `$$` is compose's `$`. */
const composeValue = (raw: string) => (parse(`"${raw}"`) as string).replace(/\$\$/g, "$");

const SECRET = "a-secret-that-is-long-enough-for-this";

describe("the access cookie", () => {
    it("verifies when this server signed it, and not otherwise", async () => {
        const value = await signIpAccess(SECRET, 1_000_000);
        expect(await verifyIpAccess(SECRET, value, 1_000_000)).toBe(true);
        expect(await verifyIpAccess("another-secret-of-enough-length", value, 1_000_000)).toBe(false);
        expect(await verifyIpAccess(SECRET, value.replace(/.$/, (last) => (last === "A" ? "B" : "A")), 1_000_000)).toBe(false);
        expect(await verifyIpAccess(SECRET, "v1.1000000.forged", 1_000_000)).toBe(false);
        expect(await verifyIpAccess(undefined, value, 1_000_000)).toBe(false);
        expect(await verifyIpAccess(SECRET, undefined, 1_000_000)).toBe(false);
    });

    it("runs out after its maximum age", async () => {
        const value = await signIpAccess(SECRET, 0);
        expect(await verifyIpAccess(SECRET, value, IP_ACCESS_MAX_AGE_S * 1000)).toBe(true);
        expect(await verifyIpAccess(SECRET, value, IP_ACCESS_MAX_AGE_S * 1000 + 1)).toBe(false);
    });
});

describe("a request the edge stamped as arriving on the public address", () => {
    const base = { setupToken: "tok", secret: SECRET, cookie: undefined, token: null };

    it("is refused anywhere but setup without the cookie", async () => {
        expect(await decidePublicIp({ ...base, path: "/oauth/login" })).toBe("refuse");
        expect(await decidePublicIp({ ...base, path: "/" })).toBe("refuse");
    });

    it("gets the cookie from the setup link with the right token, and only that", async () => {
        expect(await decidePublicIp({ ...base, path: "/oauth/setup", token: "tok" })).toBe("grant");
        expect(await decidePublicIp({ ...base, path: "/oauth/setup", token: "nope" })).toBe("pass");
        expect(await decidePublicIp({ ...base, path: "/oauth/setup", token: "tok", setupToken: undefined })).toBe("pass");
    });

    it("passes everywhere with a cookie that verifies", async () => {
        const cookie = await signIpAccess(SECRET);
        expect(await decidePublicIp({ ...base, path: "/admin/domains", cookie })).toBe("pass");
        expect(await decidePublicIp({ ...base, path: "/admin/domains", cookie: "v1.1.x" })).toBe("refuse");
    });
});

describe("which hosts count as the public address", () => {
    it("is a public IPv4 literal, never a name or a private address", () => {
        expect(publicIpv4Host("203.0.113.7")).toBe("203.0.113.7");
        expect(publicIpv4Host("203.0.113.7:443")).toBe("203.0.113.7:443");
        for (const host of ["192.168.1.2", "10.0.0.1", "172.20.0.1", "100.100.1.1", "127.0.0.1", "polaris.local", "1.2.3.4.sslip.io", "999.1.1.1"]) {
            expect(publicIpv4Host(host)).toBeNull();
        }
    });
});

describe("the edge", () => {
    const open = labels("traefik.http.routers.polaris-web-ip-open.");
    const openHttp = labels("traefik.http.routers.polaris-web-ip-open-http.");

    it("lets a public address through only for setup, the build's files, or the cookie", () => {
        const rule = composeValue(open.get("rule") ?? "");
        expect(rule).toContain("HostRegexp(`^[0-9]{1,3}(\\.[0-9]{1,3}){3}$`)");
        expect(rule).toContain("Path(`/oauth/setup`)");
        expect(rule).toContain("HeaderRegexp(`Cookie`, `(^|;\\s*)polaris\\.ip_access=`)");
        expect(openHttp.get("rule")).toBe(open.get("rule"));
    });

    it("stamps what it lets through, and redirects :80 to https", () => {
        expect(open.get("middlewares")).toBe("polaris-public-ip,polaris-retry");
        expect(labels("traefik.http.middlewares.polaris-public-ip.").get("headers.customrequestheaders.X-Polaris-Public-Ip")).toBe("1");
        expect(openHttp.get("middlewares")).toBe("polaris-redirect-https");
    });

    it("sits just above the allow-listed router and under every path router", () => {
        expect(open.get("priority")).toBe("11");
        expect(openHttp.get("priority")).toBe("11");
    });

    it("is closed by a domain, one step higher and to the domain, unless kept", () => {
        const closedFile = renderDashboardConfig(["polaris.example.org"]);
        const routers = (parse(closedFile) as { http: { routers: Record<string, { rule: string; priority: number; middlewares?: string[] }>; middlewares: Record<string, { redirectRegex?: { replacement: string } }> } }).http;
        const closed = routers.routers["polaris-dashboard-ip-closed"];
        expect(closed?.rule).toBe(composeValue(open.get("rule") ?? ""));
        expect(closed?.priority).toBe(12);
        expect(routers.routers["polaris-dashboard-ip-closed-http"]?.priority).toBe(12);
        expect(routers.middlewares["polaris-dashboard-to-domain"]?.redirectRegex?.replacement).toBe("https://polaris.example.org/");

        const kept = parse(renderDashboardConfig(["polaris.example.org"], undefined, { keepPublicIp: true })) as { http: { routers: Record<string, unknown> } };
        expect(Object.keys(kept.http.routers).some((name) => name.includes("ip-closed"))).toBe(false);
    });

    it("leaves the address open while there is no domain at all", () => {
        expect(renderDashboardConfig([])).toBe("# No routes.\n");
    });
});

describe("the refusal's language", () => {
    it("is the browser's first choice of the two shipped, English otherwise", () => {
        expect(refusedLanguage("es-ES,es;q=0.9,en;q=0.8")).toBe("es");
        expect(refusedLanguage("en-US,es;q=0.5")).toBe("en");
        expect(refusedLanguage("fr-FR,es;q=0.7,en;q=0.6")).toBe("es");
        expect(refusedLanguage("de-DE")).toBe("en");
        expect(refusedLanguage(null)).toBe("en");
    });
});
