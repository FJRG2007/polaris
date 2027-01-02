import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    user: { id: "u1" } as { id: string; viewingAs?: unknown } | null,
    allowed: true,
    written: [] as unknown[],
    rows: [] as { model: string; won: boolean }[],
    where: null as unknown
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        polarCompareVote: {
            createMany: async (args: { data: unknown[] }) => void state.written.push(...args.data),
            findMany: async (args: { where: unknown }) => {
                state.where = args.where;
                return state.rows;
            }
        }
    }
}));
vi.mock("@/lib/polar/access", () => ({
    polarCaller: async () => state.user ?? NextResponse.json({}, { status: 401 })
}));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: state.allowed }) }));

const route = await import("@/app/api/polar/compare-votes/route");

const A = "0190a000-0000-7000-8000-00000000000a";
const B = "0190a000-0000-7000-8000-00000000000b";
const vote = (body: unknown) =>
    route.POST(new Request("http://x", { method: "POST", body: JSON.stringify(body) }));
const good = {
    columns: [
        { threadId: A, model: "one/a" },
        { threadId: B, model: "two/b" }
    ],
    winner: B
};

beforeEach(() => {
    state.user = { id: "u1" };
    state.allowed = true;
    state.written = [];
});

describe("compare votes", () => {
    it("keeps one row per answer under the voter", async () => {
        expect((await vote(good)).status).toBe(200);
        expect(state.written).toEqual([
            { userId: "u1", threadId: A, model: "one/a", won: false },
            { userId: "u1", threadId: B, model: "two/b", won: true }
        ]);
    });

    it("refuses a winner that was not shown, a single column, and a body that is not a vote", async () => {
        const outsider = { ...good, winner: "0190a000-0000-7000-8000-00000000000c" };
        for (const body of [outsider, { ...good, columns: good.columns.slice(0, 1) }, "no"])
            expect((await vote(body)).status).toBe(400);
        expect(state.written).toEqual([]);
    });

    it("refuses nobody, somebody viewing as another, and a flood", async () => {
        state.user = null;
        expect((await vote(good)).status).toBe(401);
        state.user = { id: "u1", viewingAs: "u2" };
        expect((await vote(good)).status).toBe(403);
        state.user = { id: "u1" };
        state.allowed = false;
        expect((await vote(good)).status).toBe(429);
        expect(state.written).toEqual([]);
    });

    it("counts only the reader's own votes, most wins first", async () => {
        state.rows = [
            { model: "one/a", won: false },
            { model: "two/b", won: true }
        ];
        const answer = (await (await route.GET()).json()) as { models: { model: string }[] };
        expect(state.where).toEqual({ userId: "u1" });
        expect(answer.models.map((entry) => entry.model)).toEqual(["two/b", "one/a"]);
    });
});
