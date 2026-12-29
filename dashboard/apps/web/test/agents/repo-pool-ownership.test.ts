/** A repository can only be pointed at a runner pool its account may use. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const POOL = "018f2b7a-0000-7000-8000-0000000000a1";
const REPO = "018f2b7a-0000-7000-8000-0000000000b1";

const mocks = vi.hoisted(() => ({
    findPool: vi.fn(),
    inherited: vi.fn(),
    upsert: vi.fn(async () => null),
    current: { poolId: null as string | null }
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/session", () => ({
    requirePermission: async () => ({ id: "user-b", isAdmin: false })
}));
vi.mock("@/lib/polar/shelf", () => ({ polarShelfOrg: async () => undefined }));
vi.mock("@polaris/db", () => ({ prisma: { runnerPool: { findFirst: mocks.findPool } } }));
vi.mock("@/lib/agents/model-keys", () => ({ providersFor: async () => ["anthropic"] }));
vi.mock("@/lib/agents/agent-defaults-service", () => ({ inheritedConfig: mocks.inherited }));
vi.mock("@/lib/agents/agent-repo-service", () => ({
    getAgentRepo: async () => ({
        id: REPO,
        repoFullName: "fixture/repo",
        installationId: "1",
        isPrivate: true,
        poolId: mocks.current.poolId
    }),
    upsertAgentRepo: mocks.upsert
}));

const { updateRepoConfigAction } = await import("@/app/(app)/polar/code-review/agent-actions");

const input = {
    repoId: REPO,
    config: {
        execution: "runners",
        poolId: POOL,
        model: "anthropic/fixture-model",
        effort: "medium",
        push: "restricted",
        shell: "restricted",
        enabled: true,
        pullRequests: true,
        issues: true,
        gate: null,
        review: null
    }
};

beforeEach(() => {
    vi.clearAllMocks();
    mocks.current.poolId = null;
    mocks.findPool.mockResolvedValue(null);
    mocks.inherited.mockResolvedValue({ poolId: null });
});

describe("updateRepoConfigAction", () => {
    it("refuses somebody else's runner pool", async () => {
        await expect(updateRepoConfigAction(input)).resolves.toEqual({
            error: "That runner pool is not one of yours."
        });
        expect(mocks.findPool).toHaveBeenCalledWith({
            where: { id: POOL, ownerId: "user-b" },
            select: { id: true }
        });
        expect(mocks.upsert).not.toHaveBeenCalled();
    });

    it.each([
        ["the account's own", () => mocks.findPool.mockResolvedValue({ id: POOL })],
        ["the one already in use", () => (mocks.current.poolId = POOL)],
        ["the inherited one", () => mocks.inherited.mockResolvedValue({ poolId: POOL })]
    ])("saves %s", async (_name, arrange) => {
        arrange();
        await updateRepoConfigAction(input);
        expect(mocks.upsert).toHaveBeenCalled();
    });
});
