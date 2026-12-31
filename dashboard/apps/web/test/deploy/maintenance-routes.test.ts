/**
 * How a service's maintenance and its own words for being down are written into the
 * edge's file, and that neither touches any other route.
 */

import { describe, expect, it } from "vitest";
import { decodeGuardRule } from "@polaris/core/waf";
import { renderDynamicConfig, type AppRoute } from "@/lib/deploy/router";
import { downPagePath, parseAppEdgeConfig, VACANT_DOWN_PATH } from "@polaris/core";

const route = (overrides: Partial<AppRoute> = {}): AppRoute => ({
    id: "d1",
    hostname: "shop.example.com",
    certResolver: "le",
    dialHost: "web",
    dialPort: 3000,
    ...overrides
});
const ruleIn = (config: string) => decodeGuardRule(/X-Polaris-Waf: "([^"]+)"/.exec(config)?.[1]);

describe("a service in maintenance at the edge", () => {
    it("is put behind the guard, with its page in the rule", () => {
        const maintenance = { title: 'A "title"\nhere', message: "", allow: ["203.0.113.7"] };
        const config = renderDynamicConfig([route({ maintenance })]);
        expect(config).toContain("polaris-waf-guard");
        expect(ruleIn(config).maintenance).toEqual(maintenance);
        expect(config).not.toContain("title");
        expect(renderDynamicConfig([route()])).not.toContain("polaris-waf-guard");
    });
});

describe("a service with words of its own for being down", () => {
    const words = { title: "", message: "Call us" };
    const edge = parseAppEdgeConfig(JSON.stringify({ downPage: words }));
    const other = route({ id: "d2", hostname: "blog.example.com" });

    it("gets an error page of its own, and its neighbor keeps the shared one", () => {
        const config = renderDynamicConfig([route({ edge }), other], {
            vacantAvailable: true,
            wordsAvailable: true
        });
        expect(config).toContain(`query: "${downPagePath(words)}"`);
        expect(config).toMatch(/polaris-app-d1:\n[\s\S]*?middlewares: \[polaris-app-d1-down/);
        expect(config).toMatch(/polaris-app-d2:\n[\s\S]*?middlewares: \[polaris-vacant-errors/);
    });

    it("keeps the shared page with a guard that cannot read them", () => {
        const config = renderDynamicConfig([route({ edge })], { vacantAvailable: true });
        expect(config).not.toContain("polaris-app-d1-down");
        expect(config).toContain(`query: "${VACANT_DOWN_PATH}"`);
    });
});
