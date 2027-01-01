import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    run: vi.fn(async () => ({ code: 0, output: "polaris-rename done\n" })),
    update: vi.fn(async () => ({}))
}));
vi.mock("@polaris/db", () => ({ prisma: { agentSession: { update: mocks.update } } }));
vi.mock("@/lib/agents/session-review", () => ({
    machineOf: async () => ({ workdir: "/work", hasMachine: true })
}));
vi.mock("@/lib/agents/session-runtime", () => ({ runInSession: mocks.run }));
vi.mock("@/lib/agents/session-title", () => ({ helperTitle: async () => "Fix login" }));
vi.mock("@/lib/polar/branch-prefix", () => ({ branchPrefixOf: async () => "" }));

const { renameBranch } = await import("@/lib/agents/branch-rename");

// A running session: its work has never been held, so there is no work branch.
const session = { id: "s1", branch: "agent/old", pullRequest: null, work: null };

describe("renaming a session's branch", () => {
    beforeEach(() => vi.clearAllMocks());

    it("renames the branch the session works on, and records it", async () => {
        expect(await renameBranch(session as never, "agent/new")).toEqual({ done: true });
        expect(mocks.run.mock.calls[0]![1]).toContain("from='agent/old'");
        expect(mocks.update).toHaveBeenCalledWith({
            where: { id: "s1" },
            data: { branch: "agent/new" }
        });
    });

    it("refuses a name git or a shell would read as something else", async () => {
        expect(await renameBranch(session as never, "a/../b")).toEqual({ problem: "unreachable" });
        expect(mocks.run).not.toHaveBeenCalled();
    });
});
