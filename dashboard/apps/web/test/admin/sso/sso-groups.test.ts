/**
 * Access that follows the groups at an identity provider: what a set of groups
 * gives, and that only what a rule gave is ever taken away.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = {
    ssoGroupRule: { findMany: vi.fn() },
    ssoGrant: { findMany: vi.fn(), create: vi.fn() },
    ssoProvider: { updateMany: vi.fn(async () => ({ count: 1 })) },
    organization: { findUnique: vi.fn(async (): Promise<unknown> => ({ ownerId: "owner" })) },
    organizationMember: { findUnique: vi.fn(), create: vi.fn() },
    orgRole: { findUnique: vi.fn(async (): Promise<unknown> => ({ id: "role" })) },
    team: { findFirst: vi.fn(async () => ({ id: "team" })) },
    teamMember: { findUnique: vi.fn(async () => null), create: vi.fn() },
    userRole: { findUnique: vi.fn(async () => null), create: vi.fn(), deleteMany: vi.fn() },
    $transaction: vi.fn(async (steps: unknown[]) => Promise.all(steps))
};
const orgs = { removeOrgMember: vi.fn(), removeTeamMember: vi.fn(), setOrgMemberRole: vi.fn() };
const assertRoom = vi.fn(async () => undefined);
const recordAudit = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@polaris/auth", () => ({ markPrincipalsMoved: vi.fn() }));
vi.mock("@/lib/audit-service", () => ({ recordAudit }));
vi.mock("@/lib/orgs/org-service", () => orgs);
vi.mock("@/lib/orgs/invitation-service", () => ({ assertRoom }));
vi.mock("@/lib/orgs/role-service", () => ({
    ensureSystemRoles: vi.fn(),
    roleIsRestricted: vi.fn(async () => false)
}));

const { accessFor, applySsoGroups } = await import("@/lib/sso-groups");

const rule = (group: string, more: Record<string, string>) => ({
    group,
    orgId: null,
    orgRole: null,
    teamId: null,
    roleId: null,
    ...more
});
const SALES = rule("Sales", { orgId: "acme", orgRole: "member", teamId: "team" });
const signIn = (...groups: string[]) =>
    applySsoGroups({ userId: "ana", providerId: "saml-1", groups });

beforeEach(() => {
    vi.clearAllMocks();
    db.ssoGroupRule.findMany.mockResolvedValue([SALES]);
    db.ssoGrant.findMany.mockResolvedValue([]);
    db.organizationMember.findUnique.mockResolvedValue(null);
});

describe("what groups give", () => {
    it("takes the role from the first rule for an organization, and every team", () => {
        const wanted = accessFor(
            [
                SALES,
                rule("Leads", { orgId: "acme", orgRole: "admin", teamId: "leads" }),
                rule("Ops", { roleId: "operator" }),
                rule("Other", { orgId: "else", orgRole: "admin" })
            ],
            ["leads", " SALES ", "Ops"]
        );
        expect([...wanted.orgs]).toEqual([
            ["acme", { role: "member", teams: new Set(["team", "leads"]) }]
        ]);
        expect([...wanted.roles]).toEqual(["operator"]);
    });
});

describe("a sign-in", () => {
    it("adds somebody to the organization their group names", async () => {
        await signIn("Sales");
        expect(db.organizationMember.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ orgId: "acme", userId: "ana", role: "member" })
        });
        expect(recordAudit).toHaveBeenCalledOnce();
    });

    it("leaves the role of somebody added by hand, and never adds the owner", async () => {
        db.organizationMember.findUnique.mockResolvedValue({ role: "admin", ssoGrant: null });
        await signIn("Sales");
        db.organizationMember.findUnique.mockResolvedValue(null);
        db.organization.findUnique.mockResolvedValueOnce({ ownerId: "ana" });
        await signIn("Sales");
        expect(orgs.setOrgMemberRole).not.toHaveBeenCalled();
        expect(db.organizationMember.create).not.toHaveBeenCalled();
    });

    it("takes away what a rule gave once the group is gone, unless they are suspended", async () => {
        db.ssoGrant.findMany.mockResolvedValue([
            { memberId: "m", teamId: null, roleId: null, member: { orgId: "acme" } }
        ]);
        const member = { org: { ownerId: "owner" } };
        db.organizationMember.findUnique.mockResolvedValue({ ...member, suspendedAt: new Date() });
        await signIn();
        expect(orgs.removeOrgMember).not.toHaveBeenCalled();
        db.organizationMember.findUnique.mockResolvedValue({ ...member, suspendedAt: null });
        await signIn();
        expect(orgs.removeOrgMember).toHaveBeenCalledExactlyOnceWith("acme", "ana");
    });

    it("goes on when an organization is full, and never fails the sign-in", async () => {
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        db.ssoGroupRule.findMany.mockResolvedValue([SALES, rule("Sales", { roleId: "operator" })]);
        assertRoom.mockRejectedValueOnce(new Error("full"));
        await signIn("Sales");
        expect(db.organizationMember.create).not.toHaveBeenCalled();
        expect(db.userRole.create).toHaveBeenCalledOnce();
        db.ssoGroupRule.findMany.mockRejectedValue(new Error("down"));
        await expect(signIn("Sales")).resolves.toBeUndefined();
        quiet.mockRestore();
    });
});
