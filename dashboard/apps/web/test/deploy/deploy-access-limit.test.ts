/**
 * A limit on Deploy: resolved by the real `scopeFor` from a stored row, it
 * replaces ownership and roles with exactly the listed projects and features,
 * on every helper the actions, routes, lists and tools go through.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    isAdmin: false,
    entries: null as { id: string; features: string[] }[] | null,
    revealed: [] as string[]
}));

// The reader owns both projects, which a limit must still cap.
const PROJECTS = ["listed", "other"].map((id) => ({
    id,
    name: id,
    slug: id,
    ownerId: "u1",
    orgId: null,
    visibility: "private",
    environments: [
        {
            id: `env-${id}`,
            name: "production",
            slug: "production",
            isDefault: true,
            applications: []
        }
    ]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        user: {
            findUnique: async () => ({ isAdmin: state.isAdmin }),
            findMany: async () => [{ id: "u1", name: "Ada", username: "ada" }]
        },
        userRole: { findMany: async () => [] },
        groupMember: { findMany: async () => [] },
        userGroupMember: { findMany: async () => [] },
        policyAttachment: { findMany: async () => [] },
        resourceScope: {
            findMany: async () =>
                state.entries ? [{ app: "deploy", entries: JSON.stringify(state.entries) }] : []
        },
        project: {
            findUnique: async ({ where }: { where: { id: string } }) =>
                PROJECTS.find((entry) => entry.id === where.id) ?? null,
            findMany: async ({ where }: { where?: { id?: { in?: string[] } } } = {}) =>
                PROJECTS.filter((entry) => !where?.id?.in || where.id.in.includes(entry.id))
        },
        projectMember: { findMany: async () => [] },
        application: {
            findUnique: async ({ where }: { where: { id: string } }) => ({
                environmentId: `env-${where.id}`,
                environment: { projectId: where.id }
            })
        }
    }
}));
vi.mock("@polaris/auth", async () => ({
    scopeFor: (await import("../../../../packages/auth/src/resource-scopes")).scopeFor,
    canOn: async () => false,
    grantedResourceIds: async () => ({ ids: [], everyOne: false })
}));
vi.mock("@/lib/orgs/org-service", () => ({
    memberOrgIds: async () => [],
    orgIdsWhere: async () => [],
    teamIdsFor: async () => [],
    orgCan: () => false,
    resolveOrgAccess: async () => null,
    requireOrgPermission: async () => undefined
}));
vi.mock("@/lib/env-var-service", () => ({
    listEnvVars: async () => [{ id: "v1", key: "K", value: "plain", isSecret: false }],
    revealEnvVar: async () => "secret"
}));
vi.mock("@/lib/i18n/request", () => ({
    getTranslations: async () => Object.assign((key: string) => key, { has: () => true })
}));
vi.mock("@/lib/session", () => ({
    requirePermission: async () => ({ id: "u1", isAdmin: false }),
    requireUser: async () => ({ id: "u1", isAdmin: false })
}));
vi.mock("@/lib/deploy/managed-projects", () => ({ polarisProjectIds: async () => new Set() }));
vi.mock("@/lib/deploy-service", () => ({ getApplicationDeployStatuses: async () => ({}) }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn() }));
vi.mock("@/lib/activity/activity", () => ({ record: async () => undefined }));
vi.mock("@/lib/deploy-audit", () => ({ recordDeployAudit: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const access = await import("@/lib/deploy-project-access");
const surface = await import("@/lib/deploy/api/surface");

const variables = await import("@/app/(app)/apps/deploy/variable-actions");
const { SCOPE_SOURCES } = await import("@/lib/access-scopes/sources");

function limit(...features: string[]) {
    state.entries = [{ id: "listed", features }];
}

const reaches = (capability: Parameters<typeof access.requireApplicationAccess>[2]) =>
    access.requireApplicationAccess("listed", "u1", capability).then(
        () => true,
        () => false
    );

beforeEach(() => {
    state.isAdmin = false;
    state.entries = null;
});

describe("a Deploy limit", () => {
    it("leaves an unlimited owner and an administrator as they were", async () => {
        await expect(access.visibleProjectIds("u1")).resolves.toEqual(["listed", "other"]);
        limit("view");
        state.isAdmin = true;
        await expect(access.projectAccess("other", "u1")).resolves.toMatchObject({
            isOwner: true
        });
    });

    it("reaches the listed projects only, even ones the account owns", async () => {
        limit("view");
        await expect(access.visibleProjectIds("u1")).resolves.toEqual(["listed"]);
        await expect(access.projectAccess("other", "u1")).resolves.toBeNull();
        await expect(access.requireApplicationAccess("other", "u1")).rejects.toThrow();
        await expect(access.managedProjectWhere("u1")).resolves.toEqual({ id: { in: [] } });
    });

    it.each([
        ["view", { read: true, write: false, export: false, manage: false }],
        ["edit", { read: true, write: true, export: false, manage: false }],
        ["export", { read: true, write: false, export: true, manage: false }],
        ["manage", { read: true, write: true, export: true, manage: true }]
    ])("holds what %s says", async (feature, expected) => {
        limit(feature);
        await expect(reaches("project.read")).resolves.toBe(expected.read);
        await expect(reaches("deploy.run")).resolves.toBe(expected.write);
        await expect(reaches("logs.read")).resolves.toBe(expected.export);
        await expect(reaches("service.delete")).resolves.toBe(expected.manage);
        await expect(access.limitAllows("u1", "listed", "manage")).resolves.toBe(
            expected.manage
        );
    });

    it("opens a terminal only with both editing and exporting", async () => {
        limit("edit");
        await expect(reaches("console.use")).resolves.toBe(false);
        limit("edit", "export");
        await expect(reaches("console.use")).resolves.toBe(true);
    });

    it("grants a listed project the account had no way into", async () => {
        state.entries = [{ id: "listed", features: ["edit"] }];
        await expect(access.projectAccess("listed", "stranger")).resolves.toMatchObject({
            isOwner: false,
            mayExport: false
        });
    });

    it("lets no new project be made", async () => {
        limit("manage");
        await expect(
            access.mayCreateProjectIn({ id: "u1", isAdmin: false }, null)
        ).resolves.toBe(false);
    });
});

describe("the tools and the API", () => {
    const caller = {
        userId: "u1",
        scopes: ["deploy.read" as const, "deploy.manage" as const],
        keyId: "key-1",
        projectId: null,
        via: "api" as const
    };

    it("list the listed projects only", async () => {
        limit("view");
        const lines = await surface.listProjects(caller);
        expect(lines.map((line) => line.slug)).toEqual(["listed"]);
    });

    it("refuse reading logs with editing alone", async () => {
        limit("edit");
        await expect(
            access.requireApplicationAccess("listed", "u1", "logs.read")
        ).rejects.toThrow();
    });
});

describe("an export action", () => {
    const reveal = () =>
        variables.revealEnvScopeAction({ scope: "application", scopeId: "listed" });

    it("hands every value over with export only", async () => {
        limit("edit");
        await expect(reveal()).resolves.toEqual({ error: "common.accessLimit" });
        limit("edit", "export");
        await expect(reveal()).resolves.toEqual({ values: { v1: "plain" } });
    });
});

describe("the limit picker", () => {
    it("names Deploy projects with whose they are", async () => {
        await expect(SCOPE_SOURCES.deploy.labels(["listed"])).resolves.toEqual([
            { id: "listed", label: "listed (Ada)" }
        ]);
    });
});

describe("the project list and search", () => {
    it("are narrowed to the listed projects", async () => {
        const service =
            await vi.importActual<typeof import("@/lib/deploy-service")>("@/lib/deploy-service");
        limit("view");
        await expect(service.visibleProjectWhere("u1")).resolves.toEqual({
            id: { in: ["listed"] }
        });
    });
});
