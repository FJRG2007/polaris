/**
 * The developer API's own hostname: what the edge is asked to route for it, what
 * the middleware lets through on it, and how its DNS is judged.
 *
 * The edge half is a file Traefik reads and nothing Polaris controls answers for,
 * so its shape is asserted here - parsed, with the priority that keeps it below
 * the guarded call path and above the host-less path prefixes. The middleware half
 * is what keeps the dashboard and its internal routes off the API host and session
 * cookies out of every call on it.
 */

import { parse } from "yaml";
import { NextRequest } from "next/server";
import { NO_ROUTES_FILE } from "@polaris/core";
import { join, relative, sep } from "node:path";
import { readdirSync, statSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { decodeGuardRule } from "@polaris/core/waf";
import { buildOpenApi } from "@/lib/api-docs/openapi";
import { apiHostDnsState } from "@/lib/api-host-status";
import { DOCUMENTED_ROUTES } from "@/lib/api-docs/routes";
import { API_HOST_HEADER, isApiHostPath } from "@/lib/api-host";

vi.mock("@polaris/db", () => ({ prisma: { setting: { findUnique: vi.fn(async () => null) } } }));

const { renderApiHostConfig, API_HOST_PRIORITY } = await import("@/lib/api-host-edge");
const { middleware } = await import("@/middleware");

interface Router {
    rule: string;
    priority: number;
    entryPoints: string[];
    middlewares?: string[];
    tls?: { certResolver?: string };
}

function routers(yaml: string): Record<string, Router> {
    return (parse(yaml) as { http: { routers: Record<string, Router> } }).http.routers;
}

describe("the API hostname at the edge", () => {
    it("routes nothing when no hostname is set", () => {
        expect(renderApiHostConfig(null)).toBe(NO_ROUTES_FILE);
    });

    it("routes the one name, stamped, with a public certificate", () => {
        const doc = parse(renderApiHostConfig("api.example.com"));
        const secure = doc.http.routers["polaris-api"] as Router;
        expect(secure.rule).toBe("Host(`api.example.com`)");
        expect(secure.entryPoints).toEqual(["websecure"]);
        expect(secure.tls?.certResolver).toBe("letsencrypt");
        expect(secure.middlewares?.at(-1)).toBe("polaris-api-stamp");
        expect(doc.http.middlewares["polaris-api-stamp"].headers.customRequestHeaders).toEqual({
            [API_HOST_HEADER]: "1"
        });
        expect(doc.http.services["polaris-api"].loadBalancer.servers[0].url).toBe(
            "http://web:3000"
        );
        const plain = doc.http.routers["polaris-api-http"] as Router;
        expect(plain.entryPoints).toEqual(["web"]);
        expect(plain.middlewares).toEqual(["polaris-api-redirect-https"]);
    });

    it("ranks above the host-less paths and below the guarded call path", () => {
        // 110 guarded call path, 100 `/api/deploy/ws` and `/livekit` on every name,
        // 50 the dashboard's names: an internal path must not answer on this host,
        // and this host must never take a guarded path's place.
        expect(API_HOST_PRIORITY).toBeGreaterThan(100);
        expect(API_HOST_PRIORITY).toBeLessThan(110);
        for (const router of Object.values(routers(renderApiHostConfig("api.example.com"))))
            expect(router.priority).toBe(API_HOST_PRIORITY);
    });

    it("carries Polaris's firewall rule, but never the browser check", () => {
        const doc = parse(
            renderApiHostConfig("api.example.com", {
                allow: ["203.0.113.0/24"],
                deny: ["198.51.100.7"],
                browserIntegrity: true,
                sqlInjectionProtection: true
            })
        );
        const secure = doc.http.routers["polaris-api"] as Router;
        expect(secure.middlewares).toEqual([
            "polaris-api-allow",
            "polaris-api-waf-ctx",
            "polaris-api-waf-guard",
            "polaris-api-stamp"
        ]);
        expect(doc.http.routers["polaris-api-http"].middlewares).toEqual([
            "polaris-api-allow",
            "polaris-api-redirect-https"
        ]);
        const encoded = doc.http.middlewares["polaris-api-waf-ctx"].headers.customRequestHeaders[
            "X-Polaris-Waf"
        ] as string;
        const rule = decodeGuardRule(encoded);
        expect(rule?.deny).toEqual(["198.51.100.7"]);
        expect(rule?.browserIntegrity).toBe(false);
        expect(rule?.sqlInjectionProtection).toBe(true);
    });
});

/** A documented path with every `{param}` filled in, as a caller would send it. */
function concrete(path: string): string {
    return path.replace(/\{[^}]+\}/g, "x1");
}

function routeFiles(dir: string, root: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return routeFiles(path, root);
        return name === "route.ts" ? [relative(root, path).split(sep).join("/")] : [];
    });
}

describe("what the API hostname serves", () => {
    it("serves every documented route", () => {
        const missing = DOCUMENTED_ROUTES.map((route) => concrete(route.path)).filter(
            (path) => !isApiHostPath(path)
        );
        expect(missing).toEqual([]);
        expect(isApiHostPath("/api/openapi.json")).toBe(true);
    });

    it("serves every route under /api/v1, documented or not yet", () => {
        const app = join(__dirname, "../../src/app");
        const files = routeFiles(join(app, "api/v1"), app);
        expect(files.length).toBeGreaterThan(0);
        for (const file of files) {
            const path = `/${file.replace(/\/route\.ts$/, "").replace(/\[\.{0,3}([^\]]+)\]/g, "x1")}`;
            expect(isApiHostPath(path), path).toBe(true);
        }
    });

    it("serves nothing else", () => {
        for (const path of [
            "/",
            "/admin/domains",
            "/account/api-keys",
            "/api/auth/session",
            "/api/admin/domains/overview",
            "/api/deploy/ws",
            "/api/v1",
            "/api/v10/x",
            "/api/mcpx",
            "/api/cli/sessions",
            "/_next/static/chunks/app.js",
            "/livekit/rtc"
        ]) {
            expect(isApiHostPath(path), path).toBe(false);
        }
    });
});

function request(path: string, init: { method?: string; headers?: Record<string, string> } = {}) {
    return new NextRequest(`https://api.example.com${path}`, {
        method: init.method ?? "GET",
        headers: { [API_HOST_HEADER]: "1", ...init.headers }
    });
}

describe("a request on the API hostname", () => {
    it("is a JSON 404 anywhere outside the API, the screens included", async () => {
        for (const path of ["/admin", "/polar", "/api/auth/session", "/api/polar/models", "/_next/static/x.js"]) {
            const response = middleware(request(path));
            expect(response.status, path).toBe(404);
            expect(await response.json()).toEqual({ error: "Not found" });
            expect(response.headers.get("access-control-allow-origin")).toBe("*");
        }
    });

    it("names the apps at its root", async () => {
        const response = middleware(request("/"));
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ apps: { polar: "/polar/v1" }, reference: "/api/openapi.json" });
    });

    it.each(["/api/v1/me", "/account/v1/me", "/polar/v1/models"])("reaches %s without its cookie, and with CORS", (path) => {
        const response = middleware(
            request(path, {
                headers: { cookie: "polaris.session_token=abc", authorization: "Bearer plk_x" }
            })
        );
        expect(response.status).toBe(200);
        const passed = (response.headers.get("x-middleware-override-headers") ?? "").split(",");
        expect(passed).toContain("authorization");
        expect(passed).not.toContain("cookie");
        expect(response.headers.get("x-middleware-request-cookie")).toBeNull();
        expect(response.headers.get("access-control-allow-origin")).toBe("*");
        expect(response.headers.get("access-control-allow-credentials")).toBeNull();
    });

    it("answers a preflight itself, with the headers it asked for", () => {
        const response = middleware(
            request("/api/v1/messages", {
                method: "OPTIONS",
                headers: {
                    origin: "https://tool.example.org",
                    "access-control-request-method": "POST",
                    "access-control-request-headers": "authorization, content-type, x-dedup-key"
                }
            })
        );
        expect(response.status).toBe(204);
        expect(response.headers.get("access-control-allow-headers")).toBe(
            "authorization, content-type, x-dedup-key"
        );
        expect(response.headers.get("access-control-allow-methods")).toContain("POST");
    });

    it("leaves the dashboard's own requests as they were", () => {
        const response = middleware(
            new NextRequest("https://polaris.example.com/admin", {
                headers: {
                    cookie: `polaris.session_token=abc; __Host-polaris.browser_mark=${"m".repeat(43)}`
                }
            })
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("x-middleware-request-cookie")).toBe(
            `polaris.session_token=abc; __Host-polaris.browser_mark=${"m".repeat(43)}`
        );
        expect(response.headers.get("x-middleware-request-x-polaris-path")).toBe("/admin");
        expect(response.headers.get("access-control-allow-origin")).toBeNull();
    });
});

describe("the API hostname's record", () => {
    const here = ["203.0.113.10"];

    it("is in place once the public resolvers answer this server", () => {
        expect(apiHostDnsState(["203.0.113.10"], here, "203.0.113.10", null).state).toBe("done");
    });

    it("is waiting when nothing answers for the name yet", () => {
        expect(apiHostDnsState([], here, "203.0.113.10", null).state).toBe("waiting");
    });

    it("is only propagating when the zone itself already answers this server", () => {
        const result = apiHostDnsState(["198.51.100.1"], here, "203.0.113.10", {
            addresses: ["203.0.113.10"],
            ttl: 300
        });
        expect(result).toEqual({ state: "propagating", waitSeconds: 300 });
    });

    it("is a conflict when the zone points the name elsewhere", () => {
        const result = apiHostDnsState(["198.51.100.1"], here, "203.0.113.10", {
            addresses: ["198.51.100.1"],
            ttl: 300
        });
        expect(result.state).toBe("conflict");
    });
});

describe("the OpenAPI document with an API hostname", () => {
    it("names the API host first and keeps the dashboard's address", () => {
        const doc = buildOpenApi(
            "https://api.example.com",
            DOCUMENTED_ROUTES,
            [],
            ["https://polaris.example.com"]
        );
        expect(doc.servers).toEqual([
            { url: "https://api.example.com" },
            { url: "https://polaris.example.com/api" }
        ]);
        const paths = doc.paths as Record<string, { servers?: unknown }>;
        expect(paths["/polar/v1/models"]).toBeDefined();
        expect(paths["/api/mcp"]!.servers).toEqual([{ url: "https://api.example.com" }, { url: "https://polaris.example.com" }]);
    });

    it("names one address when there is only one", () => {
        expect(buildOpenApi("https://polaris.example.com").servers).toEqual([
            { url: "https://polaris.example.com/api" }
        ]);
    });
});
