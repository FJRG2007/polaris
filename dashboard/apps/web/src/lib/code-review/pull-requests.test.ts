import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const repos = vi.fn();
const repo = vi.fn();
const update = vi.fn();
const runs = vi.fn();

vi.mock("@polaris/db", () => ({
    prisma: {
        agentRepo: { findMany: repos, findFirst: repo, update },
        agentRun: { findMany: runs }
    }
}));
vi.mock("@/lib/polar/shelf", () => ({ polarScope: () => ({}) }));
vi.mock("@/lib/agents/run-status-comment", () => ({
    publicRunReason: () => "The agent stopped responding."
}));
vi.mock("@/lib/github-service", () => ({
    githubAppInstallationToken: async () => "token",
    githubAppHandle: async () => "polaris-bot"
}));

const lib = await import("./pull-requests");

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const pull = (number: number, from = "acme/api") => ({
    number,
    title: `Change ${number}`,
    state: "open",
    draft: false,
    updated_at: "2026-01-02T00:00:00Z",
    user: { login: "octocat" },
    head: { sha: "abcdef1234", repo: { full_name: from } }
});

beforeEach(() => {
    vi.clearAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

describe("listReviewPulls", () => {
    it("joins each pull request with its latest run and last reviewed commit", async () => {
        repos.mockResolvedValue([{ id: "r1", repoFullName: "acme/api", skippedPrs: [2] }]);
        runs.mockResolvedValueOnce([
            { id: "run1", repoId: "r1", prNumber: 1, state: "failed", error: "x", failureKind: "hang" }
        ]).mockResolvedValueOnce([{ repoId: "r1", prNumber: 1, headSha: "old0000" }]);
        vi.stubGlobal("fetch", vi.fn(async () => json([pull(1), pull(2, "stranger/api")])));

        const page = await lib.listReviewPulls("owner", null, { repoId: null, cursor: null });

        expect(page.next).toBeNull();
        expect(page.rows[0]).toMatchObject({
            run: { id: "run1", state: "failed", reason: "The agent stopped responding." },
            reviewedSha: "old0000",
            paused: false,
            fromFork: false
        });
        expect(page.rows[1]).toMatchObject({ run: null, paused: true, fromFork: true });
    });

    it("names a repository GitHub would not list, and pages a full one", async () => {
        repos.mockResolvedValue([
            { id: "r1", repoFullName: "acme/api", skippedPrs: [] },
            { id: "r2", repoFullName: "acme/web", skippedPrs: [] }
        ]);
        runs.mockResolvedValue([]);
        const full = Array.from({ length: lib.PULLS_PAGE_SIZE }, (_, index) => pull(index + 1));
        vi.stubGlobal(
            "fetch",
            vi.fn(async (url: string) =>
                url.includes("/acme/api/") ? new Response("", { status: 500 }) : json(full)
            )
        );

        const page = await lib.listReviewPulls("owner", null, { repoId: null, cursor: null });

        expect(page.unreachable).toEqual(["acme/api"]);
        expect(page.next).toBe("acme/web#2");
    });
});

describe("setPullPaused", () => {
    it("adds and removes a pull request, and refuses another person's repository", async () => {
        repo.mockResolvedValueOnce({ skippedPrs: [1] });
        await lib.setPullPaused("owner", "r1", 2, true);
        expect(update).toHaveBeenLastCalledWith({
            where: { id: "r1" },
            data: { skippedPrs: [1, 2] }
        });
        repo.mockResolvedValueOnce({ skippedPrs: [1, 2] });
        await lib.setPullPaused("owner", "r1", 1, false);
        expect(update).toHaveBeenLastCalledWith({ where: { id: "r1" }, data: { skippedPrs: [2] } });
        repo.mockResolvedValueOnce(null);
        expect(await lib.setPullPaused("owner", "r1", 1, true)).toBe(false);
    });
});

describe("resolveReviewThreads", () => {
    it("resolves only the app's own open threads", async () => {
        const thread = (id: string, login: string, isResolved = false) => ({
            id,
            isResolved,
            comments: { nodes: [{ author: { login } }] }
        });
        const call = vi.fn(async (_url: string, init: { body: string }) =>
            json(
                init.body.includes("mutation")
                    ? { data: {} }
                    : {
                          data: {
                              repository: {
                                  pullRequest: {
                                      reviewThreads: {
                                          nodes: [
                                              thread("a", "polaris-bot"),
                                              thread("b", "octocat"),
                                              thread("c", "polaris-bot", true)
                                          ]
                                      }
                                  }
                              }
                          }
                      }
            )
        );
        vi.stubGlobal("fetch", call);

        expect(await lib.resolveReviewThreads("acme/api", 1)).toBe(1);
        expect(call).toHaveBeenCalledTimes(2);
        expect(call.mock.calls[1]![1].body).toContain('"id":"a"');
    });
});
