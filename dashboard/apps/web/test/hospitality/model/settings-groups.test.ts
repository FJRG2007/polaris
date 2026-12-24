/**
 * Hospitality's Settings rail was one flat run of fourteen pages. They sit
 * under short headings now (Venue, Team, Floor, Sales, Devices, Data), declared once
 * in `SETTINGS_GROUPS` and mirrored by the manifest's section `group`, which
 * Polaris' rail turns into headings (`sectionGroups`).
 */

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveSubapp, sectionGroups } from "@/lib/apps";
import { SETTINGS_GROUPS, SETTINGS_PAGES, settingsGroup, settingsHref } from "@polaris-app/hospitality/src/model/settings-sections";

const navOf = (locale: string) =>
    JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../../messages/${locale}/nav.json`), "utf8")) as { labels: Record<string, string> };

describe("Hospitality settings groups", () => {
    it("puts every settings page in exactly one group, in the pages' own order", () => {
        const grouped = SETTINGS_GROUPS.flatMap((group) => group.pages);
        expect(grouped).toEqual([...SETTINGS_PAGES]);
        expect(new Set(grouped).size).toBe(grouped.length);
        for (const group of SETTINGS_GROUPS) expect(group.pages.length, group.name).toBeGreaterThan(0);
        for (const page of SETTINGS_PAGES) expect(SETTINGS_GROUPS.filter((group) => group.pages.includes(page)), page).toHaveLength(1);
    });

    it("names the group of each page, and refuses a page it does not know", () => {
        expect(settingsGroup("venue")).toBe("Venue");
        expect(settingsGroup("staff")).toBe("Team");
        expect(settingsGroup("printers")).toBe("Devices");
        expect(() => settingsGroup("nope" as never)).toThrow();
    });

    it("gives the rail the same groups, in the same order, translated in en-US and es-ES", () => {
        const sections = resolveSubapp("/hospitality/settings")!.sections;
        expect(sections.map((section) => section.href)).toEqual(SETTINGS_PAGES.map(settingsHref));
        expect(sections.map((section) => section.group)).toEqual(SETTINGS_PAGES.map(settingsGroup));
        for (const locale of ["en-US", "es-ES"]) {
            const labels = navOf(locale).labels;
            const rail = sectionGroups(sections, "Settings", (group) => labels[group] ?? group);
            expect(rail.map((group) => group.label)).toEqual(SETTINGS_GROUPS.map((group) => labels[group.name]));
            expect(rail.map((group) => group.items.length)).toEqual(SETTINGS_GROUPS.map((group) => group.pages.length));
            for (const group of SETTINGS_GROUPS) expect(labels[group.name], `${locale} ${group.name}`).toBeTruthy();
        }
    });
});
