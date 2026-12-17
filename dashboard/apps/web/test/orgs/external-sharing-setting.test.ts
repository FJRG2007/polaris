/**
 * Managing the external sharing level, and what happens to grants to an
 * organization that is deleted.
 *
 * Both are read off the source: the action needs the whole account area to run,
 * and what matters is the order - the permission is checked on the server before
 * anything is written, and the audit entry carries the old and the new level.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "../../src");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");

describe("changing the level", () => {
    const source = read("app/(app)/account/organizations/actions.ts");
    const action = source.slice(source.indexOf("export async function setOrgExternalSharingAction"));
    const body = action.slice(0, action.indexOf("\n}\n"));

    it("validates the level with the shared schema", () => {
        expect(body).toContain("core.setExternalSharingSchema.safeParse");
    });

    it("checks the organization permission on the server before it writes", () => {
        const check = body.indexOf('requireOrgPermission(caller, orgId, "settings.manage")');
        const write = body.indexOf("writeOrgSharingLevel(");
        expect(check).toBeGreaterThan(-1);
        expect(write).toBeGreaterThan(check);
    });

    it("records the change with the previous and the new level, only when it changed", () => {
        expect(body).toContain('"org.sharing.level"');
        expect(body).toContain("from: previous");
        expect(body).toContain("previous !== parsed.data.level");
    });
});

describe("deleting an organization", () => {
    it("removes the Drive grants given to it", () => {
        const source = read("lib/orgs/org-service.ts");
        const body = source.slice(source.indexOf("export async function deleteOrg("));
        expect(body.slice(0, body.indexOf("\n}"))).toContain(
            'prisma.driveAcl.deleteMany({ where: { principalType: "org", principalId: orgId } })'
        );
    });
});
