import * as core from "@polaris/core";
import type { MusicAnswer } from "@/lib/recap/music";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    userId: string;
    year: number;
    version: number;
    payload: Record<string, unknown>;
    archetype: string;
    claimedAt: Date | null;
    computedAt: Date;
}

const db = vi.hoisted(() => ({
    rows: [] as unknown[],
    enabled: true,
    settings: new Map<string, string>()
}));
const rows = db.rows as Row[];
/** An object in a filter is only ever `claimedAt: { not: null }` here. */
const matches = (row: Row, where: object) =>
    Object.entries(where).every(([key, value]) =>
        value !== null && typeof value === "object"
            ? row.claimedAt !== null
            : row[key as keyof Row] === value
    );

vi.mock("@polaris/db", () => ({
    Prisma: {},
    prisma: {
        userActivitySettings: {
            findUnique: async () => ({ yearRecap: db.enabled }),
            upsert: async ({ update }: { update: { yearRecap: boolean } }) => {
                db.enabled = update.yearRecap;
            }
        },
        yearRecap: {
            findUnique: async ({ where }: { where: { userId_year: object } }) =>
                rows.find((row) => matches(row, where.userId_year)) ?? null,
            findMany: async ({ where }: { where: object }) =>
                rows.filter((row) => matches(row, where)),
            upsert: async ({ create, update }: { create: Row; update: Partial<Row> }) => {
                const held = rows.find(
                    (row) => row.userId === create.userId && row.year === create.year
                );
                if (held) Object.assign(held, update);
                else rows.push({ ...create, claimedAt: null });
            },
            update: async ({
                where,
                data
            }: {
                where: { userId_year: object };
                data: Partial<Row>;
            }) =>
                Object.assign(
                    rows.find((row) => matches(row, where.userId_year))!,
                    data
                ),
            updateMany: async ({ where, data }: { where: object; data: Partial<Row> }) => {
                for (const row of rows) if (matches(row, where)) Object.assign(row, data);
            },
            deleteMany: async ({ where }: { where: object }) => {
                const kept = rows.filter((row) => !matches(row, where));
                rows.splice(0, rows.length, ...kept);
            }
        }
    }
}));

vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => db.settings.get(key) ?? null,
    setSetting: async (key: string, value: string) => void db.settings.set(key, value)
}));

const NAMES = {
    topChannels: [{ name: "general", count: 5, kind: "text" }],
    topPeople: [{ id: "a", name: "Ana", count: 3 }]
};
const style = { decoration: null as string | null };
vi.mock("@/lib/profile-style-service", () => ({ getProfileStyle: async () => style }));
const stats = { collectRecapStats: vi.fn(), recapPlaces: vi.fn(), collectInstanceStats: vi.fn() };
vi.mock("@/lib/recap/stats", () => stats);
const recapMusic = vi.fn<(userId: string) => Promise<MusicAnswer>>();
vi.mock("@/lib/recap/music", () => ({ recapMusic }));

const service = await import("@/lib/recap/service");
const { unlockedDecorations } = await import("@/lib/recap/unlocks");

const ME = "me";
const DECEMBER = new Date("2026-12-10T12:00:00Z");
const JANUARY = new Date("2027-01-05T12:00:00Z");
const later = (from: Date, ms: number) => new Date(from.getTime() + ms);
const song = (name: string): MusicAnswer => ({
    music: {
        source: "spotify",
        tracks: [{ name, artists: "Someone", imageUrl: null, previewUrl: null }],
        artists: []
    },
    reconnect: false,
    outcome: "found"
});
const without = (outcome: MusicAnswer["outcome"], reconnect = false): MusicAnswer => ({
    music: null,
    reconnect,
    outcome
});

async function open(now: Date) {
    const answer = await service.recapFor(ME, { year: 2026, timeZone: "UTC" }, now);
    if (answer.state !== "ready") throw new Error(answer.state);
    return answer.recap;
}

beforeEach(() => {
    rows.length = 0;
    db.enabled = true;
    style.decoration = null;
    db.settings.clear();
    stats.collectRecapStats.mockReset().mockResolvedValue({
        stats: { ...core.EMPTY_RECAP_STATS, messages: 9000, ...NAMES },
        conversations: [{ id: "c1", count: 5 }]
    });
    stats.recapPlaces.mockReset().mockResolvedValue(NAMES);
    stats.collectInstanceStats.mockReset();
    recapMusic.mockReset().mockResolvedValue(song("First"));
});

describe("a kept recap", () => {
    it("is computed once a day in December and once for good after the year", async () => {
        await open(DECEMBER);
        await open(later(DECEMBER, 3_600_000));
        expect(stats.collectRecapStats).toHaveBeenCalledTimes(1);
        await open(JANUARY);
        expect(stats.collectRecapStats).toHaveBeenCalledTimes(2);
        await open(new Date("2027-11-01T00:00:00Z"));
        expect(stats.collectRecapStats).toHaveBeenCalledTimes(2);
    });

    it("is not final while the year is still running west of UTC", async () => {
        await open(new Date("2027-01-01T01:00:00Z"));
        await open(new Date("2027-01-03T01:00:00Z"));
        expect(stats.collectRecapStats).toHaveBeenCalledTimes(2);
    });

    it("stores no name, and reads names again on every visit", async () => {
        await open(JANUARY);
        expect(JSON.stringify(rows[0]!.payload)).not.toMatch(/Ana|general/);
        stats.recapPlaces.mockResolvedValue({ topChannels: [], topPeople: [] });
        const again = await open(later(JANUARY, 1000));
        expect(again.stats.topPeople).toEqual([]);
        expect(again.stats.topChannels).toEqual([]);
        expect(stats.recapPlaces).toHaveBeenCalledWith(ME, [{ id: "c1", count: 5 }]);
    });
});

describe("its music", () => {
    it("arrives as soon as Spotify is reconnected", async () => {
        recapMusic.mockResolvedValue(without("unasked", true));
        expect((await open(JANUARY)).reconnectSpotify).toBe(true);
        recapMusic.mockResolvedValue(song("Back"));
        const after = await open(later(JANUARY, 1000));
        expect(after.music?.tracks[0]?.name).toBe("Back");
        expect(after.reconnectSpotify).toBe(false);
        expect(stats.collectRecapStats).toHaveBeenCalledTimes(1);
        await open(later(JANUARY, 2000));
        expect(recapMusic).toHaveBeenCalledTimes(2);
    });

    it("is asked for again after a failure, but not on every visit", async () => {
        recapMusic.mockResolvedValue(without("failed"));
        await open(JANUARY);
        await open(later(JANUARY, 10_000));
        expect(recapMusic).toHaveBeenCalledTimes(1);
        recapMusic.mockResolvedValue(song("Back"));
        expect((await open(later(JANUARY, 61_000))).music?.tracks[0]?.name).toBe("Back");
    });

    it("outlives a failure when the rest is computed again", async () => {
        await open(DECEMBER);
        recapMusic.mockResolvedValue(without("failed"));
        expect((await open(JANUARY)).music?.tracks[0]?.name).toBe("First");
    });

    it("is never another year's", async () => {
        await open(DECEMBER);
        recapMusic.mockResolvedValue(song("Next year"));
        expect((await open(new Date("2027-11-01T00:00:00Z"))).music?.tracks[0]?.name).toBe("First");
        expect(recapMusic).toHaveBeenCalledTimes(1);
    });
});

describe("turning it off", () => {
    it("forgets the recap and can be undone", async () => {
        await open(DECEMBER);
        await service.setRecapEnabled(ME, false);
        expect(rows).toHaveLength(0);
        expect(await service.recapFor(ME, {}, DECEMBER)).toEqual({ state: "optedOut", year: 2026 });
        await service.setRecapEnabled(ME, true);
        expect((await open(DECEMBER)).stats.messages).toBe(9000);
    });

    it("keeps a decoration already taken, and nothing else", async () => {
        await open(DECEMBER);
        await service.claimRecapDecoration(ME, 2026);
        await service.setRecapEnabled(ME, false);
        expect(rows[0]!.payload).toEqual({});
        expect(await unlockedDecorations(ME)).toEqual(["recap-connector"]);
    });
});

describe("the decoration", () => {
    it("is theirs once taken, and stays the same type", async () => {
        await open(DECEMBER);
        expect(await unlockedDecorations(ME)).toEqual([]);
        expect(await service.claimRecapDecoration(ME, 2026)).toBe("recap-connector");
        stats.collectRecapStats.mockResolvedValue({
            stats: { ...core.EMPTY_RECAP_STATS, deploys: 900 },
            conversations: []
        });
        const recap = await open(JANUARY);
        expect(recap.archetype).toBe("connector");
    });

    it("is worn only while it is the one on the profile, however it was taken", async () => {
        await open(DECEMBER);
        await service.claimRecapDecoration(ME, 2026);
        expect((await open(DECEMBER)).worn).toBe(false);
        style.decoration = "recap-connector";
        expect((await open(DECEMBER)).worn).toBe(true);
        expect((await open(JANUARY)).worn).toBe(true);
        style.decoration = "recap-voice";
        expect((await open(JANUARY)).worn).toBe(false);
    });

    it("is not given for a year too quiet, or one never made", async () => {
        expect(await service.claimRecapDecoration(ME, 2026)).toBeNull();
        stats.collectRecapStats.mockResolvedValue({
            stats: core.EMPTY_RECAP_STATS,
            conversations: []
        });
        await open(DECEMBER);
        expect(await service.claimRecapDecoration(ME, 2026)).toBeNull();
    });
});

describe("the instance's totals", () => {
    const totals = (messages: number) => ({
        people: 1,
        messages,
        callMinutes: 0,
        deploys: 0,
        blocked: 0
    });

    it("are counted once for everybody who asks at the same time", async () => {
        stats.collectInstanceStats.mockResolvedValue(totals(1));
        const answers = await Promise.all(
            [1, 2, 3].map(() => service.instanceRecap(2026, DECEMBER))
        );
        expect(answers).toEqual([totals(1), totals(1), totals(1)]);
        expect(stats.collectInstanceStats).toHaveBeenCalledTimes(1);
    });

    it("answer the last ones while new ones are counted", async () => {
        const stored = {
            computedAt: new Date("2028-12-01T00:00:00Z"),
            version: core.RECAP_VERSION,
            stats: totals(1)
        };
        db.settings.set("year.recap.instance.2028", JSON.stringify(stored));
        stats.collectInstanceStats.mockResolvedValue(totals(2));
        const now = new Date("2028-12-05T00:00:00Z");
        expect(await service.instanceRecap(2028, now)).toEqual(totals(1));
        await vi.waitFor(async () =>
            expect(await service.instanceRecap(2028, now)).toEqual(totals(2))
        );
        expect(stats.collectInstanceStats).toHaveBeenCalledTimes(1);
    });

    it("do not hold up the first visitor when the count is slow", async () => {
        vi.useFakeTimers();
        try {
            stats.collectInstanceStats.mockReturnValue(new Promise(() => undefined));
            const answer = service.instanceRecap(2029, new Date("2029-12-05T00:00:00Z"));
            await vi.advanceTimersByTimeAsync(5_000);
            expect(await answer).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("a shared recap's button", () => {
    const later2028 = new Date("2028-03-01T00:00:00Z");

    it("is there for the latest year, and for an older one only if it was computed", async () => {
        expect(await service.recapOpenable(ME, 2027, later2028)).toBe(true);
        expect(await service.recapOpenable(ME, 2026, later2028)).toBe(false);
        rows.push({ userId: ME, year: 2026, claimedAt: null } as Row);
        expect(await service.recapOpenable(ME, 2026, later2028)).toBe(true);
    });

    it("is not there for a year that has no recap yet", async () => {
        expect(await service.recapOpenable(ME, 2026, new Date("2026-06-01T00:00:00Z"))).toBe(false);
        expect(await service.recapOpenable(ME, 2028, later2028)).toBe(false);
    });
});
