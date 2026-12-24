import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const repos = vi.fn();
const execute = vi.fn();
const runs = vi.fn();

vi.mock("@polaris/db", () => ({
    prisma: {
        agentRepo: { findMany: repos },
        $executeRaw: execute,
        $queryRaw: runs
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
            {
                id: "run1",
                repoId: "r1",
                prNumber: 1,
                state: "failed",
                error: "x",
                failureKind: "hang"
            }
        ]).mockResolvedValueOnce([{ repoId: "r1", prNumber: 1, headSha: "old0000" }]);
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => json([pull(1), pull(2, "stranger/api")]))
        );

        const page = await lib.listReviewPulls("owner", null, lib.pullsQuerySchema.parse({ repoId: null, cursor: null }));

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

        const page = await lib.listReviewPulls("owner", null, lib.pullsQuerySchema.parse({ repoId: null, cursor: null }));

        expect(page.unreachable).toEqual(["acme/api"]);
        expect(page.next).toBe("acme/web#2");
    });
});

describe("open findings", () => {
    it("counts the app's unresolved threads and narrows the page to them", async () => {
        repos.mockResolvedValue([{ id: "r1", repoFullName: "acme/api", skippedPrs: [] }]);
        const reviewed = [1, 2].map((prNumber) => ({ repoId: "r1", prNumber, headSha: "abc" }));
        runs.mockResolvedValueOnce([]).mockResolvedValueOnce(reviewed);
        const thread = (login: string, isResolved: boolean) => ({
            isResolved,
            comments: { nodes: [{ author: { login } }] }
        });
        const counted = (nodes: unknown[]) => ({
            reviewThreads: { nodes, pageInfo: { hasPreviousPage: false } }
        });
        vi.stubGlobal(
            "fetch",
            vi.fn(async (url: string) =>
                url.endsWith("/graphql")
                    ? json({
                          data: {
                              repository: {
                                  p1: counted([
                                      thread("polaris-bot", false),
                                      thread("polaris-bot", true),
                                      thread("octocat", false)
                                  ]),
                                  p2: counted([])
                              }
                          }
                      })
                    : json([pull(1), pull(2)])
            )
        );

        const page = await lib.listReviewPulls(
            "owner",
            null,
            lib.pullsQuerySchema.parse({ repoId: null, cursor: null, findings: true })
        );

        expect(page.rows.map((row) => [row.number, row.openFindings])).toEqual([[1, 1]]);
    });
});

describe("setPullPaused", () => {
    it("changes the list in one statement, and refuses another person's repository", async () => {
        execute.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
        expect(await lib.setPullPaused("owner", "r1", 2, true)).toBe(true);
        expect(execute.mock.calls[0]![0].join("?")).toContain("array_append");
        expect(await lib.setPullPaused("owner", "r1", 2, false)).toBe(false);
        expect(execute.mock.calls[1]![0].join("?")).toContain('"ownerId" = ?');
    });
});

describe("resolveReviewThreads", () => {
    const thread = (id: string, login: string, isResolved = false) => ({
        id,
        isResolved,
        comments: { nodes: [{ author: { login } }] }
    });
    const answering = (
        nodes: Array<ReturnType<typeof thread>>,
        resolve: (ids: string[], request: number) => unknown
    ) => {
        let requests = 0;
        const call = vi.fn(async (_url: string, init: { body: string }) => {
            const { query, variables } = JSON.parse(init.body);
            return json(
                query.startsWith("mutation")
                    ? resolve(Object.values(variables), requests++)
                    : {
                          data: {
                              repository: {
                                  pullRequest: {
                                      reviewThreads: {
                                          nodes,
                                          pageInfo: { hasNextPage: false, endCursor: null }
                                      }
                                  }
                              }
                          }
                      }
            );
        });
        vi.stubGlobal("fetch", call);
        return call;
    };
    const done = { thread: { isResolved: true } };
    const all = (ids: string[]) => ({
        data: Object.fromEntries(ids.map((_, at) => [`t${at}`, done]))
    });

    it("resolves only the app's own open threads", async () => {
        const asked: string[] = [];
        answering(
            [thread("a", "polaris-bot"), thread("b", "octocat"), thread("c", "polaris-bot", true)],
            (ids) => {
                asked.push(...ids);
                return all(ids);
            }
        );
        expect(await lib.resolveReviewThreads("acme/api", 1)).toEqual({ resolved: 1, total: 1 });
        expect(asked).toEqual(["a"]);
    });

    it("sends them in batches and counts what went through before a failure", async () => {
        const nodes = Array.from({ length: 60 }, (_, at) => thread(`t${at}`, "polaris-bot"));
        const call = answering(nodes, all);
        expect(await lib.resolveReviewThreads("acme/api", 1)).toEqual({ resolved: 60, total: 60 });
        expect(call).toHaveBeenCalledTimes(4);

        answering(nodes, (ids, request) =>
            request === 0 ? all(ids) : { data: null, errors: [{}] }
        );
        expect(await lib.resolveReviewThreads("acme/api", 1)).toEqual({ resolved: 25, total: 60 });
    });

    it("counts around a thread GitHub refused, and is a failure when it refused them all", async () => {
        const nodes = [thread("a", "polaris-bot"), thread("b", "polaris-bot")];
        answering(nodes, () => ({ data: { t0: done, t1: null }, errors: [{}] }));
        expect(await lib.resolveReviewThreads("acme/api", 1)).toEqual({ resolved: 1, total: 2 });
        answering(nodes, () => ({ data: { t0: null, t1: null }, errors: [{}] }));
        expect(await lib.resolveReviewThreads("acme/api", 1)).toBeNull();
    });
});
