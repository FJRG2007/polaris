/** A check made from other servers too: whom it asks, and what is kept. */

import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    row: {} as Record<string, unknown>,
    here: {} as object,
    said: [] as object[],
    asked: [] as unknown[][],
    saved: null as Record<string, unknown> | null
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        statusCheck: {
            findUnique: async () => state.row,
            updateMany: async () => ({ count: 1 }),
            update: ({ data }: { data: Record<string, unknown> }) => {
                state.saved = data;
            }
        },
        statusSample: { create: vi.fn() },
        statusDay: { upsert: vi.fn() },
        $transaction: async () => []
    }
}));
vi.mock("@/lib/outside-probe", () => ({
    askServers: async (...input: unknown[]) => {
        state.asked.push(input);
        return state.said;
    }
}));
vi.mock("../../src/lib/monitors/probe", () => ({
    probe: async () => state.here,
    addressOf: async () => "203.0.113.7"
}));
vi.mock("../../src/lib/monitors/alerts", () => ({
    tellMonitor: vi.fn(),
    tellCertExpiring: vi.fn()
}));
vi.mock("../../src/lib/monitors/page-hooks", () => ({ tellPages: vi.fn() }));

import { runCheckNow } from "../../src/lib/monitors/runner";

const answered = (name: string, status: number) => ({
    id: name,
    name,
    answer: { verdict: "up", ms: 40, status }
});

beforeEach(() => {
    state.row = {
        id: "c1",
        kind: "http",
        target: "https://example.test/health",
        port: null,
        expectStatus: null,
        keyword: "",
        dnsType: null,
        dnsExpect: "",
        intervalSec: 60,
        timeoutMs: 5000,
        nextRunAt: new Date(0),
        vantageIds: ["a", "b"]
    };
    state.here = { kind: "error", error: "timeout", latencyMs: null };
    state.said = [answered("a", 200), answered("b", 200)];
    state.asked.length = 0;
    state.saved = null;
});

it("stays up when only this Polaris cannot reach it, and says so by place", async () => {
    await runCheckNow("c1");
    expect(state.asked).toEqual([
        [
            ["a", "b"],
            { address: "203.0.113.7", timeoutMs: 5000, url: "https://example.test/health" }
        ]
    ]);
    expect(state.saved).toMatchObject({ lastStatus: "up", lastLatencyMs: 40, lastError: null });
    const kept = JSON.parse(String(state.saved!.vantageResults));
    expect(kept.map((place: { id: string; ok: boolean }) => [place.id, place.ok])).toEqual([
        ["", false],
        ["a", true],
        ["b", true]
    ]);
});

it("is down when most places say so", async () => {
    state.here = { kind: "http", status: 200, body: "", latencyMs: 5, certExpiresAt: null };
    state.said = [answered("a", 502), answered("b", 502)];
    await runCheckNow("c1");
    expect(state.saved).toMatchObject({ lastStatus: "down", lastError: "status" });
});

it("asks nobody for a check made from here only", async () => {
    state.row.vantageIds = [];
    await runCheckNow("c1");
    expect(state.asked).toEqual([]);
    expect(state.saved).toMatchObject({ lastStatus: "down", vantageResults: null });
});
