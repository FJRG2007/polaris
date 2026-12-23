/**
 * A run waits for a plan limit's named reset, starts once it passes, can be
 * forced once, and is never held by a reset that is past or missing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { id: string };

const db = vi.hoisted(() => ({
    run: null as null | Record<string, unknown>,
    cooled: null as null | number
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        agentRun: {
            findMany: async () => (db.run && db.run.state === "queued" ? [db.run] : []),
            findUnique: async () => db.run,
            findFirst: async ({ where }: { where: { limitHolds?: unknown } }) =>
                where.limitHolds ? null : db.run,
            updateMany: async ({ data }: { data: Record<string, unknown> }) => {
                Object.assign(db.run!, data);
                return { count: 1 };
            }
        },
        userModelKey: {
            updateMany: async () => {
                db.cooled = null;
                return { count: 1 };
            }
        }
    }
}));

// The router, reading the plan account's cool-down as the row holds it.
vi.mock("@/lib/polar/models", () => ({
    resolvePolarModel: async () => ({
        routed: { steps: [{ provider: "chatgpt-plan:a", modelId: "m", keyId: "a" }] }
    })
}));
vi.mock("@/lib/polar/router/health", () => ({
    forgetKeyLimit: () => undefined,
    limitedUntil: (_: unknown, now: number) => (db.cooled !== null && db.cooled > now ? db.cooled : null)
}));
vi.mock("@/lib/polar/chatgpt-plan/accounts", () => ({ isPlanProvider: () => true }));
vi.mock("@/lib/agents/account-rotation", () => ({ limitOf: () => ({ kind: "other", resetAt: null }) }));
vi.mock("@/lib/agents/repo-model", () => ({ compatModelOf: () => "chatgpt-plan:a/m" }));
vi.mock("@/lib/agents/run-status-comment", () => ({ reportRunStatus: async () => undefined }));
vi.mock("@/lib/agents/agent-server-executor", () => ({ stopServerRun: async () => undefined }));
vi.mock("@/lib/agents/server-run-slots", () => ({ startWaitingServerRuns: async () => new Map() }));

import {
    applyServerHolds,
    holdRefusedRun,
    limitResetOf,
    nextHold,
    tryRunNow
} from "@/lib/agents/limit-hold";

const NOW = Date.parse("2026-12-23T12:00:00.000Z");
const RESET = Date.parse("2026-12-23T20:49:42.000Z");
const REFUSAL = "ChatGPT plan limit reached, resets at 2026-12-23T20:49:42.000Z.";

function waiting(extra: Record<string, unknown> = {}): Row {
    return {
        id: "run",
        state: "queued",
        execution: "server",
        model: "compat/chatgpt-plan:a/m",
        error: null,
        heldUntil: null,
        holdForced: false,
        limitHolds: 0,
        attempt: 1,
        repo: { ownerId: "u", repoFullName: "o/r", model: "x", enabled: true },
        ...extra
    };
}

const held = () => (db.run!.heldUntil as Date | null)?.getTime() ?? null;

beforeEach(() => {
    db.run = waiting();
    db.cooled = null;
});

describe("limitResetOf", () => {
    it("reads a future reset and ignores a past or missing one", () => {
        expect(limitResetOf(REFUSAL, NOW)).toBe(RESET);
        expect(limitResetOf(REFUSAL, RESET + 1)).toBeNull();
        expect(limitResetOf("ChatGPT plan limit reached.", NOW)).toBeNull();
    });
});

describe("holding", () => {
    it("holds a new run while the reset is ahead, and frees it at the reset", async () => {
        db.cooled = RESET;
        await applyServerHolds(NOW);
        expect(held()).toBe(RESET);
        await applyServerHolds(RESET);
        expect(held()).toBeNull();
    });

    it("does not hold without a known reset", async () => {
        await applyServerHolds(NOW);
        expect(held()).toBeNull();
        expect(nextHold({ heldUntil: NOW - 1, holdForced: false }, null, null, NOW)).toBeNull();
    });

    it("puts a refused run back to waiting instead of failing it", async () => {
        db.run = waiting({ state: "running" });
        expect(await holdRefusedRun("run", { error: REFUSAL }, NOW)).toBe(true);
        expect(db.run!.state).toBe("queued");
        expect(held()).toBe(RESET);
    });

    it("lets a refusal with no reset ahead fail as before", async () => {
        db.run = waiting({ state: "running" });
        expect(await holdRefusedRun("run", { error: "The build failed." }, NOW)).toBe(false);
        expect(await holdRefusedRun("run", { error: REFUSAL }, RESET + 1)).toBe(false);
    });

    it("a forced try ignores the hold, and lifts the plan's cool-down", async () => {
        db.cooled = Date.now() + 3_600_000;
        db.run = waiting({ heldUntil: new Date(db.cooled) });
        expect(await tryRunNow("run")).toBe(true);
        expect(held()).toBeNull();
        expect(db.run!.holdForced).toBe(true);
        expect(db.cooled).toBeNull();
    });
});
