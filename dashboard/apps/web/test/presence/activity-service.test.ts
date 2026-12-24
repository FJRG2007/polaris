/**
 * What somebody is doing, written by the desktop app and read for the faces that
 * show it.
 *
 * What is pinned:
 * - a reader is told only what the person's `activity` audience allows, and
 *   nothing at all when they switched sharing off - on read, so the switch
 *   takes effect before the next report;
 * - a hidden game is never stored, and never shown if it somehow was;
 * - a row past its lapse is not read;
 * - a report's start is a claim, clamped so a fast clock cannot put somebody's
 *   game in the future;
 * - the screens are told when there is something new to see, and not on the
 *   heartbeat that merely keeps a card alive;
 * - Minecraft on a server here and Minecraft on the computer are one card.
 * - a song read from the Spotify app on the computer never replaces a linked
 *   account's, is cleared without touching one, and obeys the Spotify switch.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import * as core from "@polaris/core";

type Row = {
    userId: string;
    source: string;
    key: string;
    name: string;
    details: string;
    state: string;
    imageUrl: string | null;
    linkUrl: string | null;
    startedAt: Date;
    endsAt: Date | null;
    expiresAt: Date;
};

const fake = vi.hoisted(() => ({
    rows: [] as Row[],
    settings: new Map<string, Record<string, unknown>>(),
    allowed: new Set<string>(),
    playing: new Map<string, { userId: string; game: string; server: string; since: Date }>(),
    announced: [] as string[],
    playtime: [] as unknown[][],
    statements: [] as string[][],
    kinds: {} as Record<string, string>,
    cover: null as string | null,
    coverAsked: [] as string[]
}));

vi.mock("@polaris/db", () => ({
    Prisma: {
        sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
            strings: [...strings],
            values
        })
    },
    prisma: {
        $executeRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
            fake.statements.push([...sql]);
            fake.playtime.push(values);
            return 1;
        },
        gameArtKey: { findMany: async () => [], createMany: async () => ({ count: 0 }) },
        gameArt: {
            findMany: async ({ where }: { where: { ref: { in: string[] } } }) =>
                where.ref.in
                    .filter((ref) => ref in fake.kinds)
                    .map((ref) => ({ ref, kind: fake.kinds[ref] }))
        },
        userActivity: {
            findUnique: async ({
                where
            }: {
                where: { userId_source: { userId: string; source: string } };
            }) =>
                fake.rows.find(
                    (row) =>
                        row.userId === where.userId_source.userId &&
                        row.source === where.userId_source.source
                ) ?? null,
            findMany: async ({
                where
            }: {
                where: { userId: { in: string[] }; expiresAt: { gt: Date } };
            }) =>
                fake.rows.filter(
                    (row) =>
                        where.userId.in.includes(row.userId) && row.expiresAt > where.expiresAt.gt
                ),
            upsert: async ({
                where,
                create,
                update
            }: {
                where: { userId_source: { userId: string; source: string } };
                create: Row;
                update: Partial<Row>;
            }) => {
                const found = fake.rows.find(
                    (row) =>
                        row.userId === where.userId_source.userId &&
                        row.source === where.userId_source.source
                );
                if (found) Object.assign(found, update);
                else fake.rows.push({ ...create });
            },
            deleteMany: async ({
                where
            }: {
                where: { userId: string; source: string; expiresAt?: Date };
            }) => {
                const before = fake.rows.length;
                fake.rows = fake.rows.filter(
                    (row) =>
                        !(
                            row.userId === where.userId &&
                            row.source === where.source &&
                            (!where.expiresAt ||
                                row.expiresAt.getTime() === where.expiresAt.getTime())
                        )
                );
                return { count: before - fake.rows.length };
            }
        },
        userActivitySettings: {
            findUnique: async ({ where }: { where: { userId: string } }) =>
                fake.settings.get(where.userId) ?? null,
            findMany: async ({ where }: { where: { userId: { in: string[] } } }) =>
                where.userId.in
                    .filter((id) => fake.settings.has(id))
                    .map((id) => ({ userId: id, ...fake.settings.get(id) })),
            upsert: async ({
                where,
                create,
                update
            }: {
                where: { userId: string };
                create: Record<string, unknown>;
                update: Record<string, unknown>;
            }) => {
                const held = fake.settings.get(where.userId);
                fake.settings.set(
                    where.userId,
                    held ? { ...held, ...update } : { ...defaults(), ...create }
                );
            }
        }
    }
}));
// Nothing here asks what a person may do: keep the sign-in library out of it.
vi.mock("@polaris/auth", () => ({ can: async () => true }));

vi.mock("@/lib/privacy-service", () => ({
    allowedBy: async (_viewer: unknown, field: string, ids: string[]) => {
        expect(field).toBe("activity");
        return new Set(ids.filter((id) => fake.allowed.has(id)));
    }
}));
vi.mock("@/lib/app-extensions/registry", () => ({
    playingNowFor: async (ids: string[]) =>
        new Map([...fake.playing].filter(([id]) => ids.includes(id)))
}));
vi.mock("@/lib/connections/spotify", async (original) => {
    const real = await original<typeof import("@/lib/connections/spotify")>();
    return {
        ...real,
        findSpotifyCover: async (title: string, artist: string) => {
            fake.coverAsked.push(`${title}|${artist}`);
            return fake.cover;
        }
    };
});
vi.mock("@/lib/presence-activity/live", () => ({
    announceActivity: async (ids: string[]) => {
        fake.announced.push(...ids);
    }
}));

function defaults(): Record<string, unknown> {
    return {
        share: true,
        spotify: true,
        games: true,
        minecraft: true,
        hiddenGames: "[]",
        customGames: "[]",
        seenGames: "[]"
    };
}

const { activitiesFor, reportGame, reportLocalMusic, purgeGenericGames } =
    await import("@/lib/presence-activity/service");

const VIEWER = { id: "viewer", isAdmin: false };
const NOW = new Date("2026-09-28T12:00:00.000Z");

function game(key: string, name: string, startedAt = "2026-09-28T11:00:00.000Z") {
    return { game: { key, name, startedAt } };
}

beforeEach(() => {
    fake.rows = [];
    fake.settings.clear();
    fake.allowed = new Set(["ada", "bob"]);
    fake.playing.clear();
    fake.announced = [];
    fake.playtime = [];
    fake.statements = [];
    fake.cover = null;
    fake.coverAsked = [];
    fake.kinds = {};
});

describe("a report from the desktop app", () => {
    it("is shown, and announced once rather than on every heartbeat", async () => {
        expect(await reportGame("ada", game("celeste.exe", "Celeste"), NOW)).toEqual({
            shown: true
        });
        expect(fake.announced).toEqual(["ada"]);

        await reportGame("ada", game("celeste.exe", "Celeste"), new Date(NOW.getTime() + 60_000));
        expect(fake.announced).toEqual(["ada"]);

        const found = await activitiesFor(VIEWER, ["ada"], NOW);
        expect(found.get("ada")).toEqual([
            expect.objectContaining({
                source: "game",
                key: "celeste.exe",
                name: "Celeste",
                endsAt: null
            })
        ]);
    });

    it("clamps a start in the future to now", async () => {
        await reportGame("ada", game("celeste.exe", "Celeste", "2030-01-01T00:00:00.000Z"), NOW);
        expect(fake.rows[0]?.startedAt.toISOString()).toBe(NOW.toISOString());
    });

    it("stores nothing for a hidden game, but remembers it so it can be shown again", async () => {
        fake.settings.set("ada", { ...defaults(), hiddenGames: '["celeste.exe"]' });
        expect(await reportGame("ada", game("celeste.exe", "Celeste"), NOW)).toEqual({
            shown: false,
            reason: "hidden"
        });
        expect(fake.rows).toHaveLength(0);
        expect(fake.playtime).toHaveLength(0);
        expect(JSON.parse(String(fake.settings.get("ada")?.seenGames))[0]).toMatchObject({
            key: "celeste.exe",
            name: "Celeste"
        });
    });

    it("stores nothing with games switched off, not even that it was seen", async () => {
        fake.settings.set("ada", { ...defaults(), games: false });
        expect((await reportGame("ada", game("celeste.exe", "Celeste"), NOW)).reason).toBe("off");
        expect(fake.rows).toHaveLength(0);
        expect(fake.settings.get("ada")?.seenGames).toBe("[]");
        expect(fake.playtime).toHaveLength(0);
    });

    it("adds to the game's playtime on every report it is shown for", async () => {
        await reportGame("ada", game("celeste.exe", "Celeste"), NOW);
        const later = new Date(NOW.getTime() + 60_000);
        await reportGame("ada", game("celeste.exe", "Celeste"), later);
        expect(fake.playtime).toHaveLength(2);
        // user, key, name, the report's time, then the lapse a gap may not exceed.
        expect(fake.playtime[1]).toEqual(["ada", "celeste.exe", "Celeste", later, 180]);
    });

    it("takes the card down when nothing is running, and says so", async () => {
        await reportGame("ada", game("celeste.exe", "Celeste"), NOW);
        fake.announced = [];
        await reportGame("ada", { game: null }, NOW);
        expect(fake.rows).toHaveLength(0);
        expect(fake.announced).toEqual(["ada"]);
    });

    it("tidies a card past its lapse without telling anybody", async () => {
        await reportGame("ada", game("celeste.exe", "Celeste"), NOW);
        fake.announced = [];
        await reportGame("ada", { game: null }, new Date(NOW.getTime() + 60 * 60_000));
        expect(fake.rows).toHaveLength(0);
        expect(fake.announced).toEqual([]);
    });
});

describe("a game named after a folder or a runtime", () => {
    it("is nothing running: no card, no playtime, not remembered", async () => {
        await reportGame("ada", game("celeste.exe", "Celeste"), NOW);
        fake.playtime = [];
        expect(await reportGame("ada", game("fixture.exe", "bin"), NOW)).toEqual({
            shown: false,
            reason: "none"
        });
        expect(fake.rows).toHaveLength(0);
        expect(fake.playtime).toHaveLength(0);
        const seen = JSON.parse(String(fake.settings.get("ada")?.seenGames)) as { name: string }[];
        expect(seen.map((entry) => entry.name)).toEqual(["Celeste"]);
    });

    it("is never drawn when an older build stored it", async () => {
        fake.rows.push({
            userId: "ada",
            source: "game",
            key: "fixture.exe",
            name: "bin",
            details: "",
            state: "",
            imageUrl: null,
            linkUrl: null,
            startedAt: NOW,
            endsAt: null,
            expiresAt: new Date(NOW.getTime() + 60_000)
        });
        expect((await activitiesFor(VIEWER, ["ada"], NOW)).get("ada") ?? []).toHaveLength(0);
    });

    it("has its live card deleted by the same list and pattern, and its playtime never", async () => {
        expect(await purgeGenericGames()).toEqual({ activities: 1 });
        // One statement only, on the cards: playtime is never deleted.
        expect(fake.playtime).toHaveLength(1);
        const sql = fake.statements[0]!.join("?");
        expect(sql).toContain('DELETE FROM "UserActivity"');
        expect(sql).not.toContain("UserGameTime");
        const condition = fake.playtime[0]![0] as { values: unknown[] };
        expect(condition.values[0]).toEqual(
            expect.arrayContaining([
                "bin",
                "x64",
                "java",
                "javaw",
                "node",
                "python",
                "electron",
                "unity",
                "ue4"
            ])
        );
        expect(new RegExp(String(condition.values[1])).test("jdk-21")).toBe(true);
    });
});

describe("what a reader is told", () => {
    it("is nothing about somebody whose audience leaves them out", async () => {
        await reportGame("ada", game("celeste.exe", "Celeste"), NOW);
        fake.allowed = new Set();
        expect((await activitiesFor(VIEWER, ["ada"], NOW)).size).toBe(0);
    });

    it("is nothing once sharing is off, without waiting for another report", async () => {
        await reportGame("ada", game("celeste.exe", "Celeste"), NOW);
        fake.settings.set("ada", { ...defaults(), share: false });
        expect((await activitiesFor(VIEWER, ["ada"], NOW)).size).toBe(0);
    });

    it("never includes a game hidden after it was stored, or one past its lapse", async () => {
        await reportGame("ada", game("celeste.exe", "Celeste"), NOW);
        await reportGame("bob", game("tetris.exe", "Tetris"), NOW);
        fake.settings.set("ada", { ...defaults(), hiddenGames: '["celeste.exe"]' });
        const later = new Date(NOW.getTime() + 10 * 60_000);
        const found = await activitiesFor(VIEWER, ["ada", "bob"], NOW);
        expect(found.get("ada") ?? []).toHaveLength(0);
        expect(found.get("bob")).toHaveLength(1);
        expect((await activitiesFor(VIEWER, ["bob"], later)).size).toBe(0);
    });

    it("draws a server here as one card with the game on the computer", async () => {
        await reportGame("ada", game("javaw.exe", "Minecraft"), NOW);
        fake.playing.set("ada", {
            userId: "ada",
            game: "Minecraft",
            server: "Survival",
            since: NOW
        });
        const found = await activitiesFor(VIEWER, ["ada"], NOW);
        expect(found.get("ada")).toEqual([
            expect.objectContaining({ source: "minecraft", name: "Minecraft", details: "Survival" })
        ]);
    });

    it("leaves the server out for somebody who switched Minecraft off", async () => {
        fake.settings.set("ada", { ...defaults(), minecraft: false });
        fake.playing.set("ada", {
            userId: "ada",
            game: "Minecraft",
            server: "Survival",
            since: NOW
        });
        expect((await activitiesFor(VIEWER, ["ada"], NOW)).size).toBe(0);
    });
});

describe("a song from the Spotify app on the computer", () => {
    const SONG = { title: "Song", artist: "Artist", album: "Album", app: "spotify" as const };

    function linked(userId: string, expiresAt: Date): Row {
        return {
            userId,
            source: "spotify",
            key: "4uLU6hMCjMI75M1A2tKUQC",
            name: "Linked",
            details: "Someone",
            state: "",
            imageUrl: null,
            linkUrl: null,
            startedAt: NOW,
            endsAt: null,
            expiresAt
        };
    }

    it("is shown under a local key, placed by its position inside the song", async () => {
        const outcome = await reportLocalMusic(
            "ada",
            { track: { ...SONG, positionMs: 500_000, durationMs: 200_000 } },
            NOW
        );
        expect(outcome).toEqual({ shown: true });
        expect(fake.rows).toEqual([
            expect.objectContaining({
                source: "spotify",
                key: "local:artist|song",
                name: "Song",
                details: "Artist",
                state: "Album",
                startedAt: new Date(NOW.getTime() - 200_000),
                endsAt: NOW
            })
        ]);
        expect(fake.announced).toEqual(["ada"]);
    });

    it("never replaces a live song from a linked account", async () => {
        fake.rows.push(linked("ada", new Date(NOW.getTime() + 60_000)));
        expect(await reportLocalMusic("ada", { track: SONG }, NOW)).toEqual({
            shown: false,
            reason: "linked"
        });
        expect(fake.rows).toEqual([expect.objectContaining({ name: "Linked" })]);
    });

    it("takes the place of a linked song past its lapse", async () => {
        fake.rows.push(linked("ada", new Date(NOW.getTime() - 1)));
        expect(await reportLocalMusic("ada", { track: SONG }, NOW)).toEqual({ shown: true });
        expect(fake.rows).toEqual([expect.objectContaining({ key: "local:artist|song" })]);
    });

    it("keeps the album cover end to end, and finds it once per song", async () => {
        fake.cover = "https://i.scdn.co/image/abc";
        await reportLocalMusic("ada", { track: SONG }, NOW);
        expect(fake.rows[0]?.imageUrl).toBe("https://i.scdn.co/image/abc");
        const shown = await activitiesFor(VIEWER, ["ada"], NOW);
        expect(shown.get("ada")?.map((card) => card.imageUrl)).toContain(
            "https://i.scdn.co/image/abc"
        );
        await reportLocalMusic("ada", { track: SONG }, new Date(NOW.getTime() + 5_000));
        expect(fake.coverAsked).toHaveLength(1);
        expect(fake.rows[0]?.imageUrl).toBe("https://i.scdn.co/image/abc");
    });

    it("still stores a song when no cover can be found", async () => {
        await reportLocalMusic("ada", { track: SONG }, NOW);
        expect(fake.rows[0]?.imageUrl).toBeNull();
    });

    it("follows a track change: over a Last.fm row, and over a linked song whose end has passed", async () => {
        fake.rows.push({
            ...linked("ada", new Date(NOW.getTime() + 60_000)),
            key: "lastfm:artist|old",
            name: "Old"
        });
        expect(await reportLocalMusic("ada", { track: SONG }, NOW)).toEqual({ shown: true });
        expect(fake.rows).toEqual([expect.objectContaining({ key: "local:artist|song" })]);

        fake.rows = [
            {
                ...linked("ada", new Date(NOW.getTime() + 60_000)),
                endsAt: new Date(NOW.getTime() - 1_000)
            }
        ];
        expect(await reportLocalMusic("ada", { track: SONG }, NOW)).toEqual({ shown: true });
        expect(fake.rows).toEqual([expect.objectContaining({ key: "local:artist|song" })]);
    });

    it("still refuses while the linked song has not ended", async () => {
        fake.rows.push({
            ...linked("ada", new Date(NOW.getTime() + 60_000)),
            endsAt: new Date(NOW.getTime() + 30_000)
        });
        expect(await reportLocalMusic("ada", { track: SONG }, NOW)).toEqual({
            shown: false,
            reason: "linked"
        });
    });

    it("clears only its own song when nothing plays", async () => {
        fake.rows.push(linked("ada", new Date(NOW.getTime() + 60_000)));
        expect(await reportLocalMusic("ada", { track: null }, NOW)).toEqual({
            shown: false,
            reason: "none"
        });
        expect(fake.rows).toHaveLength(1);

        await reportLocalMusic("bob", { track: SONG }, NOW);
        await reportLocalMusic("bob", { track: null }, NOW);
        expect(fake.rows.filter((row) => row.userId === "bob")).toHaveLength(0);
    });

    it("clears its song and stores nothing with the Spotify switch off", async () => {
        await reportLocalMusic("ada", { track: SONG }, NOW);
        fake.settings.set("ada", { ...defaults(), spotify: false });
        expect(await reportLocalMusic("ada", { track: SONG }, NOW)).toEqual({
            shown: false,
            reason: "off"
        });
        expect(fake.rows).toHaveLength(0);
    });

    it("reads a report with a field it cannot use as the song without it", () => {
        const parsed = core.musicReportSchema.parse({
            track: { title: " Song ", artist: "Artist", album: "", positionMs: -1, app: "spotify" }
        });
        expect(parsed).toEqual({ track: { title: "Song", artist: "Artist", app: "spotify" } });
        expect(
            core.musicReportSchema.safeParse({ track: { ...SONG, app: "itunes" } }).success
        ).toBe(false);
        expect(
            core.musicReportSchema.safeParse({ track: { ...SONG, title: "a\u0007b" } }).success
        ).toBe(false);
    });
});

describe("one game whatever program or name a desktop app sends (BUG-0386)", () => {
    const FORTNITE = "fortniteclient-win64-shipping.exe";
    const seenOf = (user: string) =>
        JSON.parse(String(fake.settings.get(user)?.seenGames)) as { key: string; name: string }[];

    it("lists Fortnite once, under the game's name, from what old and new apps send", async () => {
        // New app: the client, by the list. Old apps: the anti-cheat build or
        // the launcher named after Epic's folder.
        await reportGame("ada", game(FORTNITE, "Fortnite"), NOW);
        await reportGame(
            "ada",
            game("fortniteclient-win64-shipping_eac_eos.exe", "FortniteGame"),
            new Date(NOW.getTime() + 60_000)
        );
        await reportGame(
            "ada",
            game("fortnitelauncher.exe", "FortniteGame"),
            new Date(NOW.getTime() + 120_000)
        );
        expect(seenOf("ada")).toEqual([
            expect.objectContaining({ key: FORTNITE, name: "Fortnite" })
        ]);
        expect(fake.rows).toEqual([expect.objectContaining({ key: FORTNITE, name: "Fortnite" })]);
        // Every playtime write lands on the one row.
        expect(fake.playtime.map((values) => [values[1], values[2]])).toEqual([
            [FORTNITE, "Fortnite"],
            [FORTNITE, "Fortnite"],
            [FORTNITE, "Fortnite"]
        ]);
    });

    it("folds an unlisted game's second program into the one already remembered by name", async () => {
        await reportGame("ada", game("hades2.exe", "Hades II"), NOW);
        await reportGame(
            "ada",
            game("hades2_launcher.exe", "Hades II"),
            new Date(NOW.getTime() + 60_000)
        );
        expect(seenOf("ada")).toEqual([
            expect.objectContaining({ key: "hades2.exe", name: "Hades II" })
        ]);
        expect(fake.rows[0]).toMatchObject({ key: "hades2.exe" });
    });

    it("keeps a game hidden under any of its programs hidden, from an old app's report too", async () => {
        fake.settings.set("ada", { ...defaults(), hiddenGames: '["fortnitelauncher.exe"]' });
        expect(await reportGame("ada", game(FORTNITE, "Fortnite"), NOW)).toEqual({
            shown: false,
            reason: "hidden"
        });
        fake.settings.set("ada", { ...defaults(), hiddenGames: `["${FORTNITE}"]` });
        expect(
            await reportGame(
                "ada",
                game("fortniteclient-win64-shipping_be.exe", "FortniteGame"),
                NOW
            )
        ).toEqual({ shown: false, reason: "hidden" });
        expect(fake.rows).toHaveLength(0);
    });

    it("moves a hide to the key its game is folded into", async () => {
        fake.settings.set("ada", {
            ...defaults(),
            hiddenGames: '["hades2_launcher.exe"]',
            seenGames: JSON.stringify([
                {
                    key: "hades2_launcher.exe",
                    name: "Hades II",
                    seenAt: "2026-09-20T00:00:00.000Z"
                },
                { key: "hades2.exe", name: "Hades II", seenAt: "2026-09-10T00:00:00.000Z" }
            ])
        });
        expect(await reportGame("ada", game("hades2.exe", "Hades II"), NOW)).toEqual({
            shown: false,
            reason: "hidden"
        });
        expect(seenOf("ada")).toHaveLength(1);
        expect(JSON.parse(String(fake.settings.get("ada")?.hiddenGames))).toEqual([
            seenOf("ada")[0]?.key
        ]);
    });

    it("keeps the name somebody gave a listed program themselves", async () => {
        fake.settings.set("ada", {
            ...defaults(),
            customGames: JSON.stringify([{ executable: FORTNITE, name: "Mine" }])
        });
        await reportGame("ada", game(FORTNITE, "Mine"), NOW);
        expect(fake.rows[0]).toMatchObject({ key: FORTNITE, name: "Mine" });
    });

    it("hides a live card stored under another program of a hidden game", async () => {
        fake.settings.set("ada", { ...defaults(), hiddenGames: `["${FORTNITE}"]` });
        fake.rows.push({
            userId: "ada",
            source: "game",
            key: "fortnitelauncher.exe",
            name: "FortniteGame",
            details: "",
            state: "",
            imageUrl: null,
            linkUrl: null,
            startedAt: NOW,
            endsAt: null,
            expiresAt: new Date(NOW.getTime() + 60_000)
        });
        expect((await activitiesFor(VIEWER, ["ada"], NOW)).get("ada") ?? []).toHaveLength(0);
    });
});

describe("which game a computer's report puts on the card", () => {
    const WALLPAPER = { key: "wallpaper64.exe", name: "Wallpaper Engine", store: "steam:431960" };
    const DATA_CENTER = {
        key: "datacentertycoon.exe",
        name: "Data Center Tycoon",
        store: "steam:2000001"
    };
    const started = "2026-09-28T11:00:00.000Z";
    const shown = () => fake.rows.filter((row) => row.source === "game").map((row) => row.name);

    it("never shows ambient software, even alone, and clears what an older app left", async () => {
        await reportGame("ada", { game: { ...DATA_CENTER, startedAt: started } }, NOW);
        const outcome = await reportGame(
            "ada",
            { game: { ...WALLPAPER, startedAt: started } },
            NOW
        );
        expect(outcome).toEqual({ shown: false, reason: "none" });
        expect(shown()).toEqual([]);
    });

    it("shows the game an older app's report hid behind ambient software", async () => {
        await reportGame(
            "ada",
            { game: { ...WALLPAPER, startedAt: started, also: [DATA_CENTER] } },
            NOW
        );
        expect(shown()).toEqual(["Data Center Tycoon"]);
        // It is the one timed, not the wallpaper.
        expect(fake.playtime.at(-1)).toContain("Data Center Tycoon");
    });

    it("prefers a game over software its store lists as an application", async () => {
        fake.kinds["steam:2000009"] = "app";
        fake.kinds["steam:2000001"] = "game";
        await reportGame(
            "ada",
            {
                game: {
                    key: "toolbox.exe",
                    name: "Toolbox",
                    store: "steam:2000009",
                    startedAt: started,
                    also: [DATA_CENTER]
                }
            },
            NOW
        );
        expect(shown()).toEqual(["Data Center Tycoon"]);
    });

    it("keeps the app's own order between two games, and shows software when it is all there is", async () => {
        await reportGame(
            "ada",
            {
                game: {
                    ...DATA_CENTER,
                    startedAt: started,
                    also: [{ key: "celeste.exe", name: "Celeste" }]
                }
            },
            NOW
        );
        expect(shown()).toEqual(["Data Center Tycoon"]);
        fake.rows = [];
        fake.kinds["steam:2000009"] = "app";
        await reportGame(
            "ada",
            {
                game: {
                    key: "toolbox.exe",
                    name: "Toolbox",
                    store: "steam:2000009",
                    startedAt: started
                }
            },
            NOW
        );
        expect(shown()).toEqual(["Toolbox"]);
    });

    it("shows the next game when the first is hidden, and nothing when all are", async () => {
        fake.settings.set("ada", {
            ...defaults(),
            hiddenGames: JSON.stringify(["datacentertycoon.exe"])
        });
        const report = {
            game: {
                ...DATA_CENTER,
                startedAt: started,
                also: [{ key: "celeste.exe", name: "Celeste" }]
            }
        };
        await reportGame("ada", report, NOW);
        expect(shown()).toEqual(["Celeste"]);
        fake.rows = [];
        fake.settings.set("ada", {
            ...defaults(),
            hiddenGames: JSON.stringify(["datacentertycoon.exe", "celeste.exe"])
        });
        expect((await reportGame("ada", report, NOW)).reason).toBe("hidden");
        expect(shown()).toEqual([]);
    });

    it("never draws an ambient row a reader's older report stored", async () => {
        fake.rows.push({
            userId: "ada",
            source: "game",
            key: "wallpaper64.exe",
            name: "Wallpaper Engine",
            details: "",
            state: "",
            imageUrl: null,
            linkUrl: null,
            startedAt: new Date(NOW.getTime() - 60_000),
            endsAt: null,
            expiresAt: new Date(NOW.getTime() + 60_000)
        });
        expect((await activitiesFor(VIEWER, ["ada"], NOW)).get("ada") ?? []).toEqual([]);
    });
});
