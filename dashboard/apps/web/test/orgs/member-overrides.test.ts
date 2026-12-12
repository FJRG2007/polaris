/**
 * One member's own permissions on top of their organization role, and suspending
 * a member without taking them off the roster.
 *
 * Pinned here: an allow adds and a deny takes away (the admin wildcard included),
 * `org.read` is never touched, a suspended member resolves to nothing, and
 * suspending puts their role and teams aside on the row so restoring gives them
 * back exactly - the role falling back to the default one when it was deleted
 * meanwhile, and only the teams that still exist.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    member: null as null | {
        id?: string;
        role: string;
        suspendedAt: Date | null;
        suspendedRole?: string | null;
        suspendedTeams?: string | null;
        permissions?: { permission: string; effect: string }[];
    },
    roles: {} as Record<string, { name: string; permissions: string; restricted: boolean }>,
    teams: [] as { teamId: string; role: string }[],
    liveTeams: [] as string[],
    updates: [] as unknown[],
    deletedTeams: 0,
    createdTeams: [] as unknown[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        organization: {
            findUnique: async () => ({
                ownerId: "owner-1",
                members: state.member ? [state.member] : []
            })
        },
        orgRole: {
            findUnique: async ({ where }: { where: { orgId_slug: { slug: string } } }) =>
                state.roles[where.orgId_slug.slug] ?? null,
            findMany: async () => [],
            upsert: async () => ({}),
            createMany: async () => ({})
        },
        organizationMember: {
            findUnique: async () => state.member,
            update: async (args: unknown) => {
                state.updates.push(args);
                return {};
            }
        },
        teamMember: {
            findMany: async () => state.teams,
            deleteMany: async () => {
                state.deletedTeams++;
                return {};
            },
            createMany: async (args: unknown) => {
                state.createdTeams.push(args);
                return {};
            }
        },
        team: {
            findMany: async () => state.liveTeams.map((id) => ({ id }))
        },
        $transaction: async (work: unknown[]) => Promise.all(work)
    }
}));

vi.mock("@/lib/successor-service", () => ({ isOrgSuccessor: async () => false }));
vi.mock("@/lib/privacy-service", () => ({ contactLines: async () => new Map() }));
vi.mock("@/lib/avatar-service", () => ({ discardAvatars: async () => [] }));
vi.mock("@/lib/orgs/role-service", () => ({
    ensureSystemRoles: async () => undefined,
    roleIsRestricted: async (_org: string, slug: string) => slug === "restricted"
}));

const core = await import("@polaris/core");
const orgs = await import("@/lib/orgs/org-service");

const ACTOR = { id: "someone", isAdmin: false };

beforeEach(() => {
    state.member = null;
    state.roles = {
        member: { name: "Member", permissions: "[]", restricted: false },
        admin: { name: "Admin", permissions: '["*"]', restricted: false },
        restricted: { name: "Guest", permissions: "[]", restricted: true }
    };
    state.teams = [];
    state.liveTeams = [];
    state.updates = [];
    state.deletedTeams = 0;
    state.createdTeams = [];
});

describe("applyOrgOverrides", () => {
    const known = core.knownOrgPermissions();

    it("leaves the role's grants alone with no override", () => {
        expect(core.applyOrgOverrides(["org.read", "teams.manage"], [], known)).toEqual([
            "org.read",
            "teams.manage"
        ]);
        expect(core.applyOrgOverrides(["*"], [], known)).toEqual(["*"]);
    });

    it("adds an allowed permission and takes a denied one away", () => {
        const held = core.applyOrgOverrides(
            ["org.read", "teams.manage"],
            [
                { permission: "deploy.manage", effect: "allow" },
                { permission: "teams.manage", effect: "deny" }
            ],
            known
        );
        expect(held).toContain("deploy.manage");
        expect(held).not.toContain("teams.manage");
        expect(held).toContain("org.read");
    });

    it("lets a deny win over the admin wildcard, keeping everything else", () => {
        const held = core.applyOrgOverrides(
            ["*"],
            [{ permission: "roles.manage", effect: "deny" }],
            known
        );
        expect(core.hasOrgPermission(held, "roles.manage")).toBe(false);
        expect(core.hasOrgPermission(held, "people.manage")).toBe(true);
        expect(held).not.toContain("*");
    });

    it("never adds or removes org.read", () => {
        expect(
            core.applyOrgOverrides([], [{ permission: "org.read", effect: "allow" }], known)
        ).toEqual([]);
        expect(
            core.applyOrgOverrides(
                ["org.read"],
                [{ permission: "org.read", effect: "deny" }],
                known
            )
        ).toEqual(["org.read"]);
    });
});

describe("orgOverrideSchema", () => {
    it("takes a core key or an app-shaped key, with allow, deny or inherit", () => {
        expect(
            core.orgOverrideSchema.safeParse({ permission: "deploy.manage", effect: "allow" })
                .success
        ).toBe(true);
        expect(
            core.orgOverrideSchema.safeParse({ permission: "crm.companies.edit", effect: "deny" })
                .success
        ).toBe(true);
        expect(
            core.orgOverrideSchema.safeParse({ permission: "vault.manage", effect: "inherit" })
                .success
        ).toBe(true);
    });

    it("refuses org.read, the wildcard, a malformed key and an unknown effect", () => {
        for (const permission of ["org.read", "*", "not a key", ""]) {
            expect(
                core.orgOverrideSchema.safeParse({ permission, effect: "allow" }).success,
                permission
            ).toBe(false);
        }
        expect(
            core.orgOverrideSchema.safeParse({ permission: "deploy.manage", effect: "maybe" })
                .success
        ).toBe(false);
    });
});

describe("resolving a member with overrides", () => {
    it("gives a member what an allow adds", async () => {
        state.member = {
            role: "member",
            suspendedAt: null,
            permissions: [{ permission: "deploy.manage", effect: "allow" }]
        };
        const access = await orgs.resolveOrgAccess(ACTOR, "org-1");
        expect(orgs.orgCan(access, "deploy.manage")).toBe(true);
        expect(orgs.orgCan(access, "org.read")).toBe(true);
    });

    it("takes from an admin what a deny removes", async () => {
        state.member = {
            role: "admin",
            suspendedAt: null,
            permissions: [{ permission: "people.manage", effect: "deny" }]
        };
        const access = await orgs.resolveOrgAccess(ACTOR, "org-1");
        expect(orgs.orgCan(access, "people.manage")).toBe(false);
        expect(orgs.orgCan(access, "teams.manage")).toBe(true);
    });

    it("resolves a suspended member to nothing, overrides and org.read included", async () => {
        state.member = {
            role: "restricted",
            suspendedAt: new Date(),
            suspendedRole: "admin",
            permissions: [{ permission: "deploy.manage", effect: "allow" }]
        };
        const access = await orgs.resolveOrgAccess(ACTOR, "org-1");
        expect(access?.suspended).toBe(true);
        expect(access?.permissions).toEqual([]);
        expect(orgs.orgCan(access, "org.read")).toBe(false);
    });

    it("refuses an actor moving a member whose overrides reach past their own", async () => {
        state.member = {
            role: "member",
            suspendedAt: null,
            permissions: [{ permission: "roles.manage", effect: "allow" }]
        };
        const actor = {
            orgId: "org-1",
            role: "hr",
            roleName: "HR",
            isOwner: false,
            permissions: ["org.read", "people.manage"]
        };
        await expect(orgs.requireMemberWithinOwn(actor, "org-1", "someone")).rejects.toThrow();
    });

    it("refuses an actor moving a member whose role reaches past their own, denies or not", async () => {
        state.roles.lead = {
            name: "Lead",
            permissions: '["people.manage","roles.manage"]',
            restricted: false
        };
        state.member = {
            role: "lead",
            suspendedAt: null,
            permissions: [{ permission: "roles.manage", effect: "deny" }]
        };
        const actor = {
            orgId: "org-1",
            role: "hr",
            roleName: "HR",
            isOwner: false,
            permissions: ["org.read", "people.manage"]
        };
        await expect(orgs.requireMemberWithinOwn(actor, "org-1", "someone")).rejects.toThrow();
    });

    it("refuses restoring a member whose overrides would come back past the actor's reach", async () => {
        state.member = {
            role: "restricted",
            suspendedAt: new Date(),
            suspendedRole: "member",
            permissions: [{ permission: "roles.manage", effect: "allow" }]
        };
        const actor = {
            orgId: "org-1",
            role: "hr",
            roleName: "HR",
            isOwner: false,
            permissions: ["org.read", "people.manage"]
        };
        await expect(orgs.requireMemberWithinOwn(actor, "org-1", "someone")).rejects.toThrow();
    });

    it("lets an actor manage a member within their reach", async () => {
        state.member = {
            role: "member",
            suspendedAt: null,
            permissions: [{ permission: "people.manage", effect: "allow" }]
        };
        const actor = {
            orgId: "org-1",
            role: "hr",
            roleName: "HR",
            isOwner: false,
            permissions: ["org.read", "people.manage"]
        };
        await expect(
            orgs.requireMemberWithinOwn(actor, "org-1", "someone")
        ).resolves.toBeUndefined();
    });
});

describe("suspending and restoring", () => {
    it("puts the role and the teams aside and carries the guest role meanwhile", async () => {
        state.member = { role: "admin", suspendedAt: null };
        state.teams = [{ teamId: "t1", role: "maintainer" }];
        await orgs.suspendOrgMember("org-1", "someone", "boss");
        const write = state.updates[0] as { data: Record<string, unknown> };
        expect(write.data.role).toBe("restricted");
        expect(write.data.restricted).toBe(true);
        expect(write.data.suspendedRole).toBe("admin");
        expect(JSON.parse(String(write.data.suspendedTeams))).toEqual([
            { teamId: "t1", role: "maintainer" }
        ]);
        expect(write.data.suspendedById).toBe("boss");
        expect(state.deletedTeams).toBe(1);
    });

    it("changes nothing for somebody already suspended", async () => {
        state.member = { role: "restricted", suspendedAt: new Date() };
        await orgs.suspendOrgMember("org-1", "someone", "boss");
        expect(state.updates).toEqual([]);
    });

    it("gives back the role and only the teams that still exist", async () => {
        state.member = {
            role: "restricted",
            suspendedAt: new Date(),
            suspendedRole: "admin",
            suspendedTeams: JSON.stringify([
                { teamId: "t1", role: "maintainer" },
                { teamId: "gone", role: "member" }
            ])
        };
        state.liveTeams = ["t1"];
        await orgs.restoreOrgMember("org-1", "someone");
        const write = state.updates[0] as { data: Record<string, unknown> };
        expect(write.data).toMatchObject({
            role: "admin",
            restricted: false,
            suspendedAt: null,
            suspendedRole: null
        });
        expect(state.createdTeams[0]).toMatchObject({
            data: [{ teamId: "t1", userId: "someone", role: "maintainer" }]
        });
    });

    it("falls back to the default role when theirs was deleted meanwhile", async () => {
        state.member = {
            role: "restricted",
            suspendedAt: new Date(),
            suspendedRole: "contractor",
            suspendedTeams: null
        };
        await orgs.restoreOrgMember("org-1", "someone");
        expect((state.updates[0] as { data: { role: string } }).data.role).toBe(
            core.DEFAULT_ORG_ROLE
        );
    });

    it("changes the role a suspended member goes back to, not the one they hold", async () => {
        state.member = { role: "restricted", suspendedAt: new Date() };
        await orgs.setOrgMemberRole("org-1", "someone", "member");
        expect((state.updates[0] as { data: unknown }).data).toEqual({ suspendedRole: "member" });
    });
});
