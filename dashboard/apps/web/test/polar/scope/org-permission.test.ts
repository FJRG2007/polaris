/**
 * The organization permission that runs Polar's organization scope: filed
 * under Polar with Polar's mark, worded in every locale, held by the seeded
 * admin role through `*` and by nobody else until a role is given it, and the
 * only way into the organization's Polar screen.
 */

import * as core from "@polaris/core";
import { readFileSync } from "node:fs";
import { orgSubapp } from "@/lib/apps";
import { describe, expect, it } from "vitest";

const DASHBOARD = new URL("../../../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, DASHBOARD), "utf8");

describe("polar.manage", () => {
    it("is an organization permission filed under Polar", () => {
        expect(core.ORG_PERMISSIONS).toContain("polar.manage");
        expect(core.ORG_PERMISSION_META["polar.manage"]).toMatchObject({
            area: "Polar",
            appIcon: "polar"
        });
        expect(core.ORG_PERMISSION_AREAS).toContain("Polar");
    });

    it("is held by the admin role and by no other seeded role", () => {
        expect(core.hasOrgPermission([core.ALL_ORG_PERMISSIONS], "polar.manage")).toBe(true);
        for (const [name, role] of Object.entries(core.ORG_SYSTEM_ROLES)) {
            if (role?.permissions.includes(core.ALL_ORG_PERMISSIONS)) continue;
            expect(core.hasOrgPermission(role?.permissions ?? [], "polar.manage"), name).toBe(
                false
            );
        }
    });

    it("is worded in every locale, with its group", () => {
        for (const locale of ["en-US", "es-ES"]) {
            const messages = JSON.parse(read(`apps/web/messages/${locale}/accountOrgs.json`)) as {
                roles: { areas: Record<string, string>; permissions: Record<string, string> };
                polar: Record<string, string>;
            };
            expect(messages.roles.permissions.polarManage, locale).toBeTruthy();
            expect(messages.roles.areas.polar, locale).toBeTruthy();
            for (const key of [
                "title",
                "intro",
                "madeFor",
                "madeForHint",
                "keys",
                "tokens",
                "profiles",
                "failed"
            ]) {
                expect(messages.polar[key], `${locale}: polar.${key}`).toBeTruthy();
            }
        }
    });

    it("is what the rail asks for the organization's Polar screen", () => {
        const entry = orgSubapp("acme").sections.find(
            (section) => section.href === "/account/organizations/acme/polar"
        );
        expect(entry?.permission).toBe("polar.manage");
    });

    it("is what the screen itself asks for, so the rail and the page agree", () => {
        const page = read("apps/web/src/app/(app)/account/organizations/[slug]/polar/page.tsx");
        expect(page).toContain('requireOrgPage(slug, "polar.manage")');
    });
});
