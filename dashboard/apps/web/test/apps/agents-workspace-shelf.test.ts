/**
 * Agent sessions, organization environments and scheduled tasks follow the
 * workspace that is open: each list reads only the open shelf, somebody who is
 * not a member of the open organization sees and starts nothing there, a role
 * without `agents.manage` cannot start the organization's agent work, and rows
 * made before agents could belong to an organization stay on the personal shelf.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const currentShelf = vi.fn(async (_userId: string) => ({ orgId: null as string | null, orgName: null }));
const orgAccess = vi.fn(
    async (_actor: unknown, _orgId: string): Promise<{ role: string | null; permissions: readonly string[] } | null> =>
        null
);
vi.mock("@/lib/workspace-host", () => ({ currentShelf, orgAccess }));
vi.mock("@/lib/session", () => ({ userHasManage: async () => false }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({}) }));
vi.mock("@polaris/storage", () => ({
    CredentialDecryptError: class extends Error {},
    decryptCredentials: () => ({}),
    encryptCredentials: () => ""
}));
vi.mock("@/lib/agents/session-queue", () => ({}));
vi.mock("@/lib/agents/session-runtime", () => ({}));
vi.mock("@/lib/agents/session-service", () => ({}));

const environmentFindMany = vi.fn(async (_args: { where: unknown }) => [] as unknown[]);
const scheduleFindMany = vi.fn(async (_args: { where: unknown }) => [] as unknown[]);
vi.mock("@polaris/db", () => ({
    Prisma: {},
    prisma: {
        organization: { findMany: async () => [{ id: "00000000-0000-4000-8000-000000000001" }] },
        agentEnvironment: { findMany: environmentFindMany },
        agentEnvironmentDefault: { findUnique: async () => null },
        agentSessionSchedule: { findMany: scheduleFindMany },
        agentSession: { findMany: async () => [] },
        user: { findUnique: async () => null },
        userSetting: { findUnique: async () => null }
    }
}));

const shelf = await import("@/lib/agents/shelf");
const { sessionSearchWhere } = await import("@/lib/agents/session-search");
const { actorForUser } = await import("@/lib/agents/environments/actor");
const store = await import("@/lib/agents/environments/store");
const schedules = await import("@/lib/agents/session-schedules");

const ORG = "00000000-0000-4000-8000-000000000001";
const user = { id: "member", isAdmin: false };

function openOrg(permissions: readonly string[] | null) {
    currentShelf.mockResolvedValue({ orgId: ORG, orgName: null });
    orgAccess.mockResolvedValue(permissions ? { role: "member", permissions } : null);
}

beforeEach(() => {
    currentShelf.mockResolvedValue({ orgId: null, orgName: null });
    orgAccess.mockResolvedValue(null);
    environmentFindMany.mockClear();
    scheduleFindMany.mockClear();
});

describe("the open agent shelf", () => {
    it("is the personal shelf, where everything made before stays, when no organization is open", async () => {
        const open = await shelf.openAgentShelf(user);
        expect(open).toEqual({ orgId: null, member: true, canManage: true });
        expect(shelf.agentShelfOrg(open)).toEqual({ orgId: null });
    });

    it("lists nothing and starts nothing in an organization this person left", async () => {
        openOrg(null);
        const open = await shelf.openAgentShelf(user);
        expect(open.member).toBe(false);
        expect(open.canManage).toBe(false);
        expect(shelf.agentShelfOrg(open)).toBeNull();
    });

    it("lets a role start the organization's agent work only with agents.manage", async () => {
        openOrg(["tasks.manage"]);
        expect((await shelf.openAgentShelf(user)).canManage).toBe(false);
        openOrg([shelf.ORG_AGENTS_PERMISSION]);
        const open = await shelf.openAgentShelf(user);
        expect(open.canManage).toBe(true);
        expect(shelf.agentShelfOrg(open)).toEqual({ orgId: ORG });
    });

    it("places a stored row on its own shelf only", async () => {
        openOrg([shelf.ORG_AGENTS_PERMISSION]);
        const open = await shelf.openAgentShelf(user);
        expect(shelf.onAgentShelf(open, ORG)).toBe(true);
        expect(shelf.onAgentShelf(open, null)).toBe(false);
    });
});

describe("session search", () => {
    it("reads one shelf when named, every shelf when not", () => {
        expect(sessionSearchWhere("member", "fix", ORG)).toMatchObject({ startedById: "member", orgId: ORG });
        expect(sessionSearchWhere("member", "fix", null)).toMatchObject({ orgId: null });
        expect(sessionSearchWhere("member", "fix")).not.toHaveProperty("orgId");
    });
});

describe("organization environments", () => {
    it("are not this person's to see on an organization they left", async () => {
        openOrg(null);
        expect(await actorForUser({ ...user, viewingAs: null } as never)).toBeNull();
    });

    it("show the open organization's shared ones beside the person's own", async () => {
        openOrg([shelf.ORG_AGENTS_PERMISSION]);
        const actor = await actorForUser({ ...user, viewingAs: null } as never);
        expect(actor).toMatchObject({ orgId: ORG, manageOrganization: true });
        await store.listEnvironments(actor!);
        expect(environmentFindMany.mock.calls[0]![0].where).toEqual({
            OR: [{ ownerId: "member" }, { scope: "organization", ownerId: null, orgId: ORG }]
        });
    });

    it("keep the legacy shared ones on the personal shelf", async () => {
        const actor = await actorForUser({ ...user, viewingAs: null } as never);
        await store.listEnvironments(actor!);
        expect(environmentFindMany.mock.calls[0]![0].where).toEqual({
            OR: [{ ownerId: "member" }, { scope: "organization", ownerId: null, orgId: null }]
        });
    });

    it("cannot be kept by a role without agents.manage", async () => {
        openOrg(["tasks.manage"]);
        expect(await actorForUser({ ...user, viewingAs: null } as never)).toMatchObject({ manageOrganization: false });
    });

    it("reach the API and MCP tools, which name no shelf, from the person's organizations only", async () => {
        await store.listEnvironments({ userId: "member", manageOrganization: false });
        expect(environmentFindMany.mock.calls[0]![0].where).toEqual({
            OR: [
                { ownerId: "member" },
                {
                    scope: "organization",
                    ownerId: null,
                    OR: [{ orgId: null }, { orgId: { in: [ORG] } }]
                }
            ]
        });
    });
});

describe("scheduled tasks", () => {
    it("list one shelf's tasks when named, every one's when not", async () => {
        await schedules.listPersonalSchedules("member", ORG);
        expect(scheduleFindMany.mock.calls[0]![0].where).toEqual({ createdById: "member", orgId: ORG });
        await schedules.listPersonalSchedules("member");
        expect(scheduleFindMany.mock.calls[1]![0].where).toEqual({ createdById: "member" });
    });
});
