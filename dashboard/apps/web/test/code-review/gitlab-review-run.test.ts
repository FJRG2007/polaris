/**
 * A GitLab review from the delivery to what is left on the merge request:
 * threads on the diff, the commit's status, no finding said twice, a push read
 * from where the last review stopped, and fixed threads resolved.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Discussion {
    id: string;
    notes: Array<Record<string, unknown>>;
}

const mocks = vi.hoisted(() => ({
    calls: [] as Array<[string, unknown]>,
    newer: null as { id: string } | null,
    earlier: null as { headSha: string } | null,
    answers: [] as string[],
    prompts: [] as string[],
    discussions: [] as Discussion[],
    rejected: new Set<number>(),
    writers: true,
    statusDown: false,
    stale: [] as Array<Record<string, unknown>>,
    mergeBase: "",
    notes: [] as string[],
    threads: [] as Array<{ body: string; position: Record<string, unknown> }>,
    statuses: [] as Array<{ commit: string; state: string; description: string }>,
    resolved: [] as string[]
}));

const DIFF = "@@ -1,2 +1,3 @@\n const a = 1;\n+const total = a / 0;\n const b = 2;";

vi.mock("@polaris/db", () => ({
    Prisma: { PrismaClientKnownRequestError: class extends Error {} },
    prisma: {
        gitlabReviewRepo: {
            findMany: async () => [
                {
                    id: "repo",
                    ownerId: "owner",
                    isPrivate: true,
                    pullRequests: true,
                    hookTokenHash: (await import("node:crypto"))
                        .createHash("sha256")
                        .update("secret")
                        .digest("hex")
                }
            ]
        },
        gitlabReviewRun: {
            findMany: async () => mocks.stale,
            updateMany: async (args: unknown) => {
                mocks.calls.push(["updateMany", args]);
                return { count: 1 };
            },
            deleteMany: async (args: unknown) => mocks.calls.push(["deleteMany", args]),
            create: async () => ({ id: "run-1" }),
            count: async () => 0,
            findFirst: async ({ where }: { where: { state?: string } }) =>
                where.state === "succeeded" ? mocks.earlier : mocks.newer,
            update: async (args: unknown) => mocks.calls.push(["update", args])
        }
    }
}));
vi.mock("@/lib/domain-service", () => ({ publicAppUrl: async () => "https://polaris.example" }));
vi.mock("@/lib/agents/agent-defaults-service", () => ({
    ownReviewDefaults: async () => ({
        pullRequests: true,
        review: { incremental: true, pushMode: "all" },
        platform: { publicRepos: true, privateRepos: true, pullRequests: true, review: null }
    })
}));
vi.mock("@/lib/code-review/review-memory", () => ({
    gitlabRepoKey: (id: number) => `gitlab:${id}`,
    dismissalsFor: async () => ({ dismissed: [], allowed: [] }),
    guidanceInstructions: async () => "",
    recordFindings: vi.fn(async () => undefined),
    recordReply: vi.fn(async () => undefined)
}));
vi.mock(
    "@polaris/agent-runtime/shared",
    async () => await import("../../../../packages/agent-runtime/utils/reviewGuard")
);
vi.mock("@/lib/code-review/gitlab-api", () => ({
    GitlabApiError: class extends Error {},
    gitlabTokenForUser: async () => "token",
    readGitlabAccount: async () => ({ id: "9", username: "me" }),
    gitlabMergeRequestChanges: async () => ({
        changes: [{ path: "cart.js", status: "modified", diff: DIFF }],
        truncated: false
    }),
    gitlabDiffRefs: async () => ({ baseSha: "base", startSha: "start", headSha: "head" }),
    gitlabDiscussions: async () => mocks.discussions,
    gitlabCanWrite: async () => mocks.writers,
    gitlabNoteRejected: async (
        _t: string,
        _p: number,
        _i: number,
        id: number,
        canWrite: (accountId: number) => Promise<boolean>
    ) => mocks.rejected.has(id) && (await canWrite(42)),
    gitlabMergeBase: async () => mocks.mergeBase,
    gitlabCompare: async () => ({
        changes: [
            {
                path: "cart.js",
                status: "modified",
                diff: "@@ -1 +1 @@\n+pushed line",
                additions: 1,
                deletions: 0
            }
        ],
        truncated: false
    }),
    gitlabFile: async () => "const a = 1;\nconst total = a / 0;\nconst b = 2;\n",
    createGitlabDiscussion: async (
        _t: string,
        _p: number,
        _i: number,
        body: string,
        position: Record<string, unknown>
    ) => void mocks.threads.push({ body, position }),
    replyGitlabDiscussion: vi.fn(async () => undefined),
    resolveGitlabDiscussion: async (_t: string, _p: number, _i: number, id: string) =>
        void mocks.resolved.push(id),
    postGitlabNote: async (_t: string, _p: number, _i: number, body: string) =>
        void mocks.notes.push(body),
    setGitlabStatus: async (
        _t: string,
        _p: number,
        commit: string,
        status: { state: string; description: string }
    ) => {
        if (mocks.statusDown) throw new Error("GitLab is away");
        mocks.statuses.push({ commit, ...status });
    },
    addGitlabHook: vi.fn(),
    readGitlabProject: vi.fn(),
    removeGitlabHook: vi.fn()
}));
vi.mock("@/lib/automations/nodes/polar-model", () => ({
    polarAsker: async () => ({
        ask: async ({ prompt }: { prompt: string }) => {
            mocks.prompts.push(prompt);
            return { text: mocks.answers.shift() ?? "" };
        }
    })
}));

import { handleGitlabWebhook, sweepStaleGitlabReviews } from "@/lib/code-review/gitlab-review";

const FINDING = {
    path: "cart.js",
    line: 2,
    severity: "major",
    title: "Divides by zero",
    body: "The total is always infinite.",
    suggestion: "const total = a;",
    evidence: "const total = a / 0;"
};

const answer = (findings: unknown[], fixed: number[] = []) =>
    JSON.stringify({ summary: "One problem.", findings, fixed });

const deliver = (action = "open") =>
    handleGitlabWebhook({
        secret: "secret",
        payload: {
            object_kind: "merge_request",
            project: { id: 5 },
            object_attributes: {
                iid: 3,
                action,
                title: "Cart",
                oldrev: action === "update" ? "previous" : undefined,
                last_commit: { id: "head" }
            }
        }
    });

/** A review a restart interrupted, started this long ago. */
const stale = (hoursAgo = 3) => ({
    id: "stale",
    headSha: "old",
    createdAt: new Date(Date.now() - hoursAgo * 60 * 60_000),
    repo: { ownerId: "owner", projectId: 5 }
});

const states = () =>
    mocks.calls
        .filter(([name]) => name === "update")
        .map(([, args]) => (args as { data: { state: string } }).data.state);
const done = (state = "succeeded") => vi.waitFor(() => expect(states()).toEqual([state]));
const lastStatus = () => mocks.statuses.filter((one) => one.commit === "head").at(-1);

/** A thread an earlier review opened, as GitLab lists it. */
async function thread(id: string, noteId: number): Promise<Discussion> {
    await deliver();
    await done();
    const body = mocks.threads.at(-1)!.body;
    mocks.calls.length = 0;
    mocks.threads.length = 0;
    mocks.notes.length = 0;
    mocks.statuses.length = 0;
    mocks.prompts.length = 0;
    return {
        id,
        notes: [{ id: noteId, body, author: { id: 9 }, position: { new_path: "cart.js" } }]
    };
}

beforeEach(() => {
    for (const list of [mocks.calls, mocks.prompts, mocks.notes, mocks.threads, mocks.statuses])
        list.length = 0;
    mocks.resolved.length = 0;
    mocks.newer = null;
    mocks.earlier = null;
    mocks.discussions = [];
    mocks.rejected.clear();
    mocks.writers = true;
    mocks.statusDown = false;
    mocks.stale = [stale()];
    mocks.mergeBase = "";
    mocks.answers = [answer([FINDING]), answer([FINDING])];
});

describe("a GitLab review", () => {
    it("puts a finding on its line with GitLab's suggestion, and marks the commit", async () => {
        expect(await deliver()).toEqual(["run-1"]);
        await done();
        expect(mocks.threads).toHaveLength(1);
        expect(mocks.threads[0]!.position).toEqual({
            position_type: "text",
            base_sha: "base",
            start_sha: "start",
            head_sha: "head",
            old_path: "cart.js",
            new_path: "cart.js",
            new_line: 2
        });
        expect(mocks.threads[0]!.body).toContain("```suggestion:-0+0\nconst total = a;\n```");
        expect(mocks.notes[0]).toContain("One problem.");
        expect(lastStatus()).toMatchObject({ state: "success" });
        // The pass that proves the findings was asked.
        expect(mocks.prompts).toHaveLength(2);
    });

    it("leaves out what the file does not show", async () => {
        const invented = { ...FINDING, evidence: "const missing = true;" };
        mocks.answers = [answer([invented]), answer([invented])];
        await deliver();
        await done();
        expect(mocks.threads).toHaveLength(0);
    });

    it("does not repeat a finding whose thread is open or was rejected", async () => {
        const open = await thread("d1", 11);
        for (const rejected of [false, true]) {
            mocks.discussions = [open];
            if (rejected) mocks.rejected.add(11);
            mocks.answers = [answer([FINDING]), answer([FINDING])];
            mocks.calls.length = 0;
            mocks.threads.length = 0;
            await deliver();
            await done();
            expect(mocks.threads).toHaveLength(0);
        }
    });

    it("reads only the push after the last review and resolves what it fixed", async () => {
        mocks.discussions = [await thread("d1", 11)];
        mocks.earlier = { headSha: "previous" };
        mocks.mergeBase = "previous";
        mocks.answers = [answer([], [1])];
        await deliver("update");
        await done();
        expect(mocks.prompts[0]).toContain("pushed line");
        expect(mocks.prompts[0]).toContain("Divides by zero");
        expect(mocks.resolved).toEqual(["d1"]);
    });

    it("reads everything after a force push or a rebase", async () => {
        mocks.earlier = { headSha: "previous" };
        mocks.mergeBase = "somewhere-else";
        mocks.answers = [answer([])];
        await deliver("update");
        await done();
        expect(mocks.prompts[0]).toContain("const total = a / 0;");
        expect(mocks.prompts[0]).not.toContain("pushed line");
    });

    it("posts nothing once a newer push is being reviewed, and ends the status", async () => {
        mocks.newer = { id: "run-2" };
        await deliver();
        await done("skipped");
        expect(mocks.notes).toHaveLength(0);
        expect(mocks.threads).toHaveLength(0);
        expect(lastStatus()).toMatchObject({ state: "canceled" });
    });

    it("fails the status when the model gives no review, and ends an interrupted one", async () => {
        mocks.answers = ["  "];
        await deliver();
        await done("failed");
        expect(mocks.notes).toHaveLength(0);
        expect(lastStatus()).toMatchObject({ state: "failed" });
        expect(mocks.statuses.find((one) => one.commit === "old")).toMatchObject({
            state: "failed"
        });
    });

    it("raises a finding again when only a passer-by rejected it", async () => {
        const closed = await thread("d1", 11);
        closed.notes[0]!.resolvable = true;
        closed.notes[0]!.resolved = true;
        mocks.discussions = [closed];
        mocks.rejected.add(11);
        mocks.writers = false;
        mocks.answers = [answer([FINDING]), answer([FINDING])];
        await deliver();
        await done();
        expect(mocks.threads).toHaveLength(1);
    });
});

describe("a review a restart interrupted", () => {
    const left = () =>
        mocks.calls.map(([, args]) => (args as { data: { state: string } }).data.state);

    it("is ended on its commit without waiting for another delivery", async () => {
        await sweepStaleGitlabReviews();
        expect(left()).toEqual(["failed"]);
        expect(mocks.statuses).toMatchObject([{ commit: "old", state: "failed" }]);
    });

    it("is kept for the next pass when GitLab does not take the status, for a day", async () => {
        mocks.statusDown = true;
        await sweepStaleGitlabReviews();
        expect(left()).toEqual(["failed", "running"]);
        mocks.calls.length = 0;
        mocks.stale = [stale(30)];
        await sweepStaleGitlabReviews();
        expect(left()).toEqual(["failed"]);
    });
});
