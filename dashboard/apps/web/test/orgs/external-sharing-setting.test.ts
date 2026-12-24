/**
 * Managing the external sharing level, and what happens to grants to an
 * organization that is deleted.
 *
 * The level is changed through its server action: the organization's own
 * permission is asked before anything is written, and the history carries the old
 * and the new level once, only when it changed. The grants are read off the
 * source.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const CALLER = "0190f7a0-0000-7000-8000-0000000000aa";
const ORG = "0190f7a0-0000-7000-8000-000000000001";

const state = vi.hoisted(() => ({
    held: [] as string[],
    level: "anyone",
    writes: [] as unknown[],
    audits: [] as Record<string, unknown>[]
}));

vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: CALLER, isAdmin: false }) }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/step-up", () => ({ anyStepUpProofSchema: {}, proveStepUp: async () => undefined }));
vi.mock("@/lib/step-up-gate", () => ({ stepUpRefusal: async () => null }));
vi.mock("@polaris/auth", () => ({
    createRequestAuth: () => ({}),
    canOn: async () => false,
    grantedResourceIds: async () => []
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@polaris/db", () => ({
    prisma: {
        organization: {
            findUnique: async () => ({ externalSharing: state.level }),
            update: async ({
                where,
                data
            }: {
                where: object;
                data: { externalSharing: string };
            }) => {
                state.writes.push({ where, data });
                state.level = data.externalSharing;
            }
        }
    }
}));
vi.mock("@/lib/audit-service", () => ({
    recordAudit: async (event: Record<string, unknown>) => {
        state.audits.push(event);
    }
}));
vi.mock("@/lib/orgs/org-service", () => {
    class OrgError extends Error {}
    class OrgAccessError extends OrgError {}
    return {
        OrgError,
        OrgAccessError,
        requireOrgPermission: async (actor: { id: string }, orgId: string, permission: string) => {
            if (actor.id !== CALLER || orgId !== ORG || !state.held.includes(permission)) {
                throw new OrgAccessError(`no ${permission}`);
            }
            return { isOwner: false, permissions: state.held };
        }
    };
});

const { setOrgExternalSharingAction } = await import("@/app/(app)/account/organizations/actions");

beforeEach(() => {
    state.held = ["org.read", "settings.manage"];
    state.level = "anyone";
    state.writes = [];
    state.audits = [];
});

describe("changing the level", () => {
    it("writes it and records the old and the new one, once", async () => {
        expect(await setOrgExternalSharingAction(ORG, "members")).toEqual({});
        expect(state.writes).toEqual([
            { where: { id: ORG }, data: { externalSharing: "members" } }
        ]);
        expect(state.audits).toHaveLength(1);
        expect(state.audits[0]).toMatchObject({
            actorId: CALLER,
            orgId: ORG,
            action: "org.sharing.level",
            metadata: { from: "anyone", to: "members" }
        });
    });

    it("refuses somebody on the roster who may not manage the settings", async () => {
        state.held = ["org.read", "people.manage", "drive.manage"];
        expect((await setOrgExternalSharingAction(ORG, "members")).error).toBeTruthy();
        expect(state.level).toBe("anyone");
        expect(state.writes).toEqual([]);
        expect(state.audits).toEqual([]);
    });

    it("writes and records nothing when the level is already that one", async () => {
        expect(await setOrgExternalSharingAction(ORG, "anyone")).toEqual({});
        expect(state.writes).toEqual([]);
        expect(state.audits).toEqual([]);
    });

    it.each(["everyone", "", null, { level: "members" }])(
        "refuses a level that is not one: %j",
        async (level) => {
            expect((await setOrgExternalSharingAction(ORG, level)).error).toBeTruthy();
            expect(state.writes).toEqual([]);
            expect(state.audits).toEqual([]);
        }
    );
});

const read = (path: string) => readFileSync(join(__dirname, "../../src", path), "utf8");

describe("deleting an organization", () => {
    it("removes the Drive grants given to it", () => {
        const source = read("lib/orgs/org-service.ts");
        const body = source.slice(source.indexOf("export async function deleteOrg("));
        expect(body.slice(0, body.indexOf("\n}"))).toContain(
            'prisma.driveAcl.deleteMany({ where: { principalType: "org", principalId: orgId } })'
        );
    });
});
