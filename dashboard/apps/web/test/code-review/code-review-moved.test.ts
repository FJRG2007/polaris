/**
 * Code review is a section of Polar, moved out of Automations and Polar's
 * settings: no page is left behind, the old addresses under Automations lead to
 * the section, and search finds it under Polar only.
 */

import { join } from "node:path";
import { existsSync } from "node:fs";
import { APP_SECTIONS } from "@/lib/apps";
import config from "../../next.config.mjs";
import { describe, expect, it } from "vitest";
import { POLAR_SETTINGS_SECTIONS } from "@/lib/polar/settings-path";
import { CODE_REVIEW_PAGES, codeReviewPagePath } from "@/app/(app)/polar/code-review/pages";

const app = join(process.cwd(), "src/app/(app)");

/** Where the first matching redirect sends an address, as Next picks it. */
async function follow(path: string): Promise<string | null> {
    for (const rule of await config.redirects()) {
        const [root, rest] = rule.source.split("/:path*");
        if (rest === undefined ? path !== rule.source : !path.startsWith(`${root}/`)) continue;
        if (!root.startsWith("/automations")) continue;
        return rule.destination.replace(":path*", path.slice(root.length + 1));
    }
    return null;
}

describe("code review as a Polar section", () => {
    it.each([
        ["", ""],
        ["/runs", "/runs"],
        ["/orchestration", "/orchestration"],
        ["/orchestration/compare/group-1", "/orchestration/compare/group-1"],
        ["/setup", "/setup"],
        ["/settings", "/defaults"]
    ])("leads /automations/code-review%s to its new address", async (from, to) => {
        expect(await follow(`/automations/code-review${from}`)).toBe(`/polar/code-review${to}`);
    });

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
