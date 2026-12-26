/** Every group a permission list draws belongs to an app with a mark of its own. */

import { hasAppLogo } from "@polaris/ui";
import { POLARIS_APPS } from "@/lib/apps";
import { describe, expect, it } from "vitest";
import { areaApp } from "@/lib/permission-labels";
import { SCOPE_GROUPS } from "@/lib/api-key-scopes";
import { knownPermissions, permissionMeta } from "@polaris/core";

const drawn = (id: string | null | undefined): boolean =>
    !!id && (hasAppLogo(id) || POLARIS_APPS.some((app) => app.id === id));

describe("permission groups", () => {
    it("draws an app's mark for every capability area, never an initial", () => {
        const areas = [...new Set(knownPermissions().map((one) => permissionMeta(one).area))];
        expect(areas.filter((area) => !drawn(areaApp(area)))).toEqual([]);
    });

    it("draws an app's mark for every API key scope group", () => {
        expect(
            SCOPE_GROUPS.filter((group) => !drawn(group.app ?? areaApp(group.title))).map(
                (group) => group.title
            )
        ).toEqual([]);
    });
});
