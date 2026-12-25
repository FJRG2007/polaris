/**
 * The filter's screens are Router's (/router/filter): every one exists, the
 * navigation points at them, and the old addresses have no page or redirect.
 */

import { join } from "node:path";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import config from "../../next.config.mjs";
import { APP_SECTIONS, POLARIS_APPS, sectionOffered } from "@/lib/apps";

const SCREENS = ["", "/log", "/lists", "/devices", "/local-dns", "/settings"];
const filter = () =>
    (APP_SECTIONS.router ?? []).filter((section) => section.href.startsWith("/router/filter"));

describe("the filter inside Router", () => {
    it("has every screen under Router and none at the old address", () => {
        const app = join(process.cwd(), "src/app/(app)");
        expect(existsSync(join(app, "network-filter"))).toBe(false);
        for (const screen of SCREENS)
            expect(existsSync(join(app, `router/filter${screen}`, "page.tsx"))).toBe(true);
    });

    it("is what the navigation links to, as one group of Router's", () => {
        expect(filter().map((section) => section.href)).toEqual(
            SCREENS.map((screen) => `/router/filter${screen}`)
        );
        expect(filter().every((section) => section.group === "Filter")).toBe(true);
        expect(POLARIS_APPS.some((app) => app.id === "dns-blocker")).toBe(false);
    });

    it("keeps no redirect for the old address", async () => {
        const rules = (await config.redirects()) as { source: string; destination: string }[];
        const old = /network-filter|apps\/dns-blocker/;
        expect(rules.filter((rule) => old.test(rule.source + rule.destination))).toEqual([]);
    });

    it("offers a shared viewer the statistics screen alone", () => {
        const gate = { isAdmin: false, held: ["dns.filter"], installed: ["dns-blocker"] };
        const offered = (APP_SECTIONS.router ?? []).filter((one) => sectionOffered(one, gate));
        expect(offered.map((section) => section.href)).toEqual(["/router/filter"]);
    });

    it("offers an administrator only the first screen before the filter is enabled", () => {
        const gate = { isAdmin: true, held: [], installed: [] };
        expect(filter().filter((one) => sectionOffered(one, gate))).toHaveLength(1);
    });
});
