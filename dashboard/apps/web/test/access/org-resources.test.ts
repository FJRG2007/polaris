/**
 * One check for an organization's things, reached by role or by a grant of one
 * thing, and the outside collaborators it produces: people holding such a grant
 * without being on the roster.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    access: null as { permissions: readonly string[] } | null,
    live: [] as { id: string; capability: string }[],
    direct: 0,
    grants: [] as {
        id: string;
        subjectType: string;
        subjectId: string;
        principalId: string;
        capability: string;
        createdAt: Date;
        orgId?: string | null;
        endsAt?: Date | null;
        maxUses?: number | null;
        uses?: number;
    }[],
    sql: "",
    members: [] as string[],
    ownerId: "owner-1"
}));

vi.mock("@/lib/orgs/org-service", () => ({ resolveOrgAccess: async () => state.access }));
vi.mock("@/lib/access/grants", () => ({ liveGrants: async () => state.live }));
vi.mock("@polaris/db", () => ({
    prisma: {
        $queryRaw: async (
            strings: TemplateStringsArray,
            orgId: string,
            now: Date,
            limit: number
        ) => {
            state.sql = strings.join("?");
            return state.grants
                .filter((grant) => grant.orgId === orgId)
                .filter((grant) => !grant.endsAt || grant.endsAt >= now)
                .filter((grant) => grant.maxUses == null || (grant.uses ?? 0) < grant.maxUses)
                .filter(
                    (grant) =>
                        !state.members.includes(grant.principalId) &&
                        grant.principalId !== state.ownerId
                )
                .reverse()
                .slice(0, limit)
                .map((grant) => ({ id: grant.id }));
        },
        accessGrant: {
            count: async () => state.direct,
            findMany: async ({
                where
            }: {
                where: {
                    id?: { in: string[] };
                    principalId?: string;
                    subjectId?: { in: string[] };
                };
            }) =>
                where.id
                    ? state.grants.filter((grant) => where.id?.in.includes(grant.id))
                    : state.grants.filter(
                          (grant) =>
                              grant.principalId === where.principalId &&
                              where.subjectId?.in.includes(grant.subjectId)
                      )
        },
        organization: {
            findUnique: async () => ({ ownerId: state.ownerId }),
            findMany: async ({ where }: { where: { ownerId: string } }) =>
                where.ownerId === state.ownerId ? [{ id: "org-1" }] : []
        },
        organizationMember: {
            findMany: async ({ where }: { where: { userId: string | { in: string[] } } }) =>
                typeof where.userId === "string"
                    ? state.members.includes(where.userId)
                        ? [{ orgId: "org-1", userId: where.userId }]
                        : []
                    : state.members
                          .filter((id) => (where.userId as { in: string[] }).in.includes(id))
                          .map((userId) => ({ userId }))
        },
        user: {
            findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
                where.id.in.map((id) => ({ id, name: `Person ${id}`, username: id, image: null }))
        },
        remoteComputer: {
            findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
                where.id.in.map((id) => ({ id, name: `VM ${id}` }))
        },
        taskSpace: { findMany: async () => [] },
        noteSpace: { findMany: async () => [] },
        chatSpace: { findMany: async () => [] }
    }
}));

const core = await import("@polaris/core");
core.registerAppShareSubjects("remote-desktops", [
    {
        subject: "remote-desktops.computer",
        capabilities: ["view", "connect"],
        table: "RemoteComputer",
        label: { "en-US": "a remote computer" }
    }
] as unknown as Parameters<typeof core.registerAppShareSubjects>[1]);
const { orgResourceAccess, outsideCollaborators, outsideGrantedIds } =
    await import("@/lib/access/org-resources");

const actor = { id: "visitor", isAdmin: false };
const SUBJECT = "remote-desktops.computer" as Parameters<typeof orgResourceAccess>[1];
const ROLE = ["remote-desktops.connect", "remote-desktops.manage"];

beforeEach(() => {
    state.access = null;
    state.live = [];
    state.direct = 0;
    state.grants = [];
    state.members = [];
});

describe("orgResourceAccess", () => {
    it("lets a member in through a role that reaches every thing of the kind", async () => {
        state.access = { permissions: ["org.read", "remote-desktops.connect"] };
        expect(await orgResourceAccess(actor, SUBJECT, "vm-1", "org-1", "connect", ROLE)).toEqual({
            allowed: true,
            via: "role",
            member: true
        });
    });

    it("keeps the owner and admins reaching everything through the wildcard", async () => {
        state.access = { permissions: ["*"] };
        expect(
            (await orgResourceAccess(actor, SUBJECT, "vm-1", "org-1", "connect", ROLE)).via
        ).toBe("role");
    });

    it("refuses a guest member with no grant and no role permission", async () => {
        state.access = { permissions: [] };
        expect(await orgResourceAccess(actor, SUBJECT, "vm-1", "org-1", "connect", ROLE)).toEqual({
            allowed: false,
            via: null,
            member: true
        });
    });

    it("lets a guest member in through a grant of that one thing", async () => {
        state.access = { permissions: [] };
        state.live = [{ id: "g1", capability: "connect" }];
        expect(
            (await orgResourceAccess(actor, SUBJECT, "vm-1", "org-1", "connect", ROLE)).via
        ).toBe("grant");
    });

    it("lets somebody off the roster in only by a grant addressed to them by name", async () => {
        state.live = [{ id: "g1", capability: "connect" }];
        state.direct = 1;
        expect(await orgResourceAccess(actor, SUBJECT, "vm-1", "org-1", "connect", ROLE)).toEqual({
            allowed: true,
            via: "grant",
            member: false
        });
        state.direct = 0;
        expect(
            (await orgResourceAccess(actor, SUBJECT, "vm-1", "org-1", "connect", ROLE)).allowed
        ).toBe(false);
    });

    it("does not let a weaker grant stand in for a stronger capability", async () => {
        state.access = { permissions: [] };
        state.live = [{ id: "g1", capability: "view" }];
        expect(
            (await orgResourceAccess(actor, SUBJECT, "vm-1", "org-1", "connect", ROLE)).allowed
        ).toBe(false);
        expect(
            (await orgResourceAccess(actor, SUBJECT, "vm-1", "org-1", "view", ROLE)).allowed
        ).toBe(true);
    });
});

describe("outside collaborators", () => {
    const grant = (id: string, principalId: string, subjectId: string) => ({
        id,
        subjectType: "remote-desktops.computer",
        subjectId,
        principalId,
        capability: "connect",
        createdAt: new Date(2026, 0, Number(id.slice(1))),
        orgId: "org-1"
    });

    it("lists people holding a grant who are neither members nor the owner, grouped, with names", async () => {
        state.members = ["member-1"];
        state.grants = [
            grant("g1", "outsider", "vm-1"),
            grant("g2", "member-1", "vm-1"),
            grant("g3", "owner-1", "vm-2"),
            grant("g4", "outsider", "vm-2")
        ];
        const people = await outsideCollaborators("org-1");
        expect(people.map((person) => person.userId)).toEqual(["outsider"]);
        expect(people[0]?.grants.map((one) => [one.grantId, one.name])).toEqual([
            ["g1", "VM vm-1"],
            ["g4", "VM vm-2"]
        ]);
    });

    it("leaves off grants that ran out, and keeps the roster out of the query before its limit", async () => {
        const past = new Date(Date.now() - 60_000);
        state.grants = [
            { ...grant("g1", "outsider", "vm-1"), endsAt: past },
            { ...grant("g2", "outsider", "vm-2"), maxUses: 2, uses: 2 },
            grant("g3", "outsider", "vm-3")
        ];
        const people = await outsideCollaborators("org-1");
        expect(people[0]?.grants.map((one) => one.grantId)).toEqual(["g3"]);
        expect(state.sql).toMatch(
            /NOT EXISTS[\s\S]*"OrganizationMember"[\s\S]*NOT EXISTS[\s\S]*"ownerId"[\s\S]*LIMIT/
        );
        expect(state.sql).toMatch(/"endsAt"[\s\S]*"maxUses"/);
    });

    it("is empty when nothing was handed out", async () => {
        expect(await outsideCollaborators("org-1")).toEqual([]);
    });

    it("names the things somebody reaches from off the roster, and none they reach as a member", async () => {
        state.grants = [grant("g1", "visitor", "vm-1")];
        expect(await outsideGrantedIds("visitor", SUBJECT, ["vm-1", "vm-9"])).toEqual(["vm-1"]);
        state.members = ["visitor"];
        expect(await outsideGrantedIds("visitor", SUBJECT, ["vm-1"])).toEqual([]);
    });
});
