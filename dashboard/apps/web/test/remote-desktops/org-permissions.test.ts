/**
 * An organization's role editor lists what each app's roles may do once the
 * app's code has loaded (BUG-0379): Remote desktops, Finance, Hospitality and
 * Places register their `orgPermissionDefs`, so a role can be given access to
 * the organization's computers.
 */

import { describe, expect, it } from "vitest";
import * as core from "@polaris/core";

describe("apps' organization permissions", () => {
    it("are registered when each app's code loads", async () => {
        await import("@polaris-app/remote-desktops/src/lib/share-subjects");
        await import("@polaris-app/finance/src/lib/org-permissions");
        await import("@polaris-app/hospitality/src/lib/org-permissions");
        await import("../../../places/src/lib/org-permissions");
        const keys = core.appOrgPermissions().map((definition) => definition.key);
        expect(keys).toEqual(
            expect.arrayContaining([
                "remote-desktops.view",
                "remote-desktops.connect",
                "remote-desktops.manage",
                "finance.manage",
                "hospitality.manage",
                "places.manage"
            ])
        );
        const connect = core
            .appOrgPermissions()
            .find((definition) => definition.key === "remote-desktops.connect");
        expect(connect?.label["es-ES"]).toBe("Conectarse a los equipos remotos de la organización");
    });
});
