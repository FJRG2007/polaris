/**
 * The chats of an agent's old runs go with them, and nothing a person has to do
 * with does.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    archived: [] as string[],
    written: [] as string[],
    kept: [] as string[],
    remove: vi.fn(async (_userId: string, _ids: string[]) => 0)
}));
const named = (ids: string[], where: { in: string[] }) => ids.filter((id) => where.in.includes(id));

vi.mock("@polaris/db", () => ({
    prisma: {
        polarThread: {
            findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
                named(state.archived, where.id).map((id) => ({ id }))
        },
        polarMessage: {
            findMany: async ({ where }: { where: { threadId: { in: string[] } } }) =>
                named(state.written, where.threadId).map((threadId) => ({ threadId }))
        }
    }
}));
vi.mock("@/lib/polar/always-on/db", () => ({
    alwaysOnDb: () => ({
        polarAgentRun: {
            findMany: async ({ where }: { where: { threadId: { in: string[] } } }) =>
                named(state.kept, where.threadId).map((threadId) => ({ threadId }))
        }
    })
}));
vi.mock("@/lib/polar/threads", () => ({ deletePolarThreads: state.remove }));

import { dropRunThreads } from "@/lib/polar/always-on/run-threads";

const run = (threadId: string | null, trigger = "schedule", userId = "owner") => ({
    id: `run-of-${threadId}`,
    userId,
    trigger,
    threadId
});

beforeEach(() => {
    vi.clearAllMocks();
    state.archived = ["a", "b", "c", "d"];
    state.written = [];
    state.kept = [];
});

describe("the chats of pruned runs", () => {
    it("are deleted with them, each from its own person", async () => {
        await dropRunThreads([run("a"), run("b", "event", "mate"), run(null)]);
        expect(state.remove.mock.calls).toEqual([
            ["owner", ["a"]],
            ["mate", ["b"]]
        ]);
    });

    it("stay when somebody started, wrote in or unarchived them, or a later run uses them", async () => {
        state.archived = ["a", "b", "c"];
        state.written = ["b"];
        state.kept = ["c"];
        await dropRunThreads([
            run("a"),
            run("b"),
            run("c"),
            run("unarchived"),
            run("d", "message")
        ]);
        expect(state.remove.mock.calls).toEqual([["owner", ["a"]]]);
    });

    it("asks for nothing when no run had one of its own", async () => {
        await dropRunThreads([run(null), run("a", "manual")]);
        expect(state.remove).not.toHaveBeenCalled();
    });
});
