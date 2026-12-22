/**
 * Code review is Polar's, not an automation: every screen it has is under
 * Polar's settings, the old addresses under Automations lead there, and
 * Automations lists none of them.
 */

import { join } from "node:path";
import { existsSync } from "node:fs";
import { APP_SECTIONS } from "@/lib/apps";
import config from "../../next.config.mjs";
import { describe, expect, it } from "vitest";
import { POLAR_SETTINGS_SECTIONS, settingsSection } from "@/lib/polar/settings-path";

const PAGES = ["runs", "orchestration", "defaults", "setup"];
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

describe("code review in Polar settings", () => {
    it.each([
        ["", ""],
        ["/runs", "/runs"],
        ["/orchestration", "/orchestration"],
        ["/orchestration/compare/group-1", "/orchestration/compare/group-1"],
        ["/setup", "/setup"],
        ["/settings", "/defaults"]
    ])("leads /automations/code-review%s to its new address", async (from, to) => {
        expect(await follow(`/automations/code-review${from}`)).toBe(
            `/polar/settings/code-review${to}`
        );
    });

    it("leaves no page behind, and every one exists where it moved to", () => {
        expect(existsSync(join(app, "automations/code-review"))).toBe(false);
        for (const page of ["", ...PAGES])
            expect(existsSync(join(app, "polar/settings/code-review", page, "page.tsx"))).toBe(
                true
            );
    });

    it("is listed under Polar and never under Automations", () => {
        expect(POLAR_SETTINGS_SECTIONS).toContain("code-review");
        const polar = APP_SECTIONS.polar?.map((section) => section.href) ?? [];
        const root = settingsSection("code-review");
        for (const href of [root, ...PAGES.map((page) => `${root}/${page}`)])
            expect(polar).toContain(href);
        const automations = APP_SECTIONS.automations?.map((section) => section.href) ?? [];
        expect(automations.filter((href) => href.includes("code-review"))).toEqual([]);
    });
});
