/**
 * The organization role editor groups permissions by the app they act in, under
 * that app's real name and mark - never a grab-bag heading ("Work") nobody can map
 * to an app. Display only: the stored keys are exactly what they were, so every
 * role written before the regrouping keeps exactly what it held.
 *
 * An app's own organization permissions name their group in its manifest; the
 * build refuses one without it (`scripts/app-manifest-rules.mjs`, tested in
 * `scripts/test/app-manifest-rules.test.mjs`).
 */

import { hasAppLogo } from "@polaris/ui";
import { POLARIS_APPS } from "@/lib/apps";
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { ORG_PERMISSIONS, ORG_PERMISSION_AREAS, ORG_PERMISSION_META } from "@polaris/core";
import { readAppPackage } from "../../../../scripts/app-package.mjs";

const DASHBOARD = new URL("../../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, DASHBOARD), "utf8");

const messages = (locale: string) =>
    JSON.parse(read(`apps/web/messages/${locale}/accountOrgs.json`)) as {
        roles: { areas: Record<string, string> };
    };

describe("organization permission groups", () => {
    it("keeps every stored key, so existing roles keep their access", () => {
        expect([...ORG_PERMISSIONS].sort()).toEqual(
            [
                "activity.read",
                "agents.manage",
                "automations.edit",
                "automations.manage",
                "automations.run",
                "deploy.manage",
                "domains.manage",
                "drive.manage",
                "mail.manage",
                "org.read",
                "people.manage",
                "polar.manage",
                "roles.manage",
                "settings.manage",
                "spaces.manage",
                "teams.manage",
                "vault.manage"
            ].sort()
        );
    });

    it("files every core permission under a declared group, and none under a grab-bag", () => {
        for (const permission of ORG_PERMISSIONS) {
            expect(ORG_PERMISSION_AREAS).toContain(ORG_PERMISSION_META[permission].area);
        }
        expect(ORG_PERMISSION_AREAS).not.toContain("Work");
        expect(ORG_PERMISSION_AREAS).not.toContain("General");
        expect(ORG_PERMISSION_AREAS[0]).toBe("Organization");
        // Sections of the Apps app are filed under Apps, never as apps of their own.
        for (const section of ["Deploy", "Domains", "Code"])
            expect(ORG_PERMISSION_AREAS).not.toContain(section);
        for (const permission of ["deploy.manage", "domains.manage", "agents.manage"] as const) {
            expect(ORG_PERMISSION_META[permission].area).toBe("Apps");
        }
    });

    it("draws each app group with a real app's mark", () => {
        const registry = new Set(POLARIS_APPS.map((app) => app.id));
        for (const permission of ORG_PERMISSIONS) {
            const { area, appIcon } = ORG_PERMISSION_META[permission];
            if (area === "Organization") {
                expect(appIcon).toBeNull();
                continue;
            }
            expect(appIcon, permission).toBeTruthy();
            expect(hasAppLogo(appIcon!) || registry.has(appIcon!), permission).toBe(true);
        }
    });

    it("names every group in each locale", () => {
        for (const locale of ["en-US", "es-ES"]) {
            const areas = messages(locale).roles.areas;
            for (const area of ORG_PERMISSION_AREAS) {
                expect(areas[area.toLowerCase()], `${locale}: ${area}`).toBeTruthy();
            }
        }
    });

    it("gives every bundled app's organization permissions one group, its own, in every locale", () => {
        const apps = readdirSync(new URL("apps/", DASHBOARD));
        let checked = 0;
        for (const name of apps) {
            let manifest: {
                polaris?: { orgPermissionDefs?: { key: string; area?: Record<string, string> }[] };
            };
            try {
                manifest = readAppPackage(new URL(`apps/${name}/package.json`, DASHBOARD));
            } catch {
                continue;
            }
            const defs = manifest.polaris?.orgPermissionDefs;
            if (!defs) continue;
            checked++;
            for (const def of defs) {
                expect(def.area?.["en-US"], `${name}: ${def.key}`).toBeTruthy();
                expect(def.area?.["es-ES"], `${name}: ${def.key}`).toBeTruthy();
            }
            expect(new Set(defs.map((def) => def.area?.["en-US"])).size, name).toBe(1);
        }
        expect(checked).toBeGreaterThan(0);
    });
});
