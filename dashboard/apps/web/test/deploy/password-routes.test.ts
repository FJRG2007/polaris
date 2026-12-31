/**
 * How a service's password reaches the edge: on every address it covers and no other,
 * the same from Polaris's own file and from another server's labels, and never handed
 * on to the app.
 */

import { describe, expect, it } from "vitest";
import { decodeGuardRule } from "@polaris/core/waf";
import { traefikLabels } from "@polaris/deploy";
import { renderDynamicConfig, type AppRoute } from "@/lib/deploy/router";
import { guardPassword, parseAppEdgeConfig, servicePasswordInputSchema } from "@polaris/core";

const HASH = `scrypt$16384$8$1$${"a".repeat(24)}$${"b".repeat(88)}`;
const stored = (change: object = {}) =>
    parseAppEdgeConfig(
        JSON.stringify({ password: { hash: HASH, scope: "all", open: ["/hooks"], ...change } })
    ).password;
const route = (overrides: Partial<AppRoute> = {}): AppRoute => ({
    id: "d1",
    hostname: "shop.example.com",
    certResolver: "le",
    dialHost: "web",
    dialPort: 3000,
    ...overrides
});

describe("a service with a password at the edge", () => {
    const password = guardPassword(stored(), false);

    it("is put behind the guard, which is the last to see what it is checked with", () => {
        const config = renderDynamicConfig([route({ password })]);
        const chain = /middlewares: \[([^\]]*waf-ctx[^\]]*)\]/.exec(config)?.[1]?.split(", ") ?? [];
        const at = (part: string) => chain.findIndex((name) => name.includes(part));
        expect(at("waf-ctx")).toBeLessThan(at("polaris-waf-guard"));
        expect(at("polaris-waf-guard")).toBeLessThan(at("waf-done"));
        expect(config).toContain('X-Polaris-Waf: ""');
        const rule = decodeGuardRule(/X-Polaris-Waf: "([^"]+)"/.exec(config)?.[1]);
        expect(rule).toMatchObject({
            password: { hash: HASH, open: ["/hooks"] },
            requireLogin: false
        });
        expect(renderDynamicConfig([route()])).not.toContain("waf-done");
    });

    it("is asked for by the labels a service carries on another server", () => {
        const labels = traefikLabels({
            serviceName: "web",
            network: "polaris",
            domains: [{ hostname: "shop.example.com", targetPort: 3000, certResolver: "le" }],
            waf: { password }
        });
        const rule =
            labels[
                "traefik.http.middlewares.web-waf-ctx.headers.customrequestheaders.X-Polaris-Waf"
            ];
        expect(decodeGuardRule(rule).password?.hash).toBe(HASH);
        const chain = Object.values(labels).find((value) => value.includes("waf-guard@docker"));
        expect(chain).toMatch(/waf-ctx@docker,polaris-waf-guard@docker,web-waf-done@docker/);
    });

    it("covers only previews when asked to", () => {
        const previews = stored({ scope: "previews" });
        expect(guardPassword(previews, false)).toBeUndefined();
        expect(guardPassword(previews, true)?.hash).toBe(HASH);
        expect(guardPassword(null, true)).toBeUndefined();
    });

    it("refuses paths that could mean another, and a stored one it cannot check", () => {
        const takes = (path: string) =>
            servicePasswordInputSchema.safeParse({ scope: "all", open: [path] }).success;
        expect(takes("/api/webhooks")).toBe(true);
        for (const path of ["/", "api", "/a//b", "/a/../b", "/a%2fb", "/a b", '/"'])
            expect([path, takes(path)]).toEqual([path, false]);
        expect(stored({ hash: "plain" })).toBeNull();
    });
});
