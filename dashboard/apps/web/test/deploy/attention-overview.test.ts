/**
 * What Deploy's first screen says needs a look: the services and databases that
 * do, the most pressing first, and never one from an environment the reader is
 * kept out of.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceAttention } from "@/lib/deploy/attention";

const row = (id: string, project = "shop", environment = "production", more = {}) => ({
    id,
    name: id,
    environment: {
        id: `${project}-${environment}`,
        name: environment,
        isDefault: environment === "production",
        project: { id: project, name: project }
    },
    ...more
});
const applications = vi.fn(async (_query: unknown) => [] as unknown[]);
const databases = vi.fn(async (_query: unknown) => [] as unknown[]);
vi.mock("@polaris/db", () => ({
    prisma: { application: { findMany: applications }, managedDatabase: { findMany: databases } }
}));
vi.mock("@/lib/deploy-service", () => ({ scopedProjectWhere: async () => ({ orgId: null }) }));
vi.mock("@/lib/deploy/managed-projects", () => ({ polarisProjectIds: async () => new Set(["polaris-own"]) }));
const crashing = new Set<string>();
vi.mock("@/lib/service-crashes/service", () => ({ crashingServices: async () => crashing }));
const wrong = new Map<string, Partial<ServiceAttention>>();
vi.mock("@/lib/deploy/project-glance", () => ({ serviceAttention: async () => wrong }));
const reach: Record<string, string[] | null> = {};
const projectAccess = vi.fn(async (id: string) => (id in reach ? { environmentIds: reach[id] } : null));
vi.mock("@/lib/deploy-project-access", () => ({
    projectAccess,
    accessCan: () => true,
    accessInEnvironment: (held: { environmentIds: string[] | null }, id: string) =>
        held.environmentIds === null || held.environmentIds.includes(id)
}));

const { attentionOverview, ATTENTION_MOST } = await import("@/lib/deploy/attention-overview");

beforeEach(() => {
    vi.clearAllMocks();
    wrong.clear();
    crashing.clear();
    for (const key of Object.keys(reach)) delete reach[key];
    reach.shop = null;
});

describe("what needs a look", () => {
    it("is nothing, and settles no access, while everything is fine", async () => {
        applications.mockResolvedValueOnce([row("web")]);
        expect(await attentionOverview("me", null)).toEqual({ items: [], total: 0 });
        expect(projectAccess).not.toHaveBeenCalled();
    });

    it("names services and databases, the most pressing first", async () => {
        applications.mockResolvedValueOnce([row("cron"), row("web", "shop", "staging")]);
        databases.mockResolvedValueOnce([row("main", "shop", "production", { status: "running" }), row("old", "shop", "production", { status: "failed" })]);
        wrong.set("cron", { cronFailing: true });
        wrong.set("web", { domainDown: true, deployFailed: true });
        crashing.add("main");
        const { items, total } = await attentionOverview("me", null);
        expect(total).toBe(4);
        expect(items.map((item) => [item.id, item.kind, item.reasons])).toEqual([
            ["main", "database", ["crashing"]],
            ["old", "database", ["deployFailed"]],
            ["web", "application", ["deployFailed", "domainDown"]],
            ["cron", "application", ["cronFailing"]]
        ]);
        expect(items[2]).toMatchObject({ environment: "staging", isDefault: false });
    });

    it("keeps to the environments the reader reaches", async () => {
        applications.mockResolvedValueOnce([row("web"), row("api", "shop", "staging"), row("secret", "other")]);
        for (const id of ["web", "api", "secret"]) wrong.set(id, { deployFailed: true });
        reach.shop = ["shop-staging"];
        expect((await attentionOverview("me", null)).items.map((item) => item.id)).toEqual(["api"]);
    });

    it("leaves out the bin and the projects Polaris runs for itself", async () => {
        await attentionOverview("me", "org");
        expect(applications.mock.calls[0]?.[0]).toMatchObject({
            where: {
                binnedAt: null,
                environment: { project: { AND: [{ orgId: null }, { id: { notIn: ["polaris-own"] } }] } }
            }
        });
    });

    it("names so many and counts them all", async () => {
        const many = Array.from({ length: ATTENTION_MOST + 7 }, (_, index) => row(`s${index}`));
        applications.mockResolvedValueOnce(many);
        for (const one of many) wrong.set(one.id, { deployFailed: true });
        const { items, total } = await attentionOverview("me", null);
        expect([items.length, total]).toEqual([ATTENTION_MOST, ATTENTION_MOST + 7]);
    });
});
