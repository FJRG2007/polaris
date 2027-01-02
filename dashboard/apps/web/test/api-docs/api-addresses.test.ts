/**
 * The one address shape, `/<app>/v1/...`: every public route has an app, the new
 * address leads to the old route and back, and the rewrites Next serves are the
 * table's.
 */

import { join, relative, sep } from "node:path";
import { readdirSync, statSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { DOCUMENTED_ROUTES } from "@/lib/api-docs/routes";
import nextConfig from "../../next.config.mjs";
import { urlTokenOf } from "@/lib/polar/compat/auth";
import { COMPAT_BODY_MAX } from "@/lib/polar/compat/run";
import { API_ALIASES, aliasedRoute, canonicalApiPath, publicApiPath, publicApiUrl } from "@/lib/api-addresses";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/polar/access", () => ({ polarAccessFor: async () => ({ use: false }) }));

const APP = join(__dirname, "../../src/app");

function routeFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return routeFiles(path);
        return name === "route.ts" ? [relative(APP, path).split(sep).join("/")] : [];
    });
}

describe("the API address table", () => {
    it("names an app for every route under api/v1, v1beta, ollama and alerts", () => {
        const files = ["api/v1", "api/v1beta", "api/ollama", "api/alerts"].flatMap((dir) => routeFiles(join(APP, dir)));
        expect(files.length).toBeGreaterThan(0);
        for (const file of files) {
            const route = `/${file.replace(/\/route\.ts$/, "")}`;
            expect(publicApiPath(route, true), route).not.toBe(route);
        }
    });

    it("leads every documented route's new address back to it", () => {
        for (const { path } of DOCUMENTED_ROUTES) {
            if (path === "/api/mcp") continue;
            const own = publicApiPath(path, true);
            expect(own, path).not.toBe(path);
            expect(aliasedRoute(own)).toBe(path);
            expect(publicApiPath(path, false)).toBe(`/api${own}`);
            expect(canonicalApiPath(`/api${own}`)).toBe(path);
            expect(canonicalApiPath(path)).toBe(path);
        }
    });

    it("takes as large a body on the API's own hostname as the gateway reads", () => {
        const most = nextConfig.experimental?.middlewareClientMaxBodySize;
        expect(parseInt(String(most), 10) * 1024 * 1024).toBeGreaterThan(COMPAT_BODY_MAX);
    });

    it("gives no two routes one address", () => {
        const paths = API_ALIASES.map((alias) => alias.path);
        expect(new Set(paths).size).toBe(paths.length);
    });

    it("spells the addresses the way they are shown", () => {
        expect(publicApiUrl("/api/v1/chat/completions", "https://api.example.com", "https://polaris.example.com")).toBe(
            "https://api.example.com/polar/v1/chat/completions"
        );
        expect(publicApiUrl("/api/v1/deploy/projects", null, "https://polaris.example.com/")).toBe(
            "https://polaris.example.com/api/deploy/v1/projects"
        );
        expect(publicApiUrl("/api/mcp", null, "https://polaris.example.com")).toBe("https://polaris.example.com/api/mcp");
    });

    it("answers nothing internal, and no other app's resource", () => {
        for (const path of ["/polar/chat", "/polar/v1/sessions", "/deploy/v1/chat/completions", "/polar/v1", "/polar/models"])
            expect(aliasedRoute(path), path).toBeNull();
        expect(canonicalApiPath("/api/polar/models")).toBe("/api/polar/models");
    });

    it("finds a URL token in either shape", () => {
        for (const path of [
            "/api/v1/t/tok/models",
            "/api/ollama/t/tok",
            "/api/polar/v1/t/tok/models",
            "/api/polar/ollama/t/tok/api/tags",
            "/polar/v1/t/tok/chat/completions",
            "/polar/ollama/t/tok/api/chat"
        ])
            expect(urlTokenOf(`https://example.com${path}`), path).toBe("tok");
        expect(urlTokenOf("https://example.com/api/code/v1/t/tok")).toBeNull();
    });
});

describe("the rewrites Next serves", () => {
    it("are the table's, on both hosts", async () => {
        const rules = await nextConfig.rewrites!();
        const before = (rules as { beforeFiles: { source: string; destination: string; has?: unknown }[] }).beforeFiles;
        const dashboard = before.filter((rule) => !rule.has).map((rule) => [rule.source, rule.destination]);
        const apiHost = before.filter((rule) => rule.has).map((rule) => [rule.source, rule.destination]);
        expect(apiHost).toEqual(API_ALIASES.map((alias) => [`${alias.path}/:path*`, `${alias.route}/:path*`]));
        expect(dashboard).toEqual(API_ALIASES.map((alias) => [`/api${alias.path}/:path*`, `${alias.route}/:path*`]));
    });
});
