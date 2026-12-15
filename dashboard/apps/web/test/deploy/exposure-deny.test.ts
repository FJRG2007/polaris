/**
 * What the edge refuses on every deployed app, whatever the app is.
 *
 * The deny list is one expression in `lib/deploy/exposure-deny.ts`, rendered into
 * a router of its own per route. Four things are pinned: the paths it refuses and
 * the ones it must leave alone, that the router outranks the app's own and carries
 * an explicit priority (an unranked router is ranked by the length of its rule)
 * below the next reserved band, that it answers 403 from the edge itself, and
 * that the source-map headers are stripped on the route.
 */

import { describe, expect, it } from "vitest";
import {
    EXPOSURE_DENY_MIDDLEWARE,
    EXPOSURE_DENY_PATH,
    EXPOSURE_DENY_STATUS,
    EXPOSURE_HEADERS_MIDDLEWARE,
    EXPOSURE_RANK_BUMP,
    exposureDenyDefinition,
    exposureHeadersDefinition
} from "@/lib/deploy/exposure-deny";

/** The edge's engine is RE2, whose `(?i)` flag is the `i` flag here. */
const denied = new RegExp(EXPOSURE_DENY_PATH.replace("(?i)", ""), "i");

describe("the paths the edge refuses", () => {
    it.each([
        "/.git",
        "/.git/config",
        "/.git/HEAD",
        "/sub/.git/config",
        "/.GIT/config",
        "/.svn/entries",
        "/.hg/store",
        "/.env",
        "/.env.local",
        "/.env.production",
        "/app/.env",
        "/.htpasswd",
        "/.htaccess",
        "/.npmrc",
        "/.aws/credentials",
        "/.DS_Store",
        "/static/js/main.js.map",
        "/main.css.MAP",
        "/index.php.bak",
        "/config.php.old",
        "/dump.sql",
        "/db_backup.sql",
        "/site.zip",
        "/www.tar",
        "/www.tar.gz",
        "/backup-2024.tgz",
        "/db.sqlite",
        "/index.php.swp",
        "/server-status",
        "/server-status/",
        "/server-info"
    ])("refuses %s", (path) => {
        expect(denied.test(path)).toBe(true);
    });

    it.each([
        "/",
        "/index.html",
        "/api/users",
        "/assets/app.js",
        "/.well-known/security.txt",
        "/.well-known/acme-challenge/token",
        "/sitemap.xml.gz",
        "/downloads/site.zip",
        "/blog/my.git-notes",
        "/environment",
        "/map",
        "/maps/world",
        "/mapping.json",
        "/tiles/world.map",
        "/levels/castle.map",
        "/release.zip",
        "/app.tar",
        "/dataset.sql",
        "/data.json.gz",
        "/downloads/db.sql"
    ])("leaves %s alone", (path) => {
        expect(denied.test(path)).toBe(false);
    });

    it("uses no backslash, which the rule's quoting would have to double", () => {
        expect(EXPOSURE_DENY_PATH).not.toContain("\\");
    });
});

describe("the source-map headers", () => {
    it("are removed by a shared middleware", () => {
        const definition = exposureHeadersDefinition();
        expect(definition).toContain(`${EXPOSURE_HEADERS_MIDDLEWARE}:`);
        expect(definition).toContain('SourceMap: ""');
        expect(definition).toContain('X-SourceMap: ""');
    });
});

describe("the refusal", () => {
    it("is an allow list nobody is on, which Traefik answers with 403 itself", () => {
        const definition = exposureDenyDefinition();
        expect(definition).toContain(`${EXPOSURE_DENY_MIDDLEWARE}:\n      ipAllowList:`);
        expect(definition).toContain('sourceRange: ["0.0.0.0/32"]');
        expect(EXPOSURE_DENY_STATUS).toBe(403);
    });
});

describe("the router in the edge file", async () => {
    // Imported on use: the router module reaches the whole core package.
    const { renderDynamicConfig } = await import("@/lib/deploy/router");
    const route = {
        id: "d1",
        hostname: "shop.example.com",
        certResolver: "le",
        dialHost: "web",
        dialPort: 3000
    };

    it("is written for every route, on its host, with an explicit rank above the app's", () => {
        const config = renderDynamicConfig([
            route,
            { ...route, id: "d2", hostname: "blog.example.com" }
        ]);
        for (const id of ["d1", "d2"]) {
            const block = config
                .slice(config.indexOf(`    polaris-app-${id}-exposure:`))
                .split("\n")
                .slice(0, 8)
                .join("\n");
            expect(block).toContain("PathRegexp(");
            expect(block).toContain("service: noop@internal");
            expect(block).toContain(`middlewares: [${EXPOSURE_DENY_MIDDLEWARE}]`);
            expect(block).toMatch(new RegExp(`priority: ${40 + EXPOSURE_RANK_BUMP}\\n`));
            expect(block).toContain("entryPoints: [websecure]");
        }
        expect(config).toContain("Host(`shop.example.com`) && PathRegexp(");
        expect(config).toContain("Host(`blog.example.com`) && PathRegexp(");
    });

    it("defines the refusing middleware once in the file", () => {
        const config = renderDynamicConfig([
            route,
            { ...route, id: "d2", hostname: "blog.example.com" }
        ]);
        expect(config.split(`    ${EXPOSURE_DENY_MIDDLEWARE}:\n      ipAllowList:`).length).toBe(2);
    });

    it("outranks every router of the app on the same host and stays under the reserved bands", () => {
        const ranksOf = (config: string, id: string): number[] =>
            [
                ...config.matchAll(
                    new RegExp(
                        `    polaris-app-${id}(-[a-z0-9-]+)?:\\n[\\s\\S]*?priority: (\\d+)`,
                        "g"
                    )
                )
            ]
                .filter((m) => m[1] !== "-exposure")
                .map((m) => Number(m[2]));
        const deny = (config: string, id: string): number =>
            Number(
                new RegExp(`    polaris-app-${id}-exposure:\\n[\\s\\S]*?priority: (\\d+)`).exec(
                    config
                )?.[1]
            );
        const local = renderDynamicConfig([route, { ...route, id: "d3", pathPrefix: "/app" }]);
        for (const id of ["d1", "d3"])
            expect(deny(local, "d1")).toBeGreaterThan(Math.max(...ranksOf(local, id)));
        expect(deny(local, "d3")).toBeLessThan(60);
        const pushed = renderDynamicConfig([{ ...route, pathPrefix: "/app" }], {
            routePriority: 100
        });
        expect(deny(pushed, "d1")).toBeLessThan(150);
    });

    it("keeps a path-prefixed app's deny inside that prefix", () => {
        const config = renderDynamicConfig([{ ...route, pathPrefix: "/app" }]);
        expect(config).toContain("PathPrefix(`/app`) && PathRegexp(");
    });

    it("strips the source-map headers on the app's own chain and not on the redirect", () => {
        const config = renderDynamicConfig([route]);
        expect(config).toMatch(
            /polaris-app-d1:\n[\s\S]*?middlewares: \[[^\]]*polaris-exposure-headers\]/
        );
        expect(config).toContain(`    ${EXPOSURE_HEADERS_MIDDLEWARE}:\n      headers:`);
        const http = config
            .slice(config.indexOf("    polaris-app-d1-http:"))
            .split("\n")
            .slice(0, 6)
            .join("\n");
        expect(http).not.toContain(EXPOSURE_HEADERS_MIDDLEWARE);
    });

    it("gives every router in the file an explicit priority", () => {
        const config = renderDynamicConfig([route]);
        const routers = config
            .slice(config.indexOf("  routers:"), config.indexOf("  services:"))
            .split(/\n(?=    \S)/)
            .slice(1);
        expect(routers.length).toBeGreaterThan(1);
        for (const block of routers) expect(block).toContain("priority:");
    });

    it("renders nothing for a name that is not a hostname, as before", () => {
        expect(renderDynamicConfig([{ ...route, hostname: "not a host" }])).toBe(
            renderDynamicConfig([])
        );
    });
});
