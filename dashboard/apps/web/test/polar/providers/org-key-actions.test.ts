/**
 * Who may write an organization's provider keys, and what an "Available to"
 * write may name: only somebody holding the organization's `polar.manage`,
 * every write scoped to that organization's own rows, and an audience whose
 * every id belongs to the key's owner.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    allowed: true,
    orgs: new Map<string, string>(),
    teams: [] as Array<{ id: string; orgId: string }>,
    orgRoles: [] as Array<{ orgId: string; slug: string }>,
    groups: [] as string[],
    scopes: [] as unknown[]
}));

vi.mock("@/lib/session", () => ({
    requireUser: async () => ({ id: "u1", isAdmin: false, sessionId: "s1" })
}));
vi.mock("@/lib/polar/acting-org", () => ({ mayManageOrgPolar: async () => state.allowed }));
vi.mock("@polaris/db", () => ({
    prisma: {
        organization: {
            findUnique: async ({ where }: { where: { id: string } }) =>
                state.orgs.has(where.id) ? { slug: state.orgs.get(where.id) } : null
        },
        team: {
            count: async ({ where }: { where: { orgId?: string; id: { in: string[] } } }) =>
                state.teams.filter(
                    (team) =>
                        where.id.in.includes(team.id) &&
                        (!where.orgId || team.orgId === where.orgId)
                ).length
        },
        orgRole: {
            count: async ({ where }: { where: { orgId: string; slug: { in: string[] } } }) =>
                state.orgRoles.filter(
                    (role) => role.orgId === where.orgId && where.slug.in.includes(role.slug)
                ).length
        },
        group: {
            count: async ({ where }: { where: { id: { in: string[] } } }) =>
                state.groups.filter((id) => where.id.in.includes(id)).length
        },
        role: { count: async () => 0 }
    }
}));
vi.mock("@/lib/agents/model-key-actions", () => {
    const record = (scope: unknown) => {
        state.scopes.push(scope);
        return {};
    };
    return {
        addKey: async (scope: unknown) => record(scope),
        setKeyAudience: async (scope: unknown) => record(scope),
        searchKeyAudience: async (scope: unknown) => {
            record(scope);
            return { items: [], next: null };
        }
    };
});
vi.mock("@/lib/agents/key-transfer-actions", () => ({}));
vi.mock("@/lib/polar/providers-table", () => ({
    answerProvidersPage: async () => ({ items: [], next: null })
}));

const actions = await import("@/app/(app)/account/organizations/[slug]/polar/actions");
const { audienceRefusal } = await import("@/lib/agents/key-audience-read");
const { orgKeyOwner } = await import("@/lib/agents/key-owner");
const { EVERYONE } = await import("@/lib/agents/key-audience");

const ORG_A = "0190a000-0000-7000-8000-00000000000a";
const ORG_B = "0190a000-0000-7000-8000-00000000000b";
const TEAM_A = "0190a000-0000-7000-8000-0000000000e1";
const TEAM_B = "0190a000-0000-7000-8000-0000000000e2";
const GROUP = "0190a000-0000-7000-8000-0000000000f1";

beforeEach(() => {
    state.allowed = true;
    state.orgs = new Map([
        [ORG_A, "acme"],
        [ORG_B, "other"]
    ]);
    state.teams = [
        { id: TEAM_A, orgId: ORG_A },
        { id: TEAM_B, orgId: ORG_B }
    ];
    state.orgRoles = [{ orgId: ORG_A, slug: "admin" }];
    state.groups = [GROUP];
    state.scopes = [];
});

describe("organization key actions", () => {
    it("write the organization's own rows, as the signed-in manager", async () => {
        await actions.addOrgModelKeyAction(ORG_A, {});
        expect(state.scopes[0]).toEqual({
            owner: orgKeyOwner(ORG_A),
            actorId: "u1",
            path: "/account/organizations/acme/polar",
            audit: "org",
            sessionId: "s1"
        });
    });

    it("refuse somebody without polar.manage, before any write", async () => {
        state.allowed = false;
        await expect(actions.addOrgModelKeyAction(ORG_A, {})).rejects.toThrow();
        await expect(actions.audienceOrgModelKeyAction(ORG_A, {})).rejects.toThrow();
        await expect(actions.orgProvidersPageAction(ORG_A, null, {})).rejects.toThrow();
        expect(state.scopes).toEqual([]);
    });

    it("refuse an id that is not an organization", async () => {
        await expect(actions.addOrgModelKeyAction("not-a-uuid", {})).rejects.toThrow();
        await expect(
            actions.addOrgModelKeyAction("0190a000-0000-7000-8000-0000000000ff", {})
        ).rejects.toThrow();
        expect(state.scopes).toEqual([]);
    });
});

describe("what an audience may name", () => {
    it("lets an organization key name its own teams and roles", async () => {
        expect(
            await audienceRefusal(orgKeyOwner(ORG_A), {
                ...EVERYONE,
                teams: [TEAM_A],
                orgRoles: ["admin"]
            })
        ).toBeNull();
    });

    it("refuses another organization's team, an unknown role, and the deployment's groups", async () => {
        expect(await audienceRefusal(orgKeyOwner(ORG_A), { ...EVERYONE, teams: [TEAM_B] })).toBe(
            "teams"
        );
        expect(
            await audienceRefusal(orgKeyOwner(ORG_A), { ...EVERYONE, orgRoles: ["ghost"] })
        ).toBe("orgRoles");
        expect(await audienceRefusal(orgKeyOwner(ORG_A), { ...EVERYONE, groups: [GROUP] })).toBe(
            "groups"
        );
    });

    it("lets a deployment key name its groups and any team, never an organization role", async () => {
        expect(
            await audienceRefusal(null, { ...EVERYONE, groups: [GROUP], teams: [TEAM_B] })
        ).toBeNull();
        expect(await audienceRefusal(null, { ...EVERYONE, orgRoles: ["admin"] })).toBe("orgRoles");
    });

    it("refuses any restriction on an account's own keys", async () => {
        expect(await audienceRefusal("u1", EVERYONE)).toBeNull();
        expect(await audienceRefusal("u1", { ...EVERYONE, groups: [GROUP] })).toBe("owner");
    });
});
