/**
 * The providers table's server side: rows aggregated from the database per
 * provider (keys, on, usable, probe states, latest cool-down, last use, month
 * spend, strategy), read for one owner only, and searched, sorted and paged
 * on the server so a sort holds across pages.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ where: [] as unknown[], usage: [] as unknown[] }));
const NOW = new Date("2026-12-13T12:00:00Z");
const LATER = new Date("2026-12-13T13:00:00Z");
const EARLIER = new Date("2026-12-13T11:00:00Z");

vi.mock("@polaris/db", () => ({
    prisma: {
        userModelKey: {
            groupBy: vi.fn(async (args: { by: string[]; where: unknown }) => {
                calls.where.push(args.where);
                if (args.by.length === 1) return [{ provider: "groq", _count: { _all: 1 } }];
                return [
                    {
                        provider: "groq",
                        enabled: true,
                        probeState: "ready",
                        _count: { _all: 1 },
                        _max: { lastUsedAt: EARLIER, coolingUntil: LATER }
                    },
                    {
                        provider: "groq",
                        enabled: false,
                        probeState: "refused",
                        _count: { _all: 1 },
                        _max: { lastUsedAt: null, coolingUntil: EARLIER }
                    },
                    {
                        provider: "anthropic",
                        enabled: false,
                        probeState: "unknown",
                        _count: { _all: 3 },
                        _max: { lastUsedAt: null, coolingUntil: null }
                    }
                ];
            }),
            findMany: vi.fn(async (args: { distinct?: string[] }) =>
                args.distinct
                    ? [
                          { id: "g1", provider: "groq" },
                          { id: "a1", provider: "anthropic" }
                      ]
                    : [
                          { id: "g1", provider: "groq" },
                          { id: "g2", provider: "groq" },
                          { id: "a1", provider: "anthropic" }
                      ]
            )
        },
        polarUsage: {
            groupBy: vi.fn(async (args: unknown) => {
                calls.usage.push(args);
                return [
                    { keyId: "g1", _sum: { costUsd: 1.25 } },
                    { keyId: "g2", _sum: { costUsd: 0.5 } }
                ];
            })
        },
        modelKeyStrategy: {
            findMany: vi.fn(async () => [{ provider: "groq", strategy: "round_robin" }])
        }
    }
}));

const table = await import("@/lib/polar/providers-table");
const { orgKeyOwner } = await import("@/lib/agents/key-owner");
const { resetKeyStrategies } = await import("@/lib/agents/key-strategy");

const ORG = "0190a000-0000-7000-8000-00000000000a";

beforeEach(() => {
    calls.where = [];
    calls.usage = [];
    resetKeyStrategies();
});

describe("provider rows", () => {
    it("adds up each provider's keys from the grouped reads", async () => {
        const rows = await table.providerRows(orgKeyOwner(ORG), NOW);
        const groq = rows.find((row) => row.slug === "groq");
        expect(groq).toMatchObject({
            keys: 2,
            enabled: 1,
            usable: 1,
            probe: { ready: 1, refused: 1, unknown: 0 },
            coolingUntil: LATER.toISOString(),
            lastUsedAt: EARLIER.toISOString(),
            monthSpendUsd: 1.75,
            strategy: "round_robin",
            firstKeyId: "g1",
            reachable: false
        });
        const anthropic = rows.find((row) => row.slug === "anthropic");
        expect(anthropic).toMatchObject({
            keys: 3,
            enabled: 0,
            usable: 0,
            monthSpendUsd: null,
            strategy: "failover",
            coolingUntil: null
        });
    });

    it("offers Test only on the providers the reader reaches", async () => {
        const rows = await table.providerRows(orgKeyOwner(ORG), NOW, new Set(["groq"]));
        expect(rows.find((row) => row.slug === "groq")?.reachable).toBe(true);
        expect(rows.find((row) => row.slug === "anthropic")?.reachable).toBe(false);
    });

    it("reads one owner's rows only, and this month's spend", async () => {
        await table.providerRows(orgKeyOwner(ORG), NOW);
        for (const where of calls.where) expect(where).toMatchObject({ userId: null, orgId: ORG });
        expect(calls.usage[0]).toMatchObject({
            where: { createdAt: { gte: new Date("2026-12-01T00:00:00Z") } }
        });
        calls.where = [];
        await table.providerRows(null, NOW);
        for (const where of calls.where) expect(where).toMatchObject({ userId: null, orgId: null });
    });
});

describe("a page", () => {
    it("is sorted on the server and cut with a cursor", async () => {
        const first = await table.providersPage(
            null,
            { q: "", sort: "keys", dir: "desc" },
            null,
            1
        );
        expect(first.items.map((row) => row.slug)).toEqual(["anthropic"]);
        expect(first.next).toBe("1");
        const second = await table.providersPage(
            null,
            { q: "", sort: "keys", dir: "desc" },
            first.next,
            1
        );
        expect(second.items.map((row) => row.slug)).toEqual(["groq"]);
        expect(second.next).toBeNull();
    });

    it("is searched by name and slug", async () => {
        const page = await table.providersPage(null, { q: "GRO", sort: "name", dir: "asc" }, null);
        expect(page.items.map((row) => row.slug)).toEqual(["groq"]);
    });

    it("refuses input that does not validate", async () => {
        const scope = { owner: null, actorId: "u1" };
        expect(await table.answerProvidersPage(scope, null, { sort: "nope" }, 10)).toEqual({
            error: "invalid"
        });
        expect(await table.answerProvidersPage(scope, "x".repeat(50), {}, 10)).toEqual({
            error: "invalid"
        });
    });
});

describe("sorting", () => {
    it("puts a missing figure last either way", () => {
        const rows = [
            { slug: "a", name: "A", monthSpendUsd: null },
            { slug: "b", name: "B", monthSpendUsd: 2 },
            { slug: "c", name: "C", monthSpendUsd: 1 }
        ] as unknown as Parameters<typeof table.sortRows>[0];
        expect(table.sortRows(rows, "spend", "desc").map((row) => row.slug)).toEqual([
            "b",
            "c",
            "a"
        ]);
        expect(table.sortRows(rows, "spend", "asc").map((row) => row.slug)).toEqual([
            "c",
            "b",
            "a"
        ]);
    });
});
