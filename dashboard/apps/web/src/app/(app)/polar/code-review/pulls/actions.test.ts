import { beforeEach, describe, expect, it, vi } from "vitest";

const dispatch = vi.fn(async (_input: unknown) => ({ runId: "run1" }));
const pull = vi.fn();
const permission = vi.fn(async (_name: string) => ({ id: "owner", name: "Sam" }));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentRepo: { findFirst: async () => ({ id: "r1", repoFullName: "acme/api" }) }
    }
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const background = vi.fn(async (): Promise<{ id: string } | null> => ({ id: "owner" }));
const can = vi.fn(async (_user: unknown, _name: string) => true);
const states = vi.fn(async (_userId: string, _pulls: unknown) => []);
vi.mock("@/lib/session", () => ({
    requirePermission: permission,
    backgroundUser: background,
    sessionCan: can
}));
const polar = vi.fn(async (_userId: string) => ({ use: true }));
vi.mock("@/lib/polar/access", () => ({ polarAccessFor: polar }));
vi.mock("@/lib/polar/shelf", () => ({
    polarShelfOrg: async () => null,
    polarScope: () => ({})
}));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/agents/words", () => ({
    agentText: (_t: unknown, text: string) => text,
    knownAgentText: () => null
}));
vi.mock("@/lib/agents/agent-dispatch", () => ({ dispatchRun: dispatch }));
vi.mock("@/lib/code-review/preferences", () => ({ CODE_REVIEW_PATH: "/polar/code-review" }));
vi.mock("@/lib/agents/run-status-comment", () => ({ publicRunReason: () => "" }));
vi.mock("@/lib/github-service", () => ({
    githubAppHandle: async () => null,
    githubAppInstallationToken: async () => null
}));
vi.mock("@/lib/github-access", () => ({ githubCredentialsForUser: async () => [] }));
// The real schemas: a request the page could not send must not pass here either.
vi.mock("@/lib/code-review/pull-requests", async (actual) => ({
    ...(await actual<typeof import("@/lib/code-review/pull-requests")>()),
    isForkPull: (row: { fork: boolean }) => row.fork,
    listReviewPulls: vi.fn(),
    readReviewPull: pull,
    readReviewStates: states,
    resolveReviewThreads: vi.fn(),
    setPullPaused: vi.fn()
}));

const {
    listReviewPullsAction,
    pausePullAction,
    resolveThreadsAction,
    reviewPullAction,
    reviewStatesAction
} = await import("./actions");

const input = { repoId: "019283f0-0000-7000-8000-000000000001", number: 7 };

beforeEach(() => {
    vi.clearAllMocks();
    pull.mockResolvedValue({ state: "open", fork: false, head: { sha: "abc1234" } });
});

describe("reviewPullAction", () => {
    it.each([
        [true, "Review"],
        [false, "IncrementalReview"]
    ])("full=%s runs in %s, by hand", async (full, mode) => {
        expect(await reviewPullAction({ ...input, full })).toEqual({ runId: "run1" });
        expect(permission).toHaveBeenCalledWith("agents.manage");
        expect(dispatch).toHaveBeenCalledWith(
            expect.objectContaining({ trigger: "manual", mode, prNumber: 7, headSha: "abc1234" })
        );
    });

    it("never runs a fork or a pull request with a run already open", async () => {
        pull.mockResolvedValueOnce({ state: "open", fork: true, head: { sha: "a" } });
        expect((await reviewPullAction({ ...input, full: true })).error).toContain("fork");
        expect(dispatch).not.toHaveBeenCalled();
        dispatch.mockResolvedValueOnce({ busy: true } as never);
        expect((await reviewPullAction({ ...input, full: true })).error).toContain("running");
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ onePerPull: true }));
    });

    it("never hands back a failure it has no words for", async () => {
        dispatch.mockResolvedValueOnce({ runId: "run1", error: "socket hang up" } as never);
        expect((await reviewPullAction({ ...input, full: true })).error).toContain("notStarted");
    });
});

describe("reviewStatesAction", () => {
    it("reads the caller's own reviews without counting as activity", async () => {
        const asked = { pulls: [input] };
        expect(await reviewStatesAction(asked)).toEqual({ states: [] });
        expect(permission).not.toHaveBeenCalled();
        expect(can).toHaveBeenCalledWith({ id: "owner" }, "agents.read");
        expect(states).toHaveBeenCalledWith("owner", asked.pulls);
        expect(await reviewStatesAction({})).toHaveProperty("error");
        expect(states).toHaveBeenCalledTimes(1);
    });

    it("reads nothing for a locked session or one without the permission", async () => {
        background.mockResolvedValueOnce(null);
        expect(await reviewStatesAction({})).toHaveProperty("error");
        can.mockResolvedValueOnce(false);
        expect(await reviewStatesAction({})).toHaveProperty("error");
        expect(states).not.toHaveBeenCalled();
    });
});

describe("an account without Polar", () => {
    it.each([
        ["listReviewPullsAction", () => listReviewPullsAction({})],
        ["reviewStatesAction", () => reviewStatesAction({})],
        ["reviewPullAction", () => reviewPullAction({ ...input, full: true })],
        ["resolveThreadsAction", () => resolveThreadsAction(input)],
        ["pausePullAction", () => pausePullAction({ ...input, paused: true })]
    ])("is refused by %s, whatever its agent permissions", async (_name, call) => {
        polar.mockResolvedValueOnce({ use: false });
        expect(await call()).toEqual({ error: "codeReview.errors.noAccess" });
        expect(polar).toHaveBeenCalledWith("owner");
        expect(pull).not.toHaveBeenCalled();
        expect(states).not.toHaveBeenCalled();
        expect(dispatch).not.toHaveBeenCalled();
    });
});
