import { describe, expect, it } from "vitest";
import {
    ORG_ACCESS_APPS,
    ORG_ACCESS_LEVELS,
    ORG_PERMISSIONS,
    ORG_PERMISSION_META,
    ORG_SYSTEM_ROLES,
    hasOrgPermission,
    orgAccessKey,
    orgRoleSchema
} from "../../src/index.js";

describe("per-app organization access levels", () => {
    it("lists every level of every app in the catalog, with a label and its own area", () => {
        for (const app of ORG_ACCESS_APPS) {
            for (const level of ORG_ACCESS_LEVELS) {
                const key = orgAccessKey(app, level);
                expect(ORG_PERMISSIONS).toContain(key);
                const meta = ORG_PERMISSION_META[key as keyof typeof ORG_PERMISSION_META];
                expect(meta.label.length).toBeGreaterThan(0);
                expect(meta.area).not.toBe("Work");
            }
        }
    });

    it("lets a role be written with the new keys", () => {
        const parsed = orgRoleSchema.safeParse({ name: "Writers", slug: "writers", permissions: ["office.edit", "notes.view"] });
        expect(parsed.success).toBe(true);
    });

    it("implies the weaker levels of the same app and nothing of another", () => {
        expect(hasOrgPermission(["office.manage"], "office.edit")).toBe(true);
        expect(hasOrgPermission(["office.manage"], "office.view")).toBe(true);
        expect(hasOrgPermission(["office.edit"], "office.view")).toBe(true);
        expect(hasOrgPermission(["office.view"], "office.edit")).toBe(false);
        expect(hasOrgPermission(["office.manage"], "notes.view")).toBe(false);
        expect(hasOrgPermission(["*"], "tasks.manage")).toBe(true);
    });

    it("keeps what every existing role reached: the roster reads internal notes and tasks, never documents", () => {
        const member = ORG_SYSTEM_ROLES.member!.permissions;
        expect(hasOrgPermission(member, "notes.view")).toBe(true);
        expect(hasOrgPermission(member, "tasks.view")).toBe(true);
        expect(hasOrgPermission(member, "notes.edit")).toBe(false);
        expect(hasOrgPermission(member, "office.view")).toBe(false);
        // The guest role holds nothing implicitly.
        expect(hasOrgPermission(ORG_SYSTEM_ROLES.restricted!.permissions, "notes.view")).toBe(false);
        expect(hasOrgPermission(["notes.view"], "notes.view")).toBe(true);
    });

    it("leaves keys outside the per-app levels exact", () => {
        expect(hasOrgPermission(["deploy.manage"], "spaces.manage")).toBe(false);
        expect(hasOrgPermission(["org.read"], "activity.read")).toBe(false);
        expect(hasOrgPermission(["crm.companies.edit"], "crm.companies.view")).toBe(false);
    });
});
