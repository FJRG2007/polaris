/**
 * Routes that open only to a client certificate: the edge asks the device for one, clears
 * whatever the visitor claims to hold, and hands what was proved to the guard.
 */

// @ts-expect-error - it ships no types.
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";
import { NO_WAF_PROTECTIONS } from "@polaris/core";
import { decodeGuardRule } from "@polaris/core/waf";
import { renderDynamicConfig, type AppRoute } from "@/lib/deploy/router";

const CA = "-----BEGIN CERTIFICATE-----\nAAAA+/=\n-----END CERTIFICATE-----\n";

interface Rendered {
    http: {
        routers: Record<string, { tls?: { options?: string }; middlewares?: string[] }>;
        middlewares: Record<
            string,
            { headers?: { customRequestHeaders?: Record<string, string> }; passTLSClientCert?: unknown }
        >;
    };
    tls?: { options: Record<string, { minVersion: string; clientAuth?: unknown }> };
}

const plain: AppRoute = {
    id: "d1",
    hostname: "shop.example.com",
    certResolver: "le",
    dialHost: "host.docker.internal",
    dialPort: 20001
};
const asking: AppRoute = {
    ...plain,
    deny: ["203.0.113.9"],
    protections: { ...NO_WAF_PROTECTIONS, clientCert: true },
    clientCertScopes: ["project:p1"]
};
const render = (routes: AppRoute[], clientCa: string | undefined = CA) =>
    load(renderDynamicConfig(routes, clientCa ? { clientCa } : {})) as Rendered;

describe("a route that asks for a client certificate", () => {
    it("has the device asked for one the authority signed", () => {
        const { http, tls } = render([asking]);
        expect(http.routers["polaris-app-d1"]?.tls?.options).toBe("polaris-client-cert12");
        expect(tls?.options["polaris-client-cert12"]).toEqual({
            minVersion: "VersionTLS12",
            clientAuth: { caFiles: [CA], clientAuthType: "VerifyClientCertIfGiven" }
        });
    });

    it("clears the visitor's own claim before the proved one is written and read", () => {
        const { http } = render([asking]);
        const chain = http.routers["polaris-app-d1"]?.middlewares ?? [];
        const [clear, pass, guard] = [
            "polaris-client-cert-clear",
            "polaris-client-cert-pass",
            "polaris-waf-guard"
        ].map((name) => chain.indexOf(name));
        expect(clear).toBeGreaterThanOrEqual(0);
        expect(pass).toBeGreaterThan(clear!);
        expect(guard).toBeGreaterThan(pass!);
        expect(http.middlewares["polaris-client-cert-clear"]?.headers?.customRequestHeaders).toEqual({
            "X-Forwarded-Tls-Client-Cert": ""
        });
        expect(http.middlewares["polaris-client-cert-pass"]?.passTLSClientCert).toEqual({ pem: true });
    });

    it("tells the guard whose certificates are good", () => {
        const { http } = render([asking]);
        const header =
            http.middlewares["polaris-app-d1-waf-ctx"]?.headers?.customRequestHeaders?.["X-Polaris-Waf"];
        expect(decodeGuardRule(header)).toMatchObject({
            clientCert: ["project:p1"],
            deny: ["203.0.113.9"]
        });
    });

    it("gives every route of the name the same option, or the edge would ask nobody", () => {
        const { http } = render([asking, { ...plain, id: "d2", pathPrefix: "/api" }]);
        const asked = Object.entries(http.routers).filter(([, router]) => router.tls);
        expect(asked.length).toBeGreaterThan(2);
        for (const [, router] of asked) expect(router.tls?.options).toBe("polaris-client-cert12");
    });

    it("leaves other names alone", () => {
        const { http, tls } = render([plain]);
        expect(http.routers["polaris-app-d1"]?.tls?.options).toBeUndefined();
        expect(tls).toBeUndefined();
    });

    it("keeps the oldest version of a site hosted elsewhere", () => {
        const origin = { scheme: "https", verify: true, minTls: "1.3" } as const;
        const { tls } = render([{ ...asking, origin }]);
        expect(Object.keys(tls?.options ?? {})).toEqual(["polaris-client-cert13"]);
        expect(tls?.options["polaris-client-cert13"]?.minVersion).toBe("VersionTLS13");
    });

    it("stays closed with no authority to ask with", () => {
        const { http, tls } = render([asking], "");
        expect(tls).toBeUndefined();
        const header =
            http.middlewares["polaris-app-d1-waf-ctx"]?.headers?.customRequestHeaders?.["X-Polaris-Waf"];
        expect(decodeGuardRule(header).clientCert).toEqual(["project:p1"]);
    });
});
