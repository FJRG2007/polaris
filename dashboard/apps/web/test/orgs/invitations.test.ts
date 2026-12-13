/**
 * Being asked to join an organization, and answering.
 *
 * The rule this exists to hold: **nobody lands on a roster without saying yes.**
 * Polaris used to write the membership row on the spot, so somebody could put
 * another person's account on a roster - published to everybody else on it,
 * under a role they never saw. The invitation is the fix, and the ways it can
 * quietly stop being one are what is asserted here:
 *
 * - inviting must write an invitation and never a membership;
 * - only the person asked may answer, since nothing else can be checked for
 *   them;
 * - an invitation that has run out is not an invitation;
 * - the size limit has to count invitations, or an organization can promise
 *   more places than it has.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    /** The account the identifier resolves to. */
    user: null as { id: string; bannedAt: Date | null } | null,
    org: { ownerId: "owner-1", name: "Acme", slug: "acme" } as {
        ownerId: string;
        name: string;
        slug: string;
    } | null,
    /** Whether the invited account is already on the roster. */
    member: null as { id: string } | null,
    /** Whether the role named still exists. */
    role: { id: "role-1" } as { id: string } | null,
    memberCount: 0,
    invitationCount: 0,
    invitation: null as {
        id: string;
        role: string;
        userId: string;
        expiresAt: Date;
        invitedById: string;
        org: { id: string; name: string; slug: string };
    } | null,
    /** Whose invitation the room check left out of its count. */
    countedExcluding: null as string | null,
    /** How many rows a delete matched, so a withdrawal can be asked to hit
     *  nothing. */
    deleted: 1,
    /** What was written, in order, so a test can say what did and did not
     *  happen. */
    written: [] as string[],
    /** Invitations this person already sent from this organization in the last
     *  hour, as the trail counts them. */
    sentThisHour: 0,
    /** The `where` the budget counted with, so its scope can be asserted. */
    budgetWhere: null as unknown,
    /** Emailed invitations to people with no account, still open. */
    emailedCount: 0,
    policy: { maxMembers: 3, invitesPerHour: 20, newPeople: "admins" } as {
        maxMembers: number;
        invitesPerHour: number;
        newPeople: "admins" | "managers" | "off";
    },
    /** The instance invite the email path asked for, when it asked. */
    created: null as { email: string; org?: { id: string; role: string } } | null,
    /** Whether the role the membership is written under holds nothing. */
    restrictedRole: false,
    memberWrite: null as { role: string; restricted: boolean } | null,
    /** The organization's own caps, or null for none set. */
    quota: null as { members: number | null } | null
}));

// The shared lookup rule has its own test (test/privacy); here it answers as
// the plain lookup it wraps, for an account the caller may find.
vi.mock("@/lib/people-search", async () => ({
    resolveNamedAccount: async (_viewer: unknown, identifier: string) => {
        const { prisma } = await import("@polaris/db");
        const needle = identifier.trim().toLowerCase();
        return (prisma as any).user.findFirst({
            where: { OR: [{ email: needle }, { username: needle }] },
            select: { id: true, name: true, username: true }
        });
    },
    findableBy: async (_viewer: string, ids: readonly string[]) => new Set(ids)
}));

vi.mock("@polaris/db", () => {
    const prisma: Record<string, unknown> = {
        user: {
            findFirst: async () => state.user,
            findUnique: async () => ({ name: "Ada", username: "ada" })
        },
        organization: {
            findUnique: async () =>
                state.org ? { ...state.org, id: "org-1", defaultInviteRole: "member" } : null
        },
        organizationMember: {
            findUnique: async () => state.member,
            count: async () => state.memberCount,
            upsert: async ({ create }: { create: { role: string; restricted: boolean } }) => {
                state.written.push("member");
                state.memberWrite = { role: create.role, restricted: create.restricted };
                return {};
            }
        },
        auditLog: {
            count: async ({ where }: { where: unknown }) => {
                state.budgetWhere = where;
                return state.sentThisHour;
            }
        },
        invite: { count: async () => state.emailedCount },
        organizationInvitation: {
            // Every count here excludes the person being made room for, so a
            // test says how many OTHER invitations are outstanding.
            count: async ({ where }: { where: { userId?: { not: string } } }) => {
                state.countedExcluding = where.userId?.not ?? null;
                return state.invitationCount;
            },
            findUnique: async () => state.invitation,
            findMany: async () => [],
            upsert: async () => {
                state.written.push("invitation");
                return {};
            },
            deleteMany: async () => {
                state.written.push("invitation-gone");
                return { count: state.deleted };
            }
        },
        orgRole: { findUnique: async () => state.role },
        organizationQuota: { findUnique: async () => state.quota },
        // Both forms: a list of writes, and a callback handed the client.
        $transaction: async (work: Promise<unknown>[] | ((tx: unknown) => Promise<unknown>)) =>
            Array.isArray(work) ? Promise.all(work) : work(prisma)
    };
    return { prisma };
});

vi.mock("@/lib/orgs/policy", () => ({ organizationPolicy: async () => state.policy }));
vi.mock("@/lib/orgs/role-service", () => ({
    ensureSystemRoles: async () => undefined,
    roleIsRestricted: async () => state.restrictedRole
}));
vi.mock("@/lib/notifications/dispatch", () => ({ notify: async () => undefined }));
vi.mock("@/lib/privacy-service", () => ({ contactLines: async () => new Map<string, string>() }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/sharing-policy", () => ({ sharingPolicy: async () => ({ inviteRole: "member" }) }));
vi.mock("@/lib/invite-service", () => ({
    createInvite: async (
        _inviter: string,
        input: { email: string },
        options: { org?: { id: string; role: string } }
    ) => {
        state.created = { email: input.email, org: options.org };
        return {
            id: "instance-invite-1",
            url: "https://polaris.example/oauth/accept-invite?token=t"
        };
    }
}));

const { inviteToOrg, planOrgJoin, writeOrgMembership, respondToInvitation, revokeOrgInvitation } = await import(
    "@/lib/orgs/invitation-service"
);
const { NOTHING_PRESET } = await import("@/lib/invites/preset-service");
const { OrgError } = await import("@/lib/orgs/errors");

const hour = 60 * 60 * 1000;

/** Who is asking: an organization's owner, and an instance administrator. */
const owner = { id: "owner-1", isAdmin: false };
const administrator = { id: "owner-1", isAdmin: true };

beforeEach(() => {
    state.user = { id: "invitee", bannedAt: null };
    state.org = { ownerId: "owner-1", name: "Acme", slug: "acme" };
    state.member = null;
    state.role = { id: "role-1" };
    state.memberCount = 0;
    state.invitationCount = 0;
    state.invitation = {
        id: "inv-1",
        role: "member",
        userId: "invitee",
        expiresAt: new Date(Date.now() + 24 * hour),
        invitedById: "owner-1",
        org: { id: "org-1", name: "Acme", slug: "acme" }
    };
    state.countedExcluding = null;
    state.deleted = 1;
    state.written = [];
    state.sentThisHour = 0;
    state.budgetWhere = null;
    state.emailedCount = 0;
    state.policy = { maxMembers: 3, invitesPerHour: 20, newPeople: "admins" };
    state.created = null;
    state.restrictedRole = false;
    state.memberWrite = null;
    state.quota = null;
});

describe("inviting somebody", () => {
    it("writes an invitation and never a membership", async () => {
        await inviteToOrg("org-1", "ada@example.com", "member", owner);
        expect(state.written).toEqual(["invitation"]);
    });

    it("refuses the owner, who is already answerable for it", async () => {
        state.user = { id: "owner-1", bannedAt: null };
        await expect(inviteToOrg("org-1", "owner", "member", owner)).rejects.toBeInstanceOf(
            OrgError
        );
        expect(state.written).toEqual([]);
    });

    it("refuses somebody already on the roster", async () => {
        state.member = { id: "membership-1" };
        await expect(inviteToOrg("org-1", "ada", "member", owner)).rejects.toBeInstanceOf(OrgError);
    });

    it("refuses a role this organization does not have", async () => {
        state.role = null;
        await expect(inviteToOrg("org-1", "ada", "invented", owner)).rejects.toBeInstanceOf(
            OrgError
        );
    });

    it("leaves the invited person's own invitation out of the count", async () => {
        // Re-inviting somebody at a different role is the same person asking for
        // the same place. Counting the invitation already on the table as well
        // refuses the change on a full roster, which the direct add it replaced
        // explicitly did not do.
        state.memberCount = 1;
        state.invitationCount = 0;
        await inviteToOrg("org-1", "ada", "admin", owner);
        expect(state.countedExcluding).toBe("invitee");
        expect(state.written).toEqual(["invitation"]);
    });

    it("counts invitations against the size limit", async () => {
        // Two members and one invitation is three places in a Polaris that
        // allows three - counting the owner, who is never a member row. Asking a
        // fourth person would be promising a place that does not exist.
        state.memberCount = 2;
        state.invitationCount = 1;
        await expect(inviteToOrg("org-1", "ada", "member", owner)).rejects.toBeInstanceOf(OrgError);
        expect(state.written).toEqual([]);
    });
});

describe("withdrawing one", () => {
    it("says so when there was nothing to withdraw", async () => {
        // An id from another organization, or one answered a moment ago, matches
        // no row. Reporting that as a withdrawal leaves the screen and the
        // organization's history both describing something that never happened.
        state.deleted = 0;
        await expect(revokeOrgInvitation("org-1", "inv-1")).rejects.toBeInstanceOf(OrgError);
    });

    it("goes through when the invitation was this organization's", async () => {
        await expect(revokeOrgInvitation("org-1", "inv-1")).resolves.toBeUndefined();
    });
});

describe("answering one", () => {
    it("joins the roster and clears the invitation", async () => {
        await respondToInvitation("invitee", "inv-1", true);
        expect(state.written).toEqual(["invitation-gone", "member"]);
    });

    it("clears it and joins nothing when it is turned down", async () => {
        await respondToInvitation("invitee", "inv-1", false);
        expect(state.written).toEqual(["invitation-gone"]);
    });

    it("does not count the accepting person twice", async () => {
        // Their own invitation is still on the table while they answer it, and
        // counting it as well as the place it asks for is one person taking two.
        // An owner, one member and this invitation is three places in a Polaris
        // that allows three, so this must go through.
        state.memberCount = 1;
        state.invitationCount = 0;
        await respondToInvitation("invitee", "inv-1", true);
        expect(state.countedExcluding).toBe("invitee");
        expect(state.written).toEqual(["invitation-gone", "member"]);
    });

    it("is refused to anybody but the person asked", async () => {
        // The one check nobody else can make on their behalf: an invitation is
        // not a permission somebody in the organization holds.
        await expect(respondToInvitation("stranger", "inv-1", true)).rejects.toBeInstanceOf(
            OrgError
        );
        expect(state.written).toEqual([]);
    });

    it("refuses one that has run out, and clears it away", async () => {
        state.invitation = { ...state.invitation!, expiresAt: new Date(Date.now() - hour) };
        await expect(respondToInvitation("invitee", "inv-1", true)).rejects.toBeInstanceOf(
            OrgError
        );
        expect(state.written).toEqual(["invitation-gone"]);
    });

    it("refuses a role that was deleted while it was waiting", async () => {
        // Otherwise the membership would name a slug nothing defines, which
        // resolves to the seeded fallback - granting something nobody chose.
        state.role = null;
        await expect(respondToInvitation("invitee", "inv-1", true)).rejects.toBeInstanceOf(
            OrgError
        );
        expect(state.written).toEqual([]);
    });
});

describe("inviting an address with no account", () => {
    beforeEach(() => {
        state.user = null;
    });

    it("is refused to a non-administrator by default, naming where that changes", async () => {
        // An emailed invitation makes an account on this Polaris, which is
        // otherwise an administrator's to do.
        const refused = inviteToOrg("org-1", "new@example.com", "member", owner);
        await expect(refused).rejects.toBeInstanceOf(OrgError);
        await expect(refused).rejects.toThrow(/Organizations/);
        expect(state.created).toBeNull();
    });

    it("emails an instance invite that carries the organization and the role", async () => {
        const sent = await inviteToOrg("org-1", "new@example.com", "restricted", administrator);
        expect(sent).toEqual({ kind: "email", inviteId: "instance-invite-1" });
        expect(state.created).toMatchObject({
            email: "new@example.com",
            org: { id: "org-1", role: "restricted" }
        });
        // Nothing is written to the roster until the link is used.
        expect(state.written).toEqual([]);
    });

    it("lets whoever runs the people do it once an administrator allows it", async () => {
        state.policy = { ...state.policy, newPeople: "managers" };
        await expect(
            inviteToOrg("org-1", "new@example.com", "member", owner)
        ).resolves.toMatchObject({
            kind: "email"
        });
    });

    it("is refused to everybody when switched off", async () => {
        state.policy = { ...state.policy, newPeople: "off" };
        await expect(
            inviteToOrg("org-1", "new@example.com", "member", administrator)
        ).rejects.toBeInstanceOf(OrgError);
    });

    it("counts an emailed invitation against the size limit", async () => {
        state.memberCount = 2;
        state.emailedCount = 1;
        await expect(
            inviteToOrg("org-1", "new@example.com", "member", administrator)
        ).rejects.toBeInstanceOf(OrgError);
        expect(state.created).toBeNull();
    });

    it("does not treat a handle as an address", async () => {
        await expect(inviteToOrg("org-1", "nobody", "member", administrator)).rejects.toThrow(
            /username/
        );
        expect(state.created).toBeNull();
    });
});

describe("how many invitations one person may send", () => {
    it("refuses past the hourly number, counted from the trail over a sliding hour", async () => {
        state.policy = { ...state.policy, invitesPerHour: 5 };
        state.sentThisHour = 5;
        await expect(inviteToOrg("org-1", "ada", "member", owner)).rejects.toThrow(/last hour/);
        expect(state.written).toEqual([]);

        // Scoped to this person in this organization, to invitations only, and
        // to the last hour - not to a window that resets on the hour.
        const where = state.budgetWhere as {
            orgId: string;
            actorId: string;
            action: { in: string[] };
            at: { gte: Date };
        };
        expect(where.orgId).toBe("org-1");
        expect(where.actorId).toBe("owner-1");
        expect(where.action.in).toEqual(["org.member.invite", "org.member.invite.resend"]);
        const age = Date.now() - where.at.gte.getTime();
        expect(age).toBeGreaterThanOrEqual(hour - 1000);
        expect(age).toBeLessThanOrEqual(hour + 1000);
    });

    it("lets one more through below the number, and none are counted when it is off", async () => {
        state.policy = { ...state.policy, invitesPerHour: 5 };
        state.sentThisHour = 4;
        await expect(inviteToOrg("org-1", "ada", "member", owner)).resolves.toMatchObject({
            kind: "account"
        });

        state.policy = { ...state.policy, invitesPerHour: 0 };
        state.sentThisHour = 999;
        state.budgetWhere = null;
        await inviteToOrg("org-1", "ada", "member", owner);
        expect(state.budgetWhere).toBeNull();
    });
});

describe("joining from an emailed invitation", () => {
    it("writes the membership under the offered role, marked restricted when the role is", async () => {
        state.restrictedRole = true;
        const plan = await planOrgJoin({
            inviteId: "instance-invite-1",
            orgId: "org-1",
            role: "restricted",
            invitedById: "owner-1"
        });
        expect(plan).toMatchObject({ role: "restricted", restricted: true });
        const { prisma } = await import("@polaris/db");
        await writeOrgMembership(prisma as never, { ...plan!, userId: "new-user", preset: NOTHING_PRESET });
        expect(state.memberWrite).toEqual({ role: "restricted", restricted: true });
    });

    it("never throws, and leaves the roster alone, when the organization is full", async () => {
        state.memberCount = 3;
        const plan = await planOrgJoin({
            inviteId: "instance-invite-1",
            orgId: "org-1",
            role: "member",
            invitedById: "owner-1"
        });
        expect(plan).toBeNull();
        expect(state.written).toEqual([]);
    });
});

describe("the organization's own member cap", () => {
    beforeEach(() => {
        state.policy = { maxMembers: 50, invitesPerHour: 20, newPeople: "admins" };
    });

    it("counts the owner, the roster and open invitations, and refuses past it", async () => {
        const { OrgQuotaError } = await import("@/lib/orgs/quota-service");
        state.quota = { members: 3 };
        state.memberCount = 1;
        state.invitationCount = 1;
        await expect(inviteToOrg("org-1", "ada", "member", owner)).rejects.toBeInstanceOf(
            OrgQuotaError
        );
        expect(state.written).toEqual([]);
    });

    it("lets one more in under it", async () => {
        state.quota = { members: 3 };
        state.memberCount = 1;
        await inviteToOrg("org-1", "ada", "member", owner);
        expect(state.written).toEqual(["invitation"]);
    });

    it("leaves an organization with no cap to the instance's limit only", async () => {
        state.memberCount = 30;
        await inviteToOrg("org-1", "ada", "member", owner);
        state.quota = { members: null };
        await inviteToOrg("org-1", "grace", "member", owner);
        expect(state.written).toEqual(["invitation", "invitation"]);
    });
});
