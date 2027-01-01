/**
 * Which permissions a list shows: those of every Polaris always, and an app's
 * only while it is installed. Sharing and snippets are filed under Drive.
 */

import { describe, expect, it } from "vitest";
import {
    ORG_PERMISSION_APPS,
    ORG_PERMISSIONS,
    appOrgPermissions,
    hasOrgPermission,
    knownOrgPermissions,
    orgRoleSchema,
    registerAppOrgPermissions,
    retainAppOrgPermissions,
    PERMISSION_APPS,
    PERMISSION_META,
    PERMISSIONS,
    hasPermission,
    listedOrgPermissions,
    listedPermissions,
    mergeRolePermissions
} from "../src/index.js";

describe("listedPermissions", () => {
    it("lists every permission when every app is installed", () => {
        expect(listedPermissions(PERMISSION_APPS)).toEqual([...PERMISSIONS]);
    });

    it("drops an uninstalled app's area and keeps the core ones", () => {
        const listed = listedPermissions(PERMISSION_APPS.filter((app) => app !== "status-pages"));
        expect(listed).not.toContain("status.manage");
        expect(
            listed.some((permission) => PERMISSION_META[permission].area === "Status pages")
        ).toBe(false);
        const none = listedPermissions([]);
        for (const area of ["Drive", "Management", "Apps", "Chat"]) {
            expect(none.some((permission) => PERMISSION_META[permission].area === area)).toBe(true);
        }
        expect(none).toContain("users.manage");
    });

    it("lists an app's permissions again once it is reinstalled, grants untouched", () => {
        const grants = mergeRolePermissions([["status.manage", "drive.read"]]);
        expect(listedPermissions([])).not.toContain("status.manage");
        expect(hasPermission(grants, "status.manage")).toBe(true);
        expect(listedPermissions(["status-pages"])).toContain("status.manage");
        expect(hasPermission(grants, "status.manage")).toBe(true);
        expect(hasPermission(grants, "drive.read")).toBe(true);
    });

    it("splits Mail between the mailbox (core) and the mail server app", () => {
        const none = listedPermissions([]);
        expect(none).toContain("mail.use");
        expect(none).not.toContain("mailserver.manage");
        expect(none).not.toContain("mailserver.send");
        expect(listedPermissions(["mail-server"])).toContain("mailserver.send");
    });

    it("lists an app's organization permissions only with the app installed", () => {
        // Polaris names none of its own after an app: the CRM's come from its manifest (BUG-0230).
        expect(ORG_PERMISSION_APPS).toEqual([]);
        registerAppOrgPermissions("crm", [
            { key: "crm.companies.edit", label: { "en-US": "Add and change companies" }, area: { "en-US": "CRM" } },
            { key: "people.manage", label: { "en-US": "Taking over a core one" } },
            { key: "crm.bad key", label: { "en-US": "Malformed" } }
        ]);
        registerAppOrgPermissions("other", [{ key: "crm.companies.edit", label: { "en-US": "Somebody else's" } }]);
        expect(listedOrgPermissions(["crm"])).toEqual([...ORG_PERMISSIONS, "crm.companies.edit"]);
        expect(listedOrgPermissions([]).some((permission) => permission.startsWith("crm."))).toBe(false);
        expect(knownOrgPermissions()).toContain("crm.companies.edit");
        expect(appOrgPermissions().map((one) => one.app)).toEqual(["crm"]);
        // A role keeps an absent app's grant, and the wildcard still reaches it.
        expect(orgRoleSchema.safeParse({ name: "Sales", slug: "sales", permissions: ["crm.people.edit"] }).success).toBe(true);
        expect(orgRoleSchema.safeParse({ name: "Sales", slug: "sales", permissions: ["nonsense"] }).success).toBe(false);
        expect(hasOrgPermission(["*"], "crm.companies.edit")).toBe(true);
        retainAppOrgPermissions([]);
        expect(knownOrgPermissions()).toEqual([...ORG_PERMISSIONS]);
    });
});

describe("permission areas", () => {
    it("files sharing, drop points and snippets under Drive, after the files", () => {
        const areas = new Set(Object.values(PERMISSION_META).map((meta) => meta.area));
        expect(areas.has("Sharing")).toBe(false);
        expect(areas.has("Snippets")).toBe(false);
        const drive = PERMISSIONS.filter(
            (permission) => PERMISSION_META[permission].area === "Drive"
        );
        expect(drive).toEqual([
            "drive.read",
            "drive.write",
            "drive.delete",
            "connections.manage",
            "shares.create",
            "shares.manage",
            "requests.create",
            "requests.manage",
            "snippets.read",
            "snippets.write"
        ]);
    });
});
