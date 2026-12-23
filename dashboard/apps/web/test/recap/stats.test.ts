import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Every read the aggregation makes, with what it asked for. */
const reads: { name: string; args: unknown }[] = [];

vi.mock("@polaris/db", () => {
    const answers: Record<string, unknown> = {
        findUnique: null,
        findMany: [],
        groupBy: [],
        count: 0,
        aggregate: { _sum: { blocked: null } }
    };
    const model = (table: string) =>
        new Proxy(
            {},
            {
                get: (_target, method: string) => async (args: unknown) => {
                    reads.push({ name: `${table}.${method}`, args });
                    return answers[method];
                }
            }
        );
    const prisma = new Proxy(
        {},
        {
            get: (_target, name: string) =>
                name === "$queryRaw"
                    ? async (strings: TemplateStringsArray, ...values: unknown[]) => {
                          reads.push({ name: "$queryRaw", args: { sql: strings.join("?"), values } });
                          return [];
                      }
                    : model(name)
        }
    );
    const sql = (strings: TemplateStringsArray, ...values: unknown[]) => ({ sql: strings.join("?"), values });
    return { prisma, Prisma: { sql } };
});

const { collectRecapStats, collectInstanceStats } = await import("@/lib/recap/stats");

beforeEach(() => {
    reads.length = 0;
});

describe("one person's year", () => {
    it("is all zeros for somebody who did nothing", async () => {
        const stats = await collectRecapStats("00000000-0000-0000-0000-000000000001", { year: 2026, timeZone: "UTC" });
        expect(stats).toEqual({ ...core.EMPTY_RECAP_STATS, messagesByMonth: Array(12).fill(0) });
        expect(core.recapEligible(stats)).toBe(false);
    });

    it("is bounded to the calendar year", async () => {
        await collectRecapStats("00000000-0000-0000-0000-000000000001", { year: 2026, timeZone: "UTC" });
        const note = reads.find((read) => read.name === "note.count")!.args as { where: { createdAt: unknown } };
        expect(note.where.createdAt).toEqual({ gte: new Date("2026-01-01T00:00:00Z"), lt: new Date("2027-01-01T00:00:00Z") });
    });

    it("never reads what a message says, nor a sealed reaction", async () => {
        await collectRecapStats("00000000-0000-0000-0000-000000000001", { year: 2026, timeZone: "UTC" });
        await collectInstanceStats(2026);
        const everything = JSON.stringify(reads);
        expect(everything).not.toMatch(/\bbody\b|ciphertext|e2ee|snippet|subject/i);
        expect(reads.some((read) => read.name.startsWith("chatSealedReaction"))).toBe(false);
        expect(reads.some((read) => read.name === "chatMessage.findMany")).toBe(false);
    });
});
