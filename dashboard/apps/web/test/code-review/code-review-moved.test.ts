/**
 * Code review is a section of Polar: runs, orchestration, settings and setup
 * included. Nothing is left under Automations, and no redirect.
 */

import { join } from "node:path";
import { existsSync } from "node:fs";
import { APP_SECTIONS } from "@/lib/apps";
import config from "../../next.config.mjs";
import { describe, expect, it } from "vitest";
import { POLAR_SETTINGS_SECTIONS } from "@/lib/polar/settings-path";
import { CODE_REVIEW_PAGES, codeReviewPagePath } from "@/app/(app)/polar/code-review/pages";

describe("code review as a Polar section", () => {
    it("leaves no redirect behind: moved pages get their links fixed", async () => {
        const rules = await config.redirects();
        expect(
            rules.some((rule: { source: string }) =>
                rule.source.startsWith("/automations/code-review")
            )
        ).toBe(false);
    });

    it("has a page per part of the section, and none in the old places", () => {
        const app = join(process.cwd(), "src/app/(app)");
        expect(existsSync(join(app, "automations/code-review/page.tsx"))).toBe(false);
        expect(existsSync(join(app, "polar/settings/code-review"))).toBe(false);
        for (const page of CODE_REVIEW_PAGES) {
            const path = codeReviewPagePath(page).slice(1);
            expect(existsSync(join(app, path, "page.tsx"))).toBe(true);
        }
        expect(existsSync(join(app, "automations/code-review"))).toBe(false);
        expect(existsSync(join(app, "polar/code-review/setup/page.tsx"))).toBe(true);
    });

    it("is found by search, and no longer listed under Automations", () => {
        expect(POLAR_SETTINGS_SECTIONS).not.toContain("code-review");
        const polar = APP_SECTIONS.polar?.map((section) => section.href) ?? [];
        for (const path of ["", "/runs", "/orchestration", "/settings", "/setup"])
            expect(polar).toContain(`/polar/code-review${path}`);
        const automations = APP_SECTIONS.automations?.map((section) => section.href) ?? [];
        expect(automations.filter((href) => href.includes("code-review"))).toEqual([]);
    });
});
