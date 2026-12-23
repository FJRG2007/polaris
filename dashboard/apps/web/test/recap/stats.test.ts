import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Every read the aggregation makes, with what it asked for. */
const reads: { name: string; args: unknown }[] = [];
/** What a test puts in the database: by `table.method`, or by a piece of the SQL. */
const filled = new Map<string, unknown>();
/** Conversations no longer open to the reader. */
const closed = new Set<string>();

vi.mock("@/lib/chat/access", () => ({
    reachableChannels: async (_actor: unknown, ids: readonly string[]) =>
        new Map(ids.filter((id) => !closed.has(id)).map((id) => [id, { channelId: id }]))
}));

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
                    return filled.get(`${table}.${method}`) ?? answers[method];
                }
            }
        );
    const prisma = new Proxy(
        {},
        {
            get: (_target, name: string) =>
                name === "$queryRaw"
                    ? async (strings: TemplateStringsArray, ...values: unknown[]) => {
                          reads.push({
                              name: "$queryRaw",
                              args: { sql: strings.join("?"), values }
                          });
                          const sql = strings.join("?") + JSON.stringify(values);
                          for (const [piece, rows] of filled) if (sql.includes(piece)) return rows;
                          return [];
                      }
                    : model(name)
        }
    );
    const sql = (strings: TemplateStringsArray, ...values: unknown[]) => ({
        sql: strings.join("?"),
        values
    });
    return { prisma, Prisma: { sql } };
});

const { collectRecapStats, collectInstanceStats, recapPlaces } = await import("@/lib/recap/stats");

beforeEach(() => {
    reads.length = 0;
    filled.clear();
    closed.clear();
});

describe("one person's year", () => {
    it("is all zeros for somebody who did nothing", async () => {
        const { stats } = await collectRecapStats("00000000-0000-0000-0000-000000000001", {
            year: 2026,
            timeZone: "UTC"
        });
        expect(stats).toEqual({ ...core.EMPTY_RECAP_STATS, messagesByMonth: Array(12).fill(0) });
        expect(core.recapEligible(stats)).toBe(false);
    });

    it("is bounded to the calendar year", async () => {
        await collectRecapStats("00000000-0000-0000-0000-000000000001", {
            year: 2026,
            timeZone: "UTC"
        });
        const note = reads.find((read) => read.name === "note.count")!.args as {
            where: { createdAt: unknown };
        };
        expect(note.where.createdAt).toEqual({
            gte: new Date("2026-01-01T00:00:00Z"),
            lt: new Date("2027-01-01T00:00:00Z")
        });
    });

    it("never reads what a message says, nor a sealed reaction", async () => {
        await collectRecapStats("00000000-0000-0000-0000-000000000001", {
            year: 2026,
            timeZone: "UTC"
        });
        await collectInstanceStats(2026);
        const everything = JSON.stringify(reads);
        expect(everything).not.toMatch(/\bbody\b|ciphertext|e2ee|snippet|subject/i);
        expect(reads.some((read) => read.name.startsWith("chatSealedReaction"))).toBe(false);
        expect(reads.some((read) => read.name === "chatMessage.findMany")).toBe(false);
    });
});

const ME = "00000000-0000-0000-0000-000000000001";
const collect = (timeZone = "UTC") => collectRecapStats(ME, { year: 2026, timeZone });

describe("a year with something in it", () => {
    it("begins and ends at the reader's own midnight", async () => {
        await collect("America/New_York");
        const note = reads.find((read) => read.name === "note.count")!.args as {
            where: { createdAt: unknown };
        };
        expect(note.where.createdAt).toEqual({
            gte: new Date("2026-01-01T05:00:00Z"),
            lt: new Date("2027-01-01T05:00:00Z")
        });
    });

    it("adds messages up by month and picks the loudest day", async () => {
        filled.set("YYYY-MM-DD", [
            { bucket: "2026-01-05", count: 4 },
            { bucket: "2026-12-31", count: 9 },
            { bucket: "2026-01-20", count: 2 }
        ]);
        const { stats } = await collect();
        expect(stats.messages).toBe(15);
        expect(stats.messagesByMonth[0]).toBe(6);
        expect(stats.messagesByMonth[11]).toBe(9);
        expect(stats.busiestDay).toEqual({ date: "2026-12-31", count: 9 });
    });

    it("keeps a game played again after New Year, at its total when the year closed", async () => {
        const open = { closedYear: null, closedSeconds: null };
        filled.set("userGameTime.findMany", [
            {
                key: "b",
                name: "Still on",
                seconds: 9000,
                lastReportAt: new Date("2027-01-10"),
                closedYear: 2026,
                closedSeconds: 7200
            },
            {
                ...open,
                key: "c",
                name: "Never closed",
                seconds: 50,
                lastReportAt: new Date("2027-01-02")
            },
            { ...open, key: "a", name: "Ended", seconds: 100, lastReportAt: new Date("2026-06-01") }
        ]);
        const { stats } = await collect();
        expect(stats.topGames).toEqual([
            { name: "Still on", count: 7200 },
            { name: "Ended", count: 100 },
            { name: "Never closed", count: 50 }
        ]);
        expect(stats.gameSeconds).toBe(7350);
    });
});

describe("the places and people", () => {
    it("leave out what is locked, blocked or no longer open", async () => {
        const channel = (id: string, kind: string, name = "", locked = false) => ({
            id,
            kind,
            name,
            members: [{ locked }]
        });
        filled.set("chatChannel.findMany", [
            channel("general", "text", "general"),
            channel("family", "group", "Family"),
            channel("secret", "group", "Secret", true),
            channel("left", "text", "left"),
            channel("ana", "dm"),
            channel("bea", "dm"),
            channel("hidden", "dm", "", true)
        ]);
        filled.set("chatChannelMember.findMany", [
            { channelId: "ana", userId: "u-ana" },
            { channelId: "bea", userId: "u-bea" }
        ]);
        filled.set("user.findMany", [
            { id: "u-ana", name: "Ana" },
            { id: "u-bea", name: "Bea" }
        ]);
        filled.set("userBlock.findMany", [{ blockedId: "u-bea" }]);
        closed.add("left");

        const ids = ["general", "family", "secret", "left", "ana", "bea", "hidden"];
        const places = await recapPlaces(
            ME,
            ids.map((id, index) => ({ id, count: 100 - index }))
        );
        expect(places.topChannels).toEqual([
            { name: "general", count: 100, kind: "text" },
            { name: "Family", count: 99, kind: "group" }
        ]);
        expect(places.topPeople).toEqual([{ id: "u-ana", name: "Ana", count: 96 }]);
        const asked = reads.find((read) => read.name === "chatChannelMember.findMany")!.args;
        expect(JSON.stringify(asked)).not.toContain("hidden");
    });
});

describe("the instance's year", () => {
    it("counts only people let into a call", async () => {
        await collectInstanceStats(2026);
        const call = reads.find((read) =>
            JSON.stringify(read.args).includes("MeetingParticipant")
        )!;
        expect((call.args as { sql: string }).sql).toContain(`"admission" = 'admitted'`);
    });
});
