/**
 * Code review is a section of Polar, moved out of Automations and Polar's
 * settings: no page is left behind, and search finds it under Polar only. The
 * old addresses are not forwarded (Polaris is in beta; in-app links moved).
 */

import { join } from "node:path";
import { existsSync } from "node:fs";
import { APP_SECTIONS } from "@/lib/apps";
import { describe, expect, it } from "vitest";
import { POLAR_SETTINGS_SECTIONS } from "@/lib/polar/settings-path";
import { CODE_REVIEW_PAGES, codeReviewPagePath } from "@/app/(app)/polar/code-review/pages";

const app = join(process.cwd(), "src/app/(app)");

describe("code review as a Polar section", () => {
    it("has a page per part of the section, and none in the old places", () => {
        expect(existsSync(join(app, "automations/code-review"))).toBe(false);
        expect(existsSync(join(app, "polar/settings/code-review"))).toBe(false);
        for (const page of [...CODE_REVIEW_PAGES.map(codeReviewPagePath), "/polar/code-review/setup"])
            expect(existsSync(join(app, page.slice(1), "page.tsx"))).toBe(true);
    });

    it("is listed under Polar and never under Automations", () => {
        expect(POLAR_SETTINGS_SECTIONS).not.toContain("code-review");
        const polar = APP_SECTIONS.polar?.map((section) => section.href) ?? [];
        for (const page of ["", "/runs", "/orchestration", "/defaults", "/setup"])
            expect(polar).toContain(`/polar/code-review${page}`);
        const automations = APP_SECTIONS.automations?.map((section) => section.href) ?? [];
        expect(automations.filter((href) => href.includes("code-review"))).toEqual([]);
    });
});
