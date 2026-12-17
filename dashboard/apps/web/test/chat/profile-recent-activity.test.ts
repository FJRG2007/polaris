/**
 * What a profile's "Recent activity" may tell a reader.
 *
 * The list is built from records Polaris keeps (a visit to a game server here, a
 * game played together), so it says where somebody was and when. It has to obey
 * the same rules as what they are doing now: their `activity` audience, their
 * switch for sharing at all, the switch for each source - and, on top, nothing
 * while they chose to be invisible, because a visit that ended a minute ago says
 * they are around. Each refusal is asserted to also skip the read behind it, so
 * a refused reader never costs (or leaks through) a query.
 */

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const NOW = new Date("2026-11-06T12:00:00Z");

/** Who is in grace's activity audience. */
let audience = new Set<string>();
let settings: core.ActivitySettings = core.DEFAULT_ACTIVITY_SETTINGS;
let presence: { presence: string; presenceUntil: Date | null } = {
    presence: "online",
    presenceUntil: null
};
/** Who asked the game servers app, so a refusal can be shown never to ask. */
let serverReads: string[] = [];
let seatReads: string[] = [];
/** The playtime kept per game the desktop app saw, as `UserGameTime` holds it. */
let played: { key: string; name: string; seconds?: number; lastReportAt: Date }[] = [];
/** More server visits than the one every test starts with. */
let moreVisits: {
    game: string;
    server: string;
    endedAt: Date;
    installedAppId: string;
    gameId: string;
    imageUrl: string;
}[] = [];
let playedReads: { userId: string; key?: { notIn: string[] } }[] = [];

vi.mock("@/lib/privacy-service", () => ({
    allowedBy: async (viewer: { id: string }, field: string, ids: readonly string[]) =>
        new Set(field === "activity" && audience.has(viewer.id) ? ids : [])
}));

vi.mock("@/lib/presence-activity/settings", () => ({
    activitySettingsFor: async (ids: readonly string[]) => new Map(ids.map((id) => [id, settings]))
}));

vi.mock("@/lib/i18n/locale-service", () => ({ getUserLocale: async () => "en-US" }));
vi.mock("@/lib/apps/install-presence", () => ({ isAppInstalled: async () => true }));

vi.mock("@/lib/app-extensions/registry", () => ({
    callActivityGames: async () => [{ id: "chess", name: "Chess" }],
    playedRecentlyFor: async (userId: string) => {
        serverReads.push(userId);
        return [
            ...moreVisits,
            {
                game: "Minecraft",
                server: "Survival",
                endedAt: new Date("2026-11-05T10:00:00Z"),
                installedAppId: "mc1",
                gameId: "minecraft",
                imageUrl: "/icon"
            }
        ];
    }
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        user: { findUnique: async () => presence },
        userGameTime: {
            findMany: async ({
                where,
                take
            }: {
                where: { userId: string; lastReportAt: { gte: Date }; key?: { notIn: string[] } };
                take: number;
            }) => {
                playedReads.push({ userId: where.userId, key: where.key });
                return played
                    .filter((row) => row.lastReportAt >= where.lastReportAt.gte)
                    .filter((row) => !where.key?.notIn.includes(row.key))
                    .sort((a, b) => b.lastReportAt.getTime() - a.lastReportAt.getTime())
                    .slice(0, take)
                    .map((row) => ({ seconds: 0, ...row }));
            }
        },
        gameArtKey: {
            findMany: async () => [{ key: "witcher3.exe", ref: "gog:1207664663" }]
        },
        arcadeSessionPlayer: {
            findMany: async ({ where }: { where: { userId: string } }) => {
                seatReads.push(where.userId);
                return [
                    { leftAt: new Date("2026-11-06T09:00:00Z"), session: { game: "chess" } },
                    { leftAt: new Date("2026-11-04T09:00:00Z"), session: { game: "chess" } },
                    // A game no longer offered is left out, never shown by its id.
                    { leftAt: new Date("2026-11-03T09:00:00Z"), session: { game: "gone" } }
                ];
            }
        }
    }
}));

const { recentActivityFor } = await import("@/lib/presence-activity/recent");

const ADA = { id: "ada", isAdmin: false };

beforeEach(() => {
    audience = new Set(["ada"]);
    settings = { ...core.DEFAULT_ACTIVITY_SETTINGS, share: true, minecraft: true, games: true };
    presence = { presence: "online", presenceUntil: null };
    serverReads = [];
    seatReads = [];
    played = [];
    playedReads = [];
    moreVisits = [];
});

describe("a reader in the activity audience", () => {
    it("is shown each source once, newest first", async () => {
        const list = await recentActivityFor(ADA, "grace", NOW);
        expect(list.map((entry) => entry.key)).toEqual(["arcade:chess", "server:mc1"]);
        expect(list[0]).toMatchObject({ name: "Chess", endedAt: "2026-11-06T09:00:00.000Z" });
        expect(list[1]).toMatchObject({ name: "Minecraft", details: "Survival" });
    });

    it("is not shown a source its owner switched off, and it is never read", async () => {
        settings = { ...settings, minecraft: false };
        const list = await recentActivityFor(ADA, "grace", NOW);
        expect(list.map((entry) => entry.source)).toEqual(["game"]);
        expect(serverReads).toEqual([]);
    });
});

describe("a game the desktop app saw running", () => {
    beforeEach(() => {
        played = [
            {
                key: "rocketleague.exe",
                name: "Rocket League",
                lastReportAt: new Date("2026-11-05T22:00:00Z")
            }
        ];
    });

    it("is listed once it ends, not only Minecraft server visits", async () => {
        const list = await recentActivityFor(ADA, "grace", NOW);
        expect(list.map((entry) => entry.key)).toEqual([
            "arcade:chess",
            "played:rocketleague.exe",
            "server:mc1"
        ]);
        expect(list[1]).toMatchObject({
            source: "game",
            name: "Rocket League",
            details: "",
            endedAt: "2026-11-05T22:00:00.000Z",
            imageUrl: expect.stringContaining("steam%3A252950")
        });
    });

    it("is drawn by the store id an earlier report taught for the program", async () => {
        played = [
            {
                key: "witcher3.exe",
                name: "The Witcher 3",
                lastReportAt: new Date("2026-11-06T08:00:00Z")
            }
        ];
        const [entry] = (await recentActivityFor(ADA, "grace", NOW)).filter(
            (item) => item.key === "played:witcher3.exe"
        );
        expect(entry?.imageUrl).toContain("gog");
    });

    it("is left out once hidden, by asking for it not to be read", async () => {
        settings = { ...settings, hiddenGames: ["rocketleague.exe"] };
        const list = await recentActivityFor(ADA, "grace", NOW);
        expect(list.map((entry) => entry.key)).not.toContain("played:rocketleague.exe");
        expect(playedReads[0]?.key).toEqual({ notIn: ["rocketleague.exe"] });
    });

    it("is not read while games are switched off", async () => {
        settings = { ...settings, games: false };
        const list = await recentActivityFor(ADA, "grace", NOW);
        expect(list.map((entry) => entry.source)).toEqual(["minecraft"]);
        expect(playedReads).toEqual([]);
    });

    it("gives way to the server visit when it was Minecraft", async () => {
        played = [
            { key: "javaw.exe", name: "Minecraft", lastReportAt: new Date("2026-11-05T10:00:00Z") },
            ...played
        ];
        const list = await recentActivityFor(ADA, "grace", NOW);
        expect(
            list.filter((entry) => entry.name === "Minecraft").map((entry) => entry.key)
        ).toEqual(["server:mc1"]);
        expect(list.map((entry) => entry.key)).toContain("played:rocketleague.exe");
    });

    it("is not listed past the recent window", async () => {
        played = [
            { key: "old.exe", name: "Old Game", lastReportAt: new Date("2026-07-01T00:00:00Z") }
        ];
        const list = await recentActivityFor(ADA, "grace", NOW);
        expect(list.map((entry) => entry.key)).not.toContain("played:old.exe");
    });

    it("is never one named after a folder or a runtime an older desktop app stored", async () => {
        played = [
            { key: "fixture.exe", name: "bin", lastReportAt: new Date("2026-11-06T11:00:00Z") },
            { key: "java.exe", name: "Java", lastReportAt: new Date("2026-11-06T10:59:00Z") },
            { key: "java.exe", name: "jdk-21", lastReportAt: new Date("2026-11-06T10:58:00Z") },
            { key: "node.exe", name: "node.exe", lastReportAt: new Date("2026-11-06T10:57:00Z") },
            { key: "fixture2.exe", name: "x64", lastReportAt: new Date("2026-11-06T10:56:00Z") },
            ...played
        ];
        const list = await recentActivityFor(ADA, "grace", NOW);
        expect(list.map((entry) => entry.name)).toEqual(["Chess", "Rocket League", "Minecraft"]);
    });

    it("keeps Minecraft somebody named on javaw", async () => {
        played = [
            { key: "javaw.exe", name: "Minecraft", lastReportAt: new Date("2026-11-06T11:00:00Z") }
        ];
        settings = { ...settings, minecraft: false };
        const list = await recentActivityFor(ADA, "grace", NOW);
        expect(list.map((entry) => entry.key)).toContain("played:javaw.exe");
    });
});

describe("what is refused, without reading anything behind it", () => {
    it("a reader outside the activity audience", async () => {
        audience = new Set();
        expect(await recentActivityFor(ADA, "grace", NOW)).toEqual([]);
        expect([...serverReads, ...seatReads, ...playedReads]).toEqual([]);
    });

    it("anybody, while sharing is switched off", async () => {
        settings = { ...settings, share: false };
        expect(await recentActivityFor(ADA, "grace", NOW)).toEqual([]);
        expect([...serverReads, ...seatReads, ...playedReads]).toEqual([]);
    });

    it("anybody else, while they are invisible", async () => {
        presence = { presence: "invisible", presenceUntil: null };
        expect(await recentActivityFor(ADA, "grace", NOW)).toEqual([]);
        expect([...serverReads, ...seatReads, ...playedReads]).toEqual([]);
    });
});

describe("invisible for a while", () => {
    it("is over once the time they set has passed", async () => {
        presence = { presence: "invisible", presenceUntil: new Date("2026-11-06T11:00:00Z") };
        expect(await recentActivityFor(ADA, "grace", NOW)).toHaveLength(2);
    });

    it("never hides their own list from themselves", async () => {
        audience = new Set();
        presence = { presence: "invisible", presenceUntil: null };
        const list = await recentActivityFor({ id: "grace", isAdmin: false }, "grace", NOW);
        expect(list).toHaveLength(2);
    });
});

describe("one game, one entry", () => {
    it("merges rows that differ only by an alias, the newest naming it", async () => {
        played = [
            {
                key: "fortniteclient-win64-shipping.exe",
                name: "Fortnite",
                lastReportAt: new Date("2026-11-06T11:00:00Z")
            },
            {
                key: "fortnitegame.exe",
                name: "FortniteGame",
                lastReportAt: new Date("2026-11-06T10:00:00Z")
            }
        ];
        const names = (await recentActivityFor(ADA, "grace", NOW)).map((entry) => entry.name);
        expect(names.filter((name) => /fortnite/i.test(name))).toEqual(["Fortnite"]);
    });

    it("names an alias-only row by the game", async () => {
        played = [
            {
                key: "fortnitegame.exe",
                name: "FortniteGame",
                lastReportAt: new Date("2026-11-06T11:00:00Z")
            }
        ];
        const names = (await recentActivityFor(ADA, "grace", NOW)).map((entry) => entry.name);
        expect(names).toContain("Fortnite");
        expect(names).not.toContain("FortniteGame");
    });

    it("never shows a Mojang runtime folder as a game", async () => {
        played = [
            {
                key: "javaw.exe",
                name: "java-runtime-epsilon",
                lastReportAt: new Date("2026-11-06T11:00:00Z")
            },
            { key: "javaw.exe", name: "jre-legacy", lastReportAt: new Date("2026-11-06T10:59:00Z") }
        ];
        const names = (await recentActivityFor(ADA, "grace", NOW)).map((entry) => entry.name);
        expect(names.some((name) => /runtime|jre/i.test(name))).toBe(false);
    });

    it("lists Minecraft once with every server and the local play", async () => {
        moreVisits = [
            {
                game: "Minecraft",
                server: "Shrinking",
                endedAt: new Date("2026-11-06T08:00:00Z"),
                installedAppId: "mc2",
                gameId: "minecraft",
                imageUrl: "/icon"
            }
        ];
        played = [
            { key: "javaw.exe", name: "Minecraft", lastReportAt: new Date("2026-11-06T11:00:00Z") }
        ];
        const list = await recentActivityFor(ADA, "grace", NOW);
        const minecraft = list.filter((entry) => entry.name === "Minecraft");
        expect(minecraft).toHaveLength(1);
        expect(minecraft[0].servers).toEqual([
            { name: "", endedAt: "2026-11-06T11:00:00.000Z" },
            { name: "Shrinking", endedAt: "2026-11-06T08:00:00.000Z" },
            { name: "Survival", endedAt: "2026-11-05T10:00:00.000Z" }
        ]);
    });
});

describe("time played", () => {
    it("is the game's total on their computer, summed over the rows one game was stored as", async () => {
        played = [
            {
                key: "fortniteclient-win64-shipping.exe",
                name: "Fortnite",
                seconds: 7200,
                lastReportAt: new Date("2026-11-06T11:00:00Z")
            },
            {
                key: "fortnitelauncher.exe",
                name: "FortniteGame",
                seconds: 3600,
                lastReportAt: new Date("2026-11-06T10:00:00Z")
            }
        ];
        const [entry] = await recentActivityFor(ADA, "grace", NOW);
        expect(entry?.name).toBe("Fortnite");
        expect(entry?.playedSeconds).toBe(10800);
    });

    it("is left out under a minute, where a game was only opened", async () => {
        played = [
            {
                key: "celeste.exe",
                name: "Celeste",
                seconds: 30,
                lastReportAt: new Date("2026-11-06T11:00:00Z")
            }
        ];
        const list = await recentActivityFor(ADA, "grace", NOW);
        expect(list.find((entry) => entry.name === "Celeste")?.playedSeconds).toBeNull();
    });

    it("rides on the Minecraft entry the server visits stand in for", async () => {
        played = [
            {
                key: "javaw.exe",
                name: "Minecraft",
                seconds: 5400,
                lastReportAt: new Date("2026-11-06T11:00:00Z")
            }
        ];
        const list = await recentActivityFor(ADA, "grace", NOW);
        expect(list.find((entry) => entry.name === "Minecraft")?.playedSeconds).toBe(5400);
    });

    it("is never read for somebody who switched games off, or never listed for ambient software", async () => {
        played = [
            {
                key: "wallpaper64.exe",
                name: "Wallpaper Engine",
                seconds: 99999,
                lastReportAt: new Date("2026-11-06T11:00:00Z")
            }
        ];
        expect(
            (await recentActivityFor(ADA, "grace", NOW)).map((entry) => entry.name)
        ).not.toContain("Wallpaper Engine");
        const reads = playedReads.length;
        settings = { ...settings, games: false };
        await recentActivityFor(ADA, "grace", NOW);
        expect(playedReads.length).toBe(reads);
    });
});
