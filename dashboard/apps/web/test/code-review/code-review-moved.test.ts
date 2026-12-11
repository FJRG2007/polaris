/**
 * Code review moved from Automations into Polar's settings: the old address
 * lands on the new page before anything is drawn, no page is left behind to
 * shadow it, search still finds it, and its runs, orchestration and
 * detailed settings stay where they were.
 */

import { join } from "node:path";
import { existsSync } from "node:fs";
import { APP_SECTIONS } from "@/lib/apps";
import config from "../../next.config.mjs";
import { describe, expect, it } from "vitest";
import { POLAR_SETTINGS_SECTIONS, settingsSection } from "@/lib/polar/settings-path";

describe("the old code review address", () => {
    it("redirects to Polar's settings, temporarily", async () => {
        const rules = await config.redirects();
        expect(rules).toContainEqual({
            source: "/automations/code-review",
            destination: "/polar/settings/code-review",
            permanent: false
        });
        // Only the page itself: the screens beside it did not move.
        expect(rules.some((rule: { source: string }) => rule.source.startsWith("/automations/code-review/"))).toBe(false);
    });

    it("has no page left to shadow the redirect, and the new one exists", () => {
        const app = join(process.cwd(), "src/app/(app)");
        expect(existsSync(join(app, "automations/code-review/page.tsx"))).toBe(false);
        expect(existsSync(join(app, "polar/settings/code-review/page.tsx"))).toBe(true);
        for (const kept of ["runs", "orchestration", "settings", "setup"])
            expect(existsSync(join(app, "automations/code-review", kept, "page.tsx"))).toBe(true);
    });

    it("is a Polar settings page, found by search, and the screens beside it stay in Automations", () => {
        expect(POLAR_SETTINGS_SECTIONS).toContain("code-review");
        expect(APP_SECTIONS.polar?.map((section) => section.href)).toContain(settingsSection("code-review"));
        const hrefs = APP_SECTIONS.automations?.map((section) => section.href) ?? [];
        expect(hrefs).not.toContain("/automations/code-review");
        expect(hrefs).toContain("/automations/code-review/runs");
    });
});
