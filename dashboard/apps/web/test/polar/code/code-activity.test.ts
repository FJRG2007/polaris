import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany, queryRaw, manage } = vi.hoisted(() => ({
    findMany: vi.fn(),
    queryRaw: vi.fn(),
    manage: vi.fn()
}));
vi.mock("@polaris/db", async (original) => ({
    ...(await original<object>()),
    prisma: { agentSession: { findMany }, $queryRaw: queryRaw }
}));
vi.mock("@/lib/session", () => ({ userHasManage: manage }));

import { polarCodeActivity } from "@/lib/polar/code-activity";
import * as shape from "@/lib/polar/code-activity-shape";

const user = { id: "u1" } as never;
const event = (sessionId: string, part: string, kind: string, at: number, rest: object = {}) => ({
    sessionId,
    part,
    kind,
    detail: "",
    subject: "",
    agentId: null,
    agentType: null,
    ref: null,
    createdAt: new Date(at),
    ...rest
});

beforeEach(() => {
    vi.clearAllMocks();
    manage.mockResolvedValue(true);
});

describe("what the running sessions are doing", () => {
    it("asks only for the caller's own running sessions, in one read of the events", async () => {
        findMany.mockResolvedValue([
            {
                id: "s1",
                todos: [
                    { text: "Tests", status: "in_progress" },
                    { text: "Fix", status: "completed" }
                ]
            },
            { id: "s2", todos: null }
        ]);
        queryRaw.mockResolvedValue([
            event("s1", "step", "tool.start", 50, { subject: "Bash", detail: "Bash: npm test" }),
            event("s1", "tree", "subagent.start", 40, { agentId: "a1", agentType: "Explore" }),
            event("s1", "tree", "tool.start", 30, {
                subject: "Agent",
                detail: "Agent: Find it",
                agentType: "Explore",
                ref: "c1"
            }),
            event("s1", "turn", "turn.end", 10),
            event("s2", "step", "tool.end", 5, { subject: "Edit", detail: "Edit: a.ts" }),
            event("s2", "turn", "turn.end", 9)
        ]);
        const [first, second] = await polarCodeActivity(user, ["s1", "s2", "s2"]);
        expect(findMany.mock.calls[0]![0].where).toMatchObject({
            id: { in: ["s1", "s2"] },
            startedById: "u1",
            state: { in: ["starting", "working", "waiting"] }
        });
        expect(queryRaw).toHaveBeenCalledTimes(1);
        expect(first).toMatchObject({
            step: { tool: "Bash", input: "npm test", running: true },
            plan: { done: 1, total: 2, now: "Tests" },
            running: 1,
            subagents: [{ type: "Explore", description: "Find it", status: "running" }]
        });
        // Its last tool ran before its last turn ended: it says nothing of this one.
        expect(second).toMatchObject({ step: null, plan: null, subagents: [], running: 0 });
    });

    it("answers nothing to somebody Code is not open to", async () => {
        manage.mockResolvedValue(false);
        expect(await polarCodeActivity(user, ["s1"])).toEqual([]);
        expect(findMany).not.toHaveBeenCalled();
    });

    it("lists the subagents of this turn, those working first", () => {
        const rows = [
            ["subagent.start", "old", 1],
            ["subagent.end", "old", 2],
            ["turn.end", null, 3],
            ["subagent.start", "a", 4],
            ["subagent.end", "a", 5],
            ["subagent.start", "b", 6]
        ].map(([kind, agentId, at]) => ({
            kind: kind as string,
            detail: "",
            subject: "",
            agentId: agentId as string | null,
            agentType: null,
            ref: null,
            at: at as number
        }));
        const found = shape.subagentsNow(rows, 3);
        expect(found.running).toBe(1);
        expect(found.subagents.map((each) => each.id)).toEqual(["b", "a"]);
    });
});
