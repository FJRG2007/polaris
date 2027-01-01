/**
 * The live view's pure parts, and that no read of it answers about a session the
 * reader may not open.
 */

import * as shape from "@/lib/polar/live/shape";
import { beforeEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({
    permissions: new Set<string>(),
    open: false,
    queries: [] as unknown[],
    ports: 0,
    runs: [] as string[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentSession: {
            findMany: async (args: { where: unknown }) => {
                seen.queries.push(args.where);
                return [];
            },
            findUnique: async () => ({
                liveState: {
                    tasks: [
                        {
                            id: "b1",
                            kind: "shell",
                            command: "x",
                            description: "",
                            state: "running",
                            startedAt: 1,
                            endedAt: null
                        }
                    ],
                    tokens: {}
                }
            })
        },
        agentSessionMessage: {
            findFirst: async () => ({
                body: "b1 Output is being written to: /tmp/c/tasks/b1.output"
            })
        }
    }
}));
vi.mock("@/lib/session", () => ({
    userHasManage: async (_user: unknown, permission: string) => seen.permissions.has(permission)
}));
vi.mock("@/lib/agents/session-service", () => ({
    getSession: async () => (seen.open ? { id: "s" } : null),
    sessionSubagentEvents: async () => []
}));
vi.mock("@/lib/agents/session-preview", () => ({
    sessionPreviewPorts: async () => {
        seen.ports += 1;
        return { kind: "unavailable" };
    }
}));
vi.mock("@/lib/agents/session-runtime", () => ({
    runInSession: async (_id: string, script: string) => {
        seen.runs.push(script);
        return { code: 0, output: "API_TOKEN=abc123 ready\n" };
    }
}));
vi.mock("@/lib/agents/session-hooks", () => ({ shellQuote: (value: string) => `'${value}'` }));
vi.mock("@/lib/agents/session-permissions", () => ({ pendingPermission: async () => null }));
vi.mock("@/lib/polar/code-activity", () => ({ sessionActivity: async () => [] }));
vi.mock("@/lib/polar/code-board", () => ({
    reachOf: (ownerId: string) => ({ startedById: ownerId })
}));

const live = await import("@/lib/polar/live/read");
const user = { id: "u1" } as never;

beforeEach(() => {
    seen.permissions = new Set(["agents.read"]);
    seen.open = false;
    seen.queries = [];
    seen.ports = 0;
    seen.runs = [];
});

describe("access", () => {
    it("reads nothing without the permission", async () => {
        seen.permissions.clear();
        seen.open = true;
        expect(await live.livePage(user, {})).toEqual({ rows: [], next: null });
        expect(await live.liveDetail(user, "s")).toBeNull();
        expect(await live.liveOutput(user, "s", "b1")).toBeNull();
        expect(seen.queries).toEqual([]);
    });

    it("refuses a session the reader may not open, output and ports included", async () => {
        expect(await live.liveDetail(user, "s")).toBeNull();
        expect(await live.liveOutput(user, "s", "b1")).toBeNull();
        expect(await live.livePorts(user, "s")).toEqual({ kind: "unavailable" });
        expect(seen.ports).toBe(0);
        expect(seen.runs).toEqual([]);
    });

    it("reads only a command the session started, masked", async () => {
        seen.open = true;
        expect(await live.liveOutput(user, "s", "other")).toBeNull();
        expect(await live.liveOutput(user, "s", "b1")).toEqual({
            kind: "output",
            text: "API_TOKEN=[redacted] ready\n",
            cut: false
        });
    });

    it("scopes every list query to the reader", async () => {
        await live.livePage(user, {});
        expect(seen.queries).toHaveLength(shape.LIVE_STATES.length);
        for (const where of seen.queries)
            expect((where as { AND: unknown[] }).AND[0]).toEqual({ startedById: "u1" });
    });
});

describe("shape", () => {
    const facts = (state: string, turnFailed = false, asking = false) =>
        shape.liveStateOf({ state, turnFailed, asking });

    it("puts a session where it belongs", () => {
        expect(facts("working", false, true)).toBe("waiting");
        expect(facts("waiting")).toBe("waiting");
        expect(facts("queued")).toBe("working");
        expect(facts("idle")).toBe("finished");
        expect(facts("idle", true)).toBe("failed");
        expect(facts("stopped", true, true)).toBe("finished");
    });

    it("reads its own cursor and refuses another", () => {
        const cursor = shape.writeLiveCursor({ group: 2, after: "abc" });
        expect(shape.readLiveCursor(cursor)).toEqual({ group: 2, after: "abc" });
        expect(shape.readLiveCursor("9~x")).toBeNull();
        expect(shape.liveQuerySchema.safeParse({ state: "asleep" }).success).toBe(false);
    });

    it("masks what opens something", () => {
        const text = shape.scrubOutput("Authorization: Bearer abcdefghijklmnop123 and ghp_abcdefgh12345678");
        expect(text).not.toContain("abcdefghijklmnop123");
        expect(text).not.toContain("ghp_abcdefgh12345678");
    });

    it("claims nothing for an agent it does not read", () => {
        expect(Object.values(shape.engineSupport("opencode")).some(Boolean)).toBe(false);
        expect(shape.engineSupport("claude").output).toBe(true);
    });
});
