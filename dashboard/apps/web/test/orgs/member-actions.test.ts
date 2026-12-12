/**
 * A member's detail sheet at its entry points: every write takes running the
 * roster (`people.manage`), checked on the server whatever the screen offered;
 * what is switched on must be within the actor's own reach; nobody suspends
 * themselves; and each change is written to the organization's history naming
 * the member, which is what their sheet's history reads.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const MEMBER = "0190f7a0-0000-7000-8000-000000000002";
const ORG = "0190f7a0-0000-7000-8000-000000000001";

const state = vi.hoisted(() => ({
    caller: "0190f7a0-0000-7000-8000-0000000000aa",
    mayManage: true,
    withinOwn: true,
    calls: [] as string[],
    audits: [] as { action: string; metadata?: Record<string, unknown> }[]
}));

vi.mock("@/lib/session", () => ({
    requireUser: async () => ({ id: state.caller, isAdmin: false })
}));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/step-up", () => ({ anyStepUpProofSchema: {}, proveStepUp: async () => undefined }));
vi.mock("@/lib/step-up-gate", () => ({ stepUpRefusal: async () => null }));
vi.mock("@polaris/auth", () => ({
    createRequestAuth: () => ({}),
    canOn: async () => false,
    grantedResourceIds: async () => []
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/audit-service", () => ({
    recordAudit: async (event: { action: string; metadata?: Record<string, unknown> }) => {
        state.audits.push(event);
    }
}));
vi.mock("@/lib/orgs/org-service", () => {
    class OrgError extends Error {}
    class OrgAccessError extends OrgError {}
    return {
        OrgError,
        OrgAccessError,
        requireOrgPermission: async (_actor: unknown, _org: string, permission: string) => {
            if (!state.mayManage) throw new OrgAccessError(`no ${permission}`);
            return { isOwner: false, permissions: ["org.read", "people.manage"] };
        },
        requireMemberWithinOwn: async () => {
            if (!state.withinOwn) throw new OrgAccessError("beyond");
        },
        requireWithinOwn: (_access: unknown, permissions: string[]) => {
            if (permissions.some((one) => one !== "people.manage"))
                throw new OrgAccessError("beyond own");
        },
        setOrgMemberOverride: async (
            _o: string,
            _u: string,
            permission: string,
            effect: string
        ) => {
            state.calls.push(`override ${permission} ${effect}`);
        },
        suspendOrgMember: async () => {
            state.calls.push("suspend");
        },
        restoreOrgMember: async () => {
            state.calls.push("restore");
        }
    };
});

const actions = await import("@/app/(app)/account/organizations/actions");

beforeEach(() => {
    state.mayManage = true;
    state.withinOwn = true;
    state.calls = [];
    state.audits = [];
});

describe("a member's permissions", () => {
    it("denies one and records it against the member", async () => {
        const result = await actions.setOrgMemberOverrideAction(ORG, MEMBER, {
            permission: "deploy.manage",
            effect: "deny"
        });
        expect(result.error).toBeUndefined();
        expect(state.calls).toEqual(["override deploy.manage deny"]);
        expect(state.audits[0]).toMatchObject({
            action: "org.member.permission",
            metadata: { userId: MEMBER, permission: "deploy.manage", effect: "deny" }
        });
    });

    it("refuses switching on something beyond the actor's own reach", async () => {
        const result = await actions.setOrgMemberOverrideAction(ORG, MEMBER, {
            permission: "roles.manage",
            effect: "allow"
        });
        expect(result.error).toBeTruthy();
        expect(state.calls).toEqual([]);
    });

    it("refuses handing back to the role something beyond the actor's own reach", async () => {
        const result = await actions.setOrgMemberOverrideAction(ORG, MEMBER, {
            permission: "roles.manage",
            effect: "inherit"
        });
        expect(result.error).toBeTruthy();
        expect(state.calls).toEqual([]);
    });

    it("refuses changing the actor's own permissions", async () => {
        const result = await actions.setOrgMemberOverrideAction(ORG, state.caller, {
            permission: "deploy.manage",
            effect: "deny"
        });
        expect(result.error).toBeTruthy();
        expect(state.calls).toEqual([]);
    });

    it("refuses handing back to the role something beyond the actor's own reach", async () => {
        const result = await actions.setOrgMemberOverrideAction(ORG, MEMBER, { permission: "roles.manage", effect: "inherit" });
        expect(result.error).toBeTruthy();
        expect(state.calls).toEqual([]);
    });

    it("refuses changing the actor's own permissions", async () => {
        const result = await actions.setOrgMemberOverrideAction(ORG, state.caller, { permission: "deploy.manage", effect: "deny" });
        expect(result.error).toBeTruthy();
        expect(state.calls).toEqual([]);
    });

    it("refuses anybody who does not run the roster", async () => {
        state.mayManage = false;
        const result = await actions.setOrgMemberOverrideAction(ORG, MEMBER, {
            permission: "deploy.manage",
            effect: "deny"
        });
        expect(result.error).toBeTruthy();
        expect(state.calls).toEqual([]);
    });

    it("refuses org.read and a malformed input before anything is asked", async () => {
        for (const input of [
            { permission: "org.read", effect: "deny" },
            { permission: "deploy.manage" },
            null
        ]) {
            expect(
                (await actions.setOrgMemberOverrideAction(ORG, MEMBER, input)).error
            ).toBeTruthy();
        }
        expect(state.calls).toEqual([]);
    });
});

describe("suspending a member", () => {
    it("suspends and restores, recording each", async () => {
        expect(
            (await actions.setOrgMemberSuspendedAction(ORG, MEMBER, true)).error
        ).toBeUndefined();
        expect(
            (await actions.setOrgMemberSuspendedAction(ORG, MEMBER, false)).error
        ).toBeUndefined();
        expect(state.calls).toEqual(["suspend", "restore"]);
        expect(state.audits.map((one) => one.action)).toEqual([
            "org.member.suspend",
            "org.member.restore"
        ]);
    });

    it("refuses suspending yourself", async () => {
        const result = await actions.setOrgMemberSuspendedAction(ORG, state.caller, true);
        expect(result.error).toBe("errors.suspendSelf");
        expect(state.calls).toEqual([]);
    });

    it("refuses a member whose reach is beyond the actor's", async () => {
        state.withinOwn = false;
        expect((await actions.setOrgMemberSuspendedAction(ORG, MEMBER, true)).error).toBeTruthy();
        expect(state.calls).toEqual([]);
    });
});
