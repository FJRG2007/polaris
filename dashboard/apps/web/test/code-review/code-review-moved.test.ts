/**
 * Code review is a section of Polar, moved out of Automations and Polar's settings: no redirect and no
 * page is left behind, search still finds it, and its runs, orchestration and
 * detailed settings stay where they were.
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
        for (const kept of ["runs", "orchestration", "settings", "setup"])
            expect(existsSync(join(app, "automations/code-review", kept, "page.tsx"))).toBe(true);
    });

    it("is found by search, and the screens beside it stay in Automations", () => {
        expect(POLAR_SETTINGS_SECTIONS).not.toContain("code-review");
        expect(APP_SECTIONS.polar?.map((section) => section.href)).toContain("/polar/code-review");
        const hrefs = APP_SECTIONS.automations?.map((section) => section.href) ?? [];
        expect(hrefs).not.toContain("/automations/code-review");
        expect(hrefs).toContain("/automations/code-review/runs");
    });
});
