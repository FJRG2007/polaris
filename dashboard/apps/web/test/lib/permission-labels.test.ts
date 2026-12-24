/**
 * Every permission area has an answer for its logo - an app the switcher draws
 * with one, or explicitly none - and the area's install requirement matches the
 * app the switcher only offers once it is installed.
 */

import { describe, expect, it } from "vitest";
import { hasAppLogo } from "@polaris/ui";
import {
    PERMISSION_META,
    PERMISSIONS,
    registerAppPermissions,
    retainAppPermissions
} from "@polaris/core";
import { POLARIS_APPS } from "@/lib/apps";
import { AREA_APPS, areaApp } from "@/lib/permission-labels";

const AREAS = [...new Set(PERMISSIONS.map((permission) => PERMISSION_META[permission].area))];

describe("AREA_APPS", () => {
    it("names every built-in area, and finds an app's own area from its permissions", () => {
        for (const area of AREAS) {
            const owned = PERMISSIONS.some(
                (permission) =>
                    PERMISSION_META[permission].area === area && PERMISSION_META[permission].app
            );
            if (!owned) expect(Object.hasOwn(AREA_APPS, area), area).toBe(true);
            const app = areaApp(area);
            if (app !== null) expect(hasAppLogo(app), `${area} -> ${app}`).toBe(true);
        }
    });

    it("lists each app under one area, so no two groups share a logo", () => {
        const seen = new Map<string, string>();
        for (const area of AREAS) {
            const app = areaApp(area);
            if (app === null) continue;
            expect(seen.get(app), `${area} and ${seen.get(app)} both draw ${app}`).toBeUndefined();
            seen.set(app, area);
        }
        expect(PERMISSION_META["alerts.topics"].area).toBe("Automations");
    });

    it("has no Sharing or Snippets area left", () => {
        expect(AREAS).not.toContain("Sharing");
        expect(AREAS).not.toContain("Snippets");
        expect(Object.keys(AREA_APPS)).not.toContain("Sharing");
        expect(Object.keys(AREA_APPS)).not.toContain("Snippets");
    });

    it("points each area at a switcher app, and none for an unknown area", () => {
        const ids = new Set(POLARIS_APPS.map((app) => app.id));
        for (const app of Object.values(AREA_APPS)) if (app) expect(ids.has(app), app).toBe(true);
        expect(areaApp("Work")).toBeNull();
    });

    it("draws each optional app's area with the logo it had when the list named them", () => {
        const before = {
            Calendar: "calendar",
            CRM: "crm",
            Translate: "translate",
            "Status pages": "status-pages",
            Games: "arcade",
            "Game servers": "games",
            Home: "home"
        };
        for (const [area, app] of Object.entries(before)) expect(areaApp(area), area).toBe(app);
        for (const area of Object.keys(before)) expect(Object.keys(AREA_APPS)).not.toContain(area);
    });

    it("finds an area registered from an app's manifest", () => {
        registerAppPermissions("hospitality", "Hospitality", [
            { key: "hospitality.use", label: "Use" }
        ]);
        try {
            expect(areaApp("Hospitality")).toBe("hospitality");
        } finally {
            retainAppPermissions([]);
        }
    });

    it("ties a permission to the same install the switcher waits for", () => {
        for (const permission of PERMISSIONS) {
            const { area, app } = PERMISSION_META[permission];
            const entry = POLARIS_APPS.find((one) => one.id === areaApp(area));
            if (entry?.requiresApp) expect(app, permission).toBe(entry.requiresApp);
        }
    });
});
