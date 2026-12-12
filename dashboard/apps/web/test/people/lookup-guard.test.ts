/**
 * The enumeration guard every lookup by email, username or handle goes
 * through: sweep shapes told apart from typing, sliding-window limits per
 * account and per address, escalation to a block with an audit entry and an
 * admin alert, and a constant time for exact lookups. Fixture data throughout.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    counters: new Map<string, { count: number; expiresAt: Date | null }>(),
    audits: [] as {
        action: string;
        actorId?: string | null;
        targetType?: string;
        metadata?: Record<string, unknown>;
    }[],
    alerts: [] as { userId: string; event: string; dedupKey?: string | null }[],
    ip: "198.51.100.7" as string | undefined
}));

vi.mock("@polaris/db", () => ({
    VISIBLE_USER: { deletedAt: null },
    prisma: {
        rateLimitCounter: {
            findMany: async ({
                where
            }: {
                where: { key: { in: string[] }; expiresAt?: { gt: Date } };
            }) =>
                where.key.in
                    .filter((key) => state.counters.has(key))
                    .map((key) => ({ key, ...state.counters.get(key)! }))
                    .filter(
                        (row) =>
                            !where.expiresAt ||
                            (row.expiresAt?.getTime() ?? 0) > where.expiresAt.gt.getTime()
                    ),
            // The guard reads counters in batches; a per-key read is a regression.
            findUnique: async () => {
                throw new Error("rateLimitCounter.findUnique: read the keys with one findMany");
            },
            upsert: async ({
                where,
                create,
                update
            }: {
                where: { key: string };
                create: { count: number; expiresAt?: Date };
                update: { count?: number | { increment: number }; expiresAt?: Date };
            }) => {
                const row = state.counters.get(where.key);
                if (!row) {
                    state.counters.set(where.key, {
                        count: create.count,
                        expiresAt: create.expiresAt ?? null
                    });
                    return;
                }
                const count =
                    typeof update.count === "object"
                        ? row.count + update.count.increment
                        : (update.count ?? row.count);
                state.counters.set(where.key, {
                    count,
                    expiresAt: update.expiresAt ?? row.expiresAt
                });
            }
        },
        user: { findMany: async () => [{ id: "admin-fixture" }] }
    }
}));
vi.mock("@/lib/request-context", () => ({ clientIp: async () => state.ip }));
vi.mock("@/lib/audit-service", () => ({
    recordAudit: async (event: {
        action: string;
        actorId?: string | null;
        metadata?: Record<string, unknown>;
    }) => {
        state.audits.push(event);
    }
}));
vi.mock("@/lib/notifications/dispatch", () => ({
    notify: async (input: { userId: string; event: string; dedupKey?: string | null }) => {
        state.alerts.push(input);
    }
}));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: async () => (key: string) => key }));

const guard = await import("@/lib/people/lookup-guard");
const sweep = await import("@/lib/people/lookup-sweep");

let now = Date.UTC(2026, 0, 5, 10, 0, 30);
const slept: number[] = [];

beforeEach(() => {
    state.counters.clear();
    state.audits = [];
    state.alerts = [];
    state.ip = "198.51.100.7";
    now = Date.UTC(2026, 0, 5, 10, 0, 30);
    slept.length = 0;
    guard.resetLookupHistory();
    guard.lookupClock.now = () => now;
    guard.lookupClock.sleep = async (ms) => {
        if (ms > 0) slept.push(ms);
    };
});

const me = { id: "user-fixture" };
const miss = async () => null;
const hit = async () => ({ id: "found-fixture" });

async function look(term: string, run: () => Promise<unknown> = miss, caller = me) {
    return guard.guardedLookup(caller, { scope: "picker", term }, run, (value) => value !== null);
}

describe("sweep shapes", () => {
    const at = (terms: string[], hitTerms: string[] = []) =>
        terms.map((term, index) => ({ term, hit: hitTerms.includes(term), at: 1000 + index }));

    it("reads typing a name as one search, not many misses", () => {
        const typing = at(["jo", "joh", "john", "john ", "john s", "john sm", "john smi"]);
        const result = sweep.assessLookups(typing, 2000);
        expect(result.distinctMisses).toBe(1);
        expect(result.level).toBe("normal");
    });

    it("flags sequential probing", () => {
        expect(sweep.isSequentialStep("user1", "user2")).toBe(true);
        expect(sweep.isSequentialStep("aa", "ab")).toBe(true);
        expect(sweep.isSequentialStep("jo", "joh")).toBe(false);
        const probing = at(Array.from({ length: 13 }, (_, index) => `member${index}`));
        expect(sweep.assessLookups(probing, 2000).level).toBe("sweep");
        const few = at(Array.from({ length: 6 }, (_, index) => `member${index}`));
        expect(sweep.assessLookups(few, 2000).level).toBe("suspect");
    });

    it("flags many distinct misses and a high miss ratio", () => {
        const words = ["alpha", "bravo", "delta", "omega", "sigma", "kappa", "theta", "gamma"];
        const distinct = at(
            Array.from({ length: 45 }, (_, index) => `${words[index % 8]}-${index * 7}x`)
        );
        expect(sweep.assessLookups(distinct, 2000).level).toBe("sweep");
        const mostlyHits = at(
            Array.from({ length: 20 }, (_, index) => `${words[index % 8]}q${index * 3}z`),
            Array.from({ length: 20 }, (_, index) => `${words[index % 8]}q${index * 3}z`)
        );
        expect(sweep.assessLookups(mostlyHits, 2000).level).toBe("normal");
    });

    it("forgets what is older than the window", () => {
        const old = at(Array.from({ length: 13 }, (_, index) => `member${index}`));
        expect(sweep.assessLookups(old, 1000 + sweep.SWEEP_WINDOW_MS + 100).level).toBe("normal");
    });
});

describe("limits", () => {
    it("refuses past the per-account minute limit, then lets the window slide", async () => {
        for (let index = 0; index < 60; index++) await look(`friend${index % 2 ? "a" : "b"}`, hit);
        await expect(look("frienda", hit)).rejects.toBeInstanceOf(guard.LookupThrottled);
        // Five seconds into the next window the last one still weighs 55 of
        // its 60, so five more fit, not sixty: a burst at the edge cannot double.
        now += 35_000;
        for (let index = 0; index < 5; index++) await look("frienda", hit);
        await expect(look("frienda", hit)).rejects.toBeInstanceOf(guard.LookupThrottled);
        // A whole window later the old one has slid out.
        now += 120_000;
        await expect(look("frienda", hit)).resolves.toEqual({ id: "found-fixture" });
    });

    it("counts the address separately from the account", async () => {
        const perAccount = guard.LOOKUP_LIMITS.account[0].limit;
        const accounts = guard.LOOKUP_LIMITS.ip[0].limit / perAccount;
        for (let account = 0; account < accounts; account++)
            for (let index = 0; index < perAccount; index++)
                await look("frienda", hit, { id: `acct-${account}` });
        await expect(look("frienda", hit, { id: "fresh-account" })).rejects.toBeInstanceOf(
            guard.LookupThrottled
        );
        state.ip = "203.0.113.9";
        await expect(look("frienda", hit, { id: "fresh-account" })).resolves.toBeTruthy();
    });

    it("says when the window frees room, not the whole window", async () => {
        for (let index = 0; index < 60; index++) await look("frienda", hit);
        const caught = await look("frienda", hit).catch((error) => error);
        expect(caught).toBeInstanceOf(guard.LookupThrottled);
        expect(caught.retryAfterMs).toBe(31_000);
    });

    it("charges no window for a refused lookup", async () => {
        for (let index = 0; index < 60; index++) await look("frienda", hit);
        await look("frienda", hit).catch(() => null);
        const charged = [...state.counters].filter(([key]) => key.startsWith("lookup:rate:acct:"));
        expect(charged.map(([, row]) => row.count)).toEqual([60, 60]);
    });

    it("charges every term of a batch", async () => {
        const terms = Array.from({ length: 61 }, (_, index) => `person${index}@example.test`);
        await expect(
            guard.guardedBatch(
                me,
                { scope: "share", terms },
                async () => [],
                () => new Set()
            )
        ).rejects.toBeInstanceOf(guard.LookupThrottled);
    });
});

describe("escalation", () => {
    it("slows a suspect caller", async () => {
        for (let index = 0; index < 6; index++) await look(`member${index}`);
        slept.length = 0;
        await look("member6");
        expect(slept[0]).toBeGreaterThanOrEqual(400);
    });

    it("blocks a sweep, audits it without the terms, and tells every admin once", async () => {
        let caught: unknown = null;
        for (let index = 0; index < 20 && !caught; index++) {
            await look(`member${index}`).catch((error) => (caught = error));
        }
        expect(caught).toBeInstanceOf(guard.LookupThrottled);
        expect((caught as InstanceType<typeof guard.LookupThrottled>).retryAfterMs).toBe(
            guard.BLOCK_MS
        );
        expect(state.audits).toHaveLength(1);
        expect(state.audits[0]!.action).toBe("security.lookup_sweep");
        expect(state.audits[0]!.actorId).toBe("user-fixture");
        expect(JSON.stringify(state.audits[0]!.metadata)).not.toContain("member");
        expect(state.alerts).toEqual([
            expect.objectContaining({ userId: "admin-fixture", event: "security.lookupSweep" })
        ]);
        // Blocked: even a lookup that would hit is refused before it reads.
        const run = vi.fn(hit);
        await expect(look("frienda", run)).rejects.toBeInstanceOf(guard.LookupThrottled);
        expect(run).not.toHaveBeenCalled();
        // Somebody else on the same address is not blocked for it.
        await expect(look("frienda", hit, { id: "second-fixture" })).resolves.toBeTruthy();
        // The block ends.
        now += guard.BLOCK_MS + 1000;
        await expect(look("frienda", hit)).resolves.toBeTruthy();
        // The strike from the first block is read back: the second lasts longer.
        let again: unknown = null;
        for (let index = 0; index < 20 && !again; index++) {
            await look(`other${index}`).catch((error) => (again = error));
        }
        expect((again as InstanceType<typeof guard.LookupThrottled>).retryAfterMs).toBe(
            guard.REPEAT_BLOCK_MS
        );
    });

    it("does not block an address where many people each miss a little", async () => {
        const words = ["alpha", "bravo", "delta", "omega", "sigma", "kappa", "theta", "gamma"];
        for (let person = 0; person < 30; person++) {
            for (let index = 0; index < 2; index++) {
                await look(`${words[(person + index) % 8]}-${person * 13 + index}q`, miss, {
                    id: `office-${person}`
                });
            }
        }
        expect(state.audits).toHaveLength(0);
        expect([...state.counters.keys()].filter((key) => key.startsWith("lookup:block:"))).toEqual(
            []
        );
    });

    it("blocks a shared address swept from several accounts without naming or blocking them", async () => {
        const words = ["alpha", "bravo", "delta", "omega", "sigma", "kappa", "theta", "gamma"];
        let caught: unknown = null;
        let last = "";
        for (let person = 0; person < 4 && !caught; person++) {
            last = `sweeper-${person}`;
            for (let index = 0; index < 16 && !caught; index++) {
                await look(`${words[(person + index) % 8]}-${person * 97 + index * 7}q`, miss, {
                    id: last
                }).catch((error) => (caught = error));
            }
        }
        expect(caught).toBeInstanceOf(guard.LookupThrottled);
        expect(state.audits).toHaveLength(1);
        expect(state.audits[0]!.actorId).toBeNull();
        expect(state.audits[0]!.targetType).toBe("address");
        expect([...state.counters.keys()].filter((key) => key.startsWith("lookup:block:"))).toEqual(
            ["lookup:block:ip:198.51.100.7"]
        );
        // Whoever on that address looks suspect is refused by it; a colleague
        // whose own lookups are ordinary is not.
        await expect(look("frienda", hit, { id: last })).rejects.toBeInstanceOf(
            guard.LookupThrottled
        );
        await expect(look("frienda", hit, { id: "colleague-fixture" })).resolves.toBeTruthy();
        // The same accounts from another address are not blocked.
        state.ip = "203.0.113.9";
        await expect(look("frienda", hit, { id: last })).resolves.toBeTruthy();
    });

    it("folds typing within each account when one address is shared", () => {
        const typing = (by: string, terms: string[]) =>
            terms.map((term, index) => ({ term, hit: false, at: 1000 + index, by }));
        const john = typing("a", ["jo", "joh", "john"]);
        const anna = typing("b", ["an", "ann", "anna"]);
        const interleaved = john.flatMap((record, index) => [record, anna[index]!]);
        expect(sweep.assessLookups(interleaved, 2000).distinctMisses).toBe(2);
    });

    it("never blocks or reports an administrator", async () => {
        const admin = { id: "admin-fixture", isAdmin: true };
        for (let index = 0; index < 20; index++) await look(`member${index}`, miss, admin);
        expect(state.audits).toHaveLength(0);
    });
});

describe("slidingWaitMs", () => {
    const rule = { limit: 10, windowMs: 60_000 };

    it("is zero while there is room", () => {
        expect(guard.slidingWaitMs(0, 9, rule, 1, 0)).toBe(0);
    });

    it("waits for the previous window's weight to fall far enough", () => {
        expect(guard.slidingWaitMs(10, 0, rule, 1, 0)).toBe(6_000);
    });

    it("waits into the next window when this one is full", () => {
        expect(guard.slidingWaitMs(0, 10, rule, 1, 30_000)).toBe(36_000);
    });
});

describe("constant shape", () => {
    it("pads an exact lookup to the same floor whether it hit or missed", async () => {
        await guard.guardedLookup(
            me,
            { scope: "resolve", term: "someone", exact: true },
            hit,
            Boolean
        );
        await guard.guardedLookup(
            me,
            { scope: "resolve", term: "nobody", exact: true },
            miss,
            Boolean
        );
        expect(slept).toEqual([guard.EXACT_FLOOR_MS, guard.EXACT_FLOOR_MS]);
    });

    it("refuses with the same error whatever was asked", async () => {
        for (let index = 0; index < 60; index++) await look("frienda", hit);
        const errors = await Promise.all(
            ["frienda", "nobody@example.test"].map((term) =>
                look(term, hit).catch((error) => error)
            )
        );
        expect(errors.map((error) => [error.constructor, error.message])).toEqual([
            [guard.LookupThrottled, "lookup throttled"],
            [guard.LookupThrottled, "lookup throttled"]
        ]);
    });
});
