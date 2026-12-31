/**
 * The check for new commits, for repositories on GitHub and off it: a first
 * sighting is only noted, a new commit deploys once, and a service that watches
 * paths is judged on what moved since it last deployed.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    apps: [] as Record<string, unknown>[],
    head: {} as Record<string, string>,
    changed: [] as string[],
    updates: [] as unknown[],
    lookups: 0
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        application: {
            findMany: async () => state.apps,
            update: async (input: unknown) => void state.updates.push(input)
        }
    }
}));
vi.mock("@/lib/backup-access", () => ({ dataSaverActive: vi.fn() }));
vi.mock("@/lib/offline/outbound-lookup", () => ({ internetOffline: () => false }));
vi.mock("@/lib/deploy/environments", () => ({ reconcilePullRequestPreviews: vi.fn() }));
vi.mock("@/lib/deploy/pushed-commit", () => ({ deployPushedCommit: vi.fn() }));
const deploy = vi.fn(async (..._args: unknown[]) => true);
vi.mock("@/lib/deploy/ci-wait", () => ({ deployOrHold: deploy, pollCiWaits: vi.fn() }));
vi.mock("@/lib/deploy/source-repository", () => ({
    sourceRepository: async (_owner: string, url: string) => {
        state.lookups += 1;
        const name = url.replace("https://", "");
        if (!(name in state.head)) return null;
        return {
            name,
            latestCommit: async () => ({
                sha: state.head[name],
                message: "feat: x",
                authorName: null,
                authorAvatarUrl: null
            }),
            changedFiles: async () => state.changed
        };
    }
}));

const { pollAutoDeploys } = await import("@/lib/deploy/auto-deploy-poller");
const REPO = "gitlab.example.com/g/app";

const app = (id: string, change: Record<string, unknown> = {}) => ({
    id,
    slug: id,
    sourceConfig: JSON.stringify({ repoUrl: `https://${REPO}`, branch: "main" }),
    deployBranch: "main",
    lastDeployedSha: "old",
    waitForCi: false,
    ciWait: null,
    commitFilter: null,
    watchPaths: null,
    environment: { branch: null, project: { ownerId: "owner" } },
    ...change
});

beforeEach(() => {
    state.apps = [];
    state.head = { [REPO]: "new" };
    state.changed = [];
    state.updates = [];
    state.lookups = 0;
    deploy.mockClear();
});

describe("a repository that is not on GitHub", () => {
    it("deploys a new commit, named with its server, looking it up once for all", async () => {
        state.apps = [app("web"), app("api")];
        await pollAutoDeploys();
        expect(deploy).toHaveBeenCalledTimes(2);
        expect(deploy.mock.calls[0]?.[2]).toMatchObject({
            commitSha: "new",
            repoFullName: REPO,
            branch: "main"
        });
        expect(state.lookups).toBe(1);
    });

    it("only notes the first commit it sees, and leaves one already running", async () => {
        state.apps = [app("web", { lastDeployedSha: null }), app("api", { lastDeployedSha: "new" })];
        await pollAutoDeploys();
        expect(deploy).not.toHaveBeenCalled();
        expect(state.updates).toEqual([{ where: { id: "web" }, data: { lastDeployedSha: "new" } }]);
    });

    it("passes over a push that touched nothing the service watches", async () => {
        state.apps = [app("web", { watchPaths: "apps/web/**" })];
        state.changed = ["docs/readme.md"];
        await pollAutoDeploys();
        expect(deploy).not.toHaveBeenCalled();
        // Not knowing what moved is a reason to deploy.
        state.changed = [];
        await pollAutoDeploys();
        expect(deploy).toHaveBeenCalledTimes(1);
    });

    it("leaves a server that can only be cloned from alone", async () => {
        state.head = {};
        state.apps = [app("web")];
        await pollAutoDeploys();
        expect(deploy).not.toHaveBeenCalled();
        expect(state.updates).toEqual([]);
    });
});
