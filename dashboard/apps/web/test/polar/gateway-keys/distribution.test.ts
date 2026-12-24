/**
 * How calls spread over one owner's keys for one provider: failover keeps the
 * order, round-robin turns over the healthy keys, least-used starts with the
 * quietest; a cooling key goes to the back, and the store is owner-scoped,
 * cached and bounded.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    rows: [] as Array<{ userId: string | null; provider: string; strategy: string }>,
    reads: 0,
    writes: [] as Array<{ op: string; args: unknown }>,
    createFails: false
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        modelKeyStrategy: {
            findMany: vi.fn(async (args: { where: { userId: string | null }; take: number }) => {
                state.reads += 1;
                return state.rows
                    .filter((row) => row.userId === args.where.userId)
                    .slice(0, args.take);
            }),
            deleteMany: vi.fn(async (args: unknown) => {
                state.writes.push({ op: "deleteMany", args });
                return { count: 1 };
            }),
            updateMany: vi.fn(
                async (args: { where: { userId: string | null; provider: string } }) => {
                    state.writes.push({ op: "updateMany", args });
                    return {
                        count: state.rows.some(
                            (row) =>
                                row.userId === args.where.userId &&
                                row.provider === args.where.provider
                        )
                            ? 1
                            : 0
                    };
                }
            ),
            create: vi.fn(async (args: unknown) => {
                state.writes.push({ op: "create", args });
                if (state.createFails) throw Object.assign(new Error("unique"), { code: "P2002" });
                return args;
            })
        },
        polarUsage: {
            groupBy: vi.fn(async (args: { _count?: unknown; _sum?: unknown }) =>
                args._count && args._sum
                    ? [
                          {
                              keyId: "a",
                              _count: { _all: 9 },
                              _sum: { inputTokens: 0, outputTokens: 0 }
                          },
                          {
                              keyId: "b",
                              _count: { _all: 2 },
                              _sum: { inputTokens: 0, outputTokens: 0 }
                          }
                      ]
                    : []
            )
        }
    }
}));

const dist = await import("@/lib/polar/router/distribution");
const store = await import("@/lib/agents/key-strategy");
const limits = await import("@/lib/polar/router/limits");

const NOW = Date.parse("2026-11-30T12:00:00Z");
const key = (keyId: string, coolingUntil: Date | null = null) => ({ keyId, coolingUntil });
const ids = (keys: Array<{ keyId?: string }>) => keys.map((one) => one.keyId);

beforeEach(() => {
    state.rows = [];
    state.reads = 0;
    state.writes = [];
    state.createFails = false;
    store.resetKeyStrategies();
    dist.resetTurns();
    limits.resetKeyAdmission();
});

describe("distribute", () => {
    const keys = [key("a"), key("b"), key("c")];

    it("keeps the owner's order on failover", () => {
        expect(ids(dist.distribute(keys, "failover", { turn: 2, now: NOW }))).toEqual([
            "a",
            "b",
            "c"
        ]);
    });

    it("turns over the keys on round-robin", () => {
        expect(ids(dist.distribute(keys, "round_robin", { turn: 0, now: NOW }))).toEqual([
            "a",
            "b",
            "c"
        ]);
        expect(ids(dist.distribute(keys, "round_robin", { turn: 1, now: NOW }))).toEqual([
            "b",
            "c",
            "a"
        ]);
        expect(ids(dist.distribute(keys, "round_robin", { turn: 5, now: NOW }))).toEqual([
            "c",
            "a",
            "b"
        ]);
        expect(ids(dist.distribute(keys, "round_robin", { turn: -1, now: NOW }))).toEqual([
            "c",
            "a",
            "b"
        ]);
    });

    it("starts with the key used least today, ties in the owner's order", () => {
        const used = new Map([
            ["a", 9],
            ["b", 2],
            ["c", 2]
        ]);
        expect(ids(dist.distribute(keys, "least_used", { used, now: NOW }))).toEqual([
            "b",
            "c",
            "a"
        ]);
    });

    it("sends a cooling key to the back under every spread, never out", () => {
        const cooling = [key("a", new Date(NOW + 60_000)), key("b"), key("c")];
        expect(ids(dist.distribute(cooling, "round_robin", { turn: 0, now: NOW }))).toEqual([
            "b",
            "c",
            "a"
        ]);
        expect(ids(dist.distribute(cooling, "round_robin", { turn: 1, now: NOW }))).toEqual([
            "c",
            "b",
            "a"
        ]);
        expect(ids(dist.distribute(cooling, "least_used", { now: NOW }))).toEqual(["b", "c", "a"]);
        // A cool-down that ended counts as healthy again.
        const ended = [key("a", new Date(NOW - 1)), key("b")];
        expect(ids(dist.distribute(ended, "round_robin", { turn: 1, now: NOW }))).toEqual([
            "b",
            "a"
        ]);
    });

    it("reads anything unknown as failover", () => {
        expect(dist.keyStrategyOf("round_robin")).toBe("round_robin");
        expect(dist.keyStrategyOf("random")).toBe("failover");
        expect(dist.keyStrategyOf(undefined)).toBe("failover");
    });
});

describe("round-robin turns", () => {
    it("advance per owner and provider, and stay bounded", () => {
        expect(dist.nextTurn("u1", "groq")).toBe(0);
        expect(dist.nextTurn("u1", "groq")).toBe(1);
        expect(dist.nextTurn("u2", "groq")).toBe(0);
        expect(dist.nextTurn(null, "groq")).toBe(0);
        for (let i = 0; i < dist.TURNS_MOST + 10; i++) dist.nextTurn(`owner-${i}`, "groq");
        expect(dist.turnsHeld()).toBe(dist.TURNS_MOST);
    });
});

describe("the strategy store", () => {
    it("reads one owner's rows only, and keeps them for a few seconds", async () => {
        state.rows = [
            { userId: "u1", provider: "groq", strategy: "round_robin" },
            { userId: "u2", provider: "groq", strategy: "least_used" },
            { userId: null, provider: "groq", strategy: "least_used" }
        ];
        expect(await store.keyStrategyFor("u1", "groq")).toBe("round_robin");
        expect(await store.keyStrategyFor("u1", "cerebras")).toBe("failover");
        expect(state.reads).toBe(1);
        expect(await store.keyStrategyFor(null, "groq")).toBe("least_used");
        expect(state.reads).toBe(2);
    });

    it("stores the default as no row, and every write names its owner", async () => {
        await store.setKeyStrategy("u1", "groq", "failover");
        expect(state.writes).toEqual([
            { op: "deleteMany", args: { where: { userId: "u1", provider: "groq" } } }
        ]);
        state.writes = [];
        await store.setKeyStrategy("u1", "groq", "round_robin");
        expect(state.writes.map((write) => write.op)).toEqual(["updateMany", "create"]);
        expect(state.writes[1]!.args).toEqual({
            data: { userId: "u1", orgId: null, provider: "groq", strategy: "round_robin" }
        });
    });

    it("survives two requests creating the same row at once", async () => {
        state.createFails = true;
        await expect(store.setKeyStrategy(null, "groq", "least_used")).resolves.toBeUndefined();
        expect(state.writes.map((write) => write.op)).toEqual([
            "updateMany",
            "create",
            "updateMany"
        ]);
    });

    it("forgets the owner's cached strategies when they change", async () => {
        await store.keyStrategyFor("u1", "groq");
        await store.setKeyStrategy("u1", "groq", "least_used");
        await store.keyStrategyFor("u1", "groq");
        expect(state.reads).toBe(2);
    });
});

describe("ordering a chat's credentials", () => {
    const creds = [
        { keyId: "a", coolingUntil: null },
        { keyId: "b", coolingUntil: null }
    ];

    it("leaves failover alone without reading spend", async () => {
        expect(ids(await store.orderByStrategy("u1", "groq", creds))).toEqual(["a", "b"]);
    });

    it("turns over the keys call after call on round-robin", async () => {
        state.rows = [{ userId: "u1", provider: "groq", strategy: "round_robin" }];
        expect(ids(await store.orderByStrategy("u1", "groq", creds))).toEqual(["a", "b"]);
        expect(ids(await store.orderByStrategy("u1", "groq", creds))).toEqual(["b", "a"]);
    });

    it("puts the quieter key first on least-used", async () => {
        state.rows = [{ userId: "u1", provider: "groq", strategy: "least_used" }];
        expect(ids(await store.orderByStrategy("u1", "groq", creds))).toEqual(["b", "a"]);
    });
});
