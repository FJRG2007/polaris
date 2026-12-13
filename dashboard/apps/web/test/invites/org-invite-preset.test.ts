/**
 * An organization invitation that sets the membership up before it exists,
 * through the entry points the People screen and the invitee use: sending it,
 * editing it while it waits, withdrawing it, and answering it - for an account
 * asked in the app, and for an address with no account that accepts on the
 * join page.
 *
 * What has to hold:
 * - the role, the permissions on top of it and the shared things all land on
 *   the membership when it is accepted, and nowhere before;
 * - a pending invitation can be edited and withdrawn, and the edit applies;
 * - a failure while applying leaves no membership, no override and no grant,
 *   and the invitation still waiting;
 * - nobody can put more on an invitation than their own role reaches.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "00000000-0000-4000-8000-0000000c0001";
const INVITER = "00000000-0000-4000-8000-0000000a0001";
const INVITEE = "00000000-0000-4000-8000-0000000a0002";
const SPACE = "00000000-0000-4000-8000-0000000b0001";

const db = vi.hoisted(() => ({ current: null as ReturnType<typeof import("../helpers/memory-db").memoryDb> | null }));
const state = vi.hoisted(() => ({
    caller: "",
    /** What the inviter's own org role carries. */
    inviterHolds: ["org.read", "people.manage", "tasks.manage"] as string[],
    shareable: new Set<string>(),
    urls: [] as string[]
}));

vi.mock("@polaris/db", async () => {
    const { memoryDb: make } = await import("../helpers/memory-db");
    db.current = make([
        "invite",
        "role",
        "user",
        "userRole",
        "userPermission",
        "accessGrant",
        "accessGroup",
        "organization",
        "organizationMember",
        "organizationInvitation",
        "orgMemberPermission",
        "orgRole",
        "auditLog"
    ], {
        organizationInvitation: { org: ["organization", "orgId"], invitedBy: ["user", "invitedById"] },
        invite: { invitedBy: ["user", "invitedById"] }
    });
    return { prisma: db.current.client };
});

vi.mock("@polaris/auth", () => ({
    emailOwner: async (email: string) => db.current!.tables.user!.find((user) => user.email === email)?.id ?? null,
    seedDefaultRoles: async () => undefined,
    canOn: async () => true,
    setResourceGrant: async () => undefined,
    updateEnforcedRules: async () => undefined,
    provisionUser: async (_auth: unknown, input: { email: string; name: string; username?: string }) => {
        const users = db.current!.tables.user!;
        const row = { id: `user-${users.length + 1}`, email: input.email, name: input.name, username: input.username };
        users.push(row);
        return { id: row.id };
    }
}));

vi.mock("@/lib/session", () => ({
    requireUser: async () => ({ id: state.caller, email: "", name: "", isAdmin: false, sessionId: "s" })
}));
vi.mock("@/lib/orgs/org-service", () => {
    class OrgError extends Error {}
    class OrgAccessError extends OrgError {}
    const access = () => ({ orgId: ORG, isOwner: false, permissions: state.inviterHolds });
    return {
        OrgError,
        OrgAccessError,
        requireOrgPermission: async () => access(),
        resolveOrgAccess: async (actor: { id: string }) => (actor.id === INVITER ? access() : null),
        requireRoleWithinOwn: async () => undefined,
        requireWithinOwn: (_access: unknown, permissions: string[]) => {
            if (permissions.some((one) => !state.inviterHolds.includes(one))) {
                throw new OrgAccessError("You cannot hand out more than your own role can do");
            }
        }
    };
});
vi.mock("@/lib/access/sharing-service", () => ({
    requireMayShare: async (_user: unknown, _subject: string, id: string) => {
        if (!state.shareable.has(id)) throw new Error("You cannot share that");
    },
    subjectOrg: async () => ({ id: ORG, name: "Acme" })
}));
vi.mock("@/lib/access/grants", () => ({
    GrantError: class GrantError extends Error {},
    writeGrants: async (
        subject: string,
        subjectId: string,
        inputs: { principalId: string; capability: string }[],
        grantedById: string,
        _orgIds: string[],
        tx: { accessGrant: { createMany: (args: unknown) => Promise<unknown> } }
    ) =>
        tx.accessGrant.createMany({
            data: inputs.map((input) => ({ subjectType: subject, subjectId, principalType: "user", ...input, grantedById }))
        })
}));
vi.mock("@/lib/people-search", () => ({
    resolveNamedAccount: async (_viewer: unknown, needle: string) =>
        db.current!.tables.user!.find((user) => user.email === needle || user.username === needle) ?? null
}));
vi.mock("@/lib/orgs/policy", () => ({
    organizationPolicy: async () => ({ maxMembers: 0, invitesPerHour: 0, newPeople: "managers" }),
    canCreateOrganization: async () => true
}));
vi.mock("@/lib/orgs/quota-service", () => ({
    getOrgQuota: async () => null,
    quotaRefusal: async () => new Error("full"),
    seatsTaken: async () => 0
}));
vi.mock("@/lib/orgs/role-service", () => ({
    ensureSystemRoles: async () => undefined,
    roleIsRestricted: async () => false
}));
vi.mock("@/lib/sharing-policy", () => ({ sharingPolicy: async () => ({ inviteRole: "member" }) }));
vi.mock("@/lib/privacy-service", () => ({ contactLines: async () => new Map() }));
vi.mock("@/lib/notifications/dispatch", () => ({ notify: async () => undefined }));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: async () => (key: string) => key }));
vi.mock("@/lib/step-up", () => ({ anyStepUpProofSchema: {}, proveStepUp: async () => undefined }));
vi.mock("@/lib/step-up-gate", () => ({ stepUpRefusal: async () => null }));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/auth-mail", () => ({ sendAuthEmail: async () => ({}) }));
vi.mock("@/lib/domain-service", () => ({ appBaseUrl: async () => "https://polaris.example.test" }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/network-rules", () => ({ evaluateNetworkRules: async () => ({ allowed: true }) }));
vi.mock("@/lib/connections/suggest-link", () => ({ suggestConnectionLink: async () => undefined }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/i18n/reader-words", () => ({ readerWords: async () => (key: string) => key }));
vi.mock("@/lib/i18n/request", () => ({
    getTranslations: async () => (key: string) => key,
    adoptRequestLocale: async () => undefined
}));
vi.mock("@/lib/captcha/action-guard", () => ({ captchaRefusal: async () => null, noteActionFailure: async () => undefined }));
vi.mock("@/lib/request-context", () => ({ clientIp: async () => "198.51.100.7" }));
vi.mock("@/lib/waf-intel-service", () => ({ liftBanOnSignIn: async () => undefined }));
vi.mock("@/lib/pwned-passwords", () => ({ passwordIsBreached: async () => false }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@polaris/core/tokens", async (original) => {
    const real = await original<typeof import("@polaris/core/tokens")>();
    return {
        ...real,
        generateToken: () => {
            const token = `token-${state.urls.length + 1}-${"x".repeat(40)}`;
            state.urls.push(token);
            return token;
        }
    };
});

const actions = await import("@/app/(app)/account/organizations/actions");
const join = await import("@/app/oauth/accept-invite/actions");

const tables = () => db.current!.tables;

const PRESET = {
    orgPermissions: [
        { permission: "tasks.manage", effect: "allow" },
        { permission: "people.manage", effect: "deny" }
    ],
    grants: [{ subject: "task.space", subjectId: SPACE, capability: "member", name: "Launch plan" }]
};

beforeEach(() => {
    db.current!.reset();
    state.caller = INVITER;
    state.inviterHolds = ["org.read", "people.manage", "tasks.manage"];
    state.shareable = new Set([SPACE]);
    state.urls = [];
    tables().organization!.push({ id: ORG, ownerId: "owner-1", name: "Acme", slug: "acme", defaultInviteRole: "member" });
    tables().orgRole!.push({ id: "r-member", orgId: ORG, slug: "member", name: "Member" }, { id: "r-viewer", orgId: ORG, slug: "viewer", name: "Viewer" });
    tables().user!.push(
        { id: INVITER, email: "inviter@example.test", name: "Inviter", username: "inviter", isAdmin: false },
        { id: INVITEE, email: "ada@example.test", name: "Ada", username: "ada", bannedAt: null }
    );
    tables().role!.push({ id: "role-member", name: "member", permissions: "[]" });
});

async function inviteAda(preset: unknown = PRESET) {
    const sent = await actions.inviteOrgMemberAction(ORG, "ada", "member", preset);
    expect(sent.error).toBeUndefined();
    return tables().organizationInvitation![0]!;
}

async function answer(id: string) {
    state.caller = INVITEE;
    return actions.respondToOrgInvitationAction(id, true);
}

describe("an organization invitation to an account", () => {
    it("applies the role, permissions and shared things when accepted, and nothing before", async () => {
        const invitation = await inviteAda();
        expect(tables().organizationMember).toEqual([]);
        expect(tables().accessGrant).toEqual([]);

        expect((await answer(invitation.id as string)).error).toBeUndefined();
        const member = tables().organizationMember!.find((row) => row.userId === INVITEE)!;
        expect(member).toMatchObject({ orgId: ORG, role: "member" });
        expect(tables().orgMemberPermission).toEqual([
            expect.objectContaining({ memberId: member.id, permission: "tasks.manage", effect: "allow", setById: INVITER }),
            expect.objectContaining({ memberId: member.id, permission: "people.manage", effect: "deny" })
        ]);
        expect(tables().accessGrant).toEqual([expect.objectContaining({ subjectId: SPACE, principalId: INVITEE, capability: "member" })]);
        expect(tables().organizationInvitation).toEqual([]);
    });

    it("applies the edit made while it was pending", async () => {
        const invitation = await inviteAda();
        const edited = await actions.editOrgInviteAction(ORG, "account", invitation.id as string, {
            role: "viewer",
            preset: { orgPermissions: [], grants: [] }
        });
        expect(edited.error).toBeUndefined();
        expect((await answer(invitation.id as string)).error).toBeUndefined();
        expect(tables().organizationMember).toEqual([expect.objectContaining({ role: "viewer" })]);
        expect(tables().orgMemberPermission).toEqual([]);
        expect(tables().accessGrant).toEqual([]);
    });

    it("cannot be answered once withdrawn", async () => {
        const invitation = await inviteAda();
        expect((await actions.revokeOrgInvitationAction(ORG, invitation.id as string)).error).toBeUndefined();
        expect((await answer(invitation.id as string)).error).toBeTruthy();
        expect(tables().organizationMember).toEqual([]);
        expect(tables().accessGrant).toEqual([]);
    });

    it("leaves nothing behind when applying it fails halfway", async () => {
        const invitation = await inviteAda();
        db.current!.failOn = "accessGrant.createMany";
        expect((await answer(invitation.id as string)).error).toBeTruthy();
        expect(tables().organizationMember).toEqual([]);
        expect(tables().orgMemberPermission).toEqual([]);
        expect(tables().organizationInvitation).toHaveLength(1);
        expect((await answer(invitation.id as string)).error).toBeUndefined();
        expect(tables().organizationMember).toHaveLength(1);
    });

    it("refuses a preset reaching past the inviter's own role", async () => {
        state.inviterHolds = ["org.read", "people.manage"];
        const sent = await actions.inviteOrgMemberAction(ORG, "ada", "member", PRESET);
        expect(sent.error).toBeTruthy();
        expect(tables().organizationInvitation).toEqual([]);
    });

    it("hands over only what the inviter still holds when it is accepted", async () => {
        const invitation = await inviteAda();
        state.inviterHolds = ["org.read", "people.manage"];
        state.shareable = new Set();
        expect((await answer(invitation.id as string)).error).toBeUndefined();
        // The switch-off narrows and is kept; the switch-on and the share are not.
        expect(tables().orgMemberPermission).toEqual([expect.objectContaining({ permission: "people.manage", effect: "deny" })]);
        expect(tables().accessGrant).toEqual([]);
    });
});

describe("an organization invitation emailed to somebody with no account", () => {
    const SIGN_UP = { name: "Grace Hopper", username: "grace", password: "a long and unusual passphrase" };

    it("joins with the preset on sign-up, and the edit made while it was pending applies", async () => {
        const sent = await actions.inviteOrgMemberAction(ORG, "grace@example.test", "member", PRESET);
        expect(sent.error).toBeUndefined();
        const invite = tables().invite![0]!;
        expect(invite).toMatchObject({ orgId: ORG, orgRole: "member" });

        const edited = await actions.editOrgInviteAction(ORG, "email", invite.id as string, {
            role: "viewer",
            preset: { orgPermissions: [{ permission: "tasks.manage", effect: "allow" }], grants: PRESET.grants }
        });
        expect(edited.error).toBeUndefined();

        const result = await join.acceptInviteAction({ token: state.urls[state.urls.length - 1]!, ...SIGN_UP });
        expect(result).toEqual({ email: "grace@example.test" });
        const grace = tables().user!.find((row) => row.email === "grace@example.test")!;
        const member = tables().organizationMember!.find((row) => row.userId === grace.id)!;
        expect(member).toMatchObject({ role: "viewer" });
        expect(tables().orgMemberPermission).toEqual([expect.objectContaining({ memberId: member.id, permission: "tasks.manage" })]);
        expect(tables().accessGrant).toEqual([expect.objectContaining({ principalId: grace.id, subjectId: SPACE })]);
    });

    it("leaves no account and no membership when applying it fails, and stays open", async () => {
        await actions.inviteOrgMemberAction(ORG, "grace@example.test", "member", PRESET);
        db.current!.failOn = "orgMemberPermission.createMany";
        const token = state.urls[state.urls.length - 1]!;
        expect((await join.acceptInviteAction({ token, ...SIGN_UP })).error).toBeTruthy();
        expect(tables().user!.some((row) => row.email === "grace@example.test")).toBe(false);
        expect(tables().organizationMember).toEqual([]);
        expect(tables().accessGrant).toEqual([]);
        expect(tables().invite![0]?.acceptedAt ?? null).toBeNull();
        expect((await join.acceptInviteAction({ token, ...SIGN_UP })).email).toBe("grace@example.test");
    });

    it("cannot be accepted once withdrawn", async () => {
        await actions.inviteOrgMemberAction(ORG, "grace@example.test", "member", PRESET);
        const invite = tables().invite![0]!;
        expect((await actions.revokeOrgEmailInviteAction(ORG, invite.id as string)).error).toBeUndefined();
        expect((await join.acceptInviteAction({ token: state.urls[state.urls.length - 1]!, ...SIGN_UP })).error).toBeTruthy();
    });
});

describe("somebody who already holds one of the things", () => {
    it("keeps the share they had rather than getting a second", async () => {
        tables().accessGrant!.push({ id: "g-1", subjectType: "task.space", subjectId: SPACE, principalType: "user", principalId: INVITEE, capability: "guest" });
        const invitation = await inviteAda();
        expect((await answer(invitation.id as string)).error).toBeUndefined();
        expect(tables().accessGrant).toEqual([expect.objectContaining({ id: "g-1", capability: "guest" })]);
    });
});
