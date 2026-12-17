/**
 * What somebody did lately, for the "Recent activity" list on their profile.
 *
 * Only what Polaris itself keeps a record of after it has ended: a visit to a
 * game server here (the game servers app's sessions, through its extension), a
 * game played together in the Games app, and a game the desktop app saw running.
 * The last is read from the playtime kept per game (`UserGameTime`), whose last
 * report is when it was last seen running: the `UserActivity` row that showed
 * "Playing" is deleted when the game closes, so it cannot be the record. A song
 * on a music service leaves nothing behind once it stops, so it is never listed
 * here, and nothing is guessed in its place.
 *
 * A desktop game still running is listed too, by when it was last reported: the
 * screens already show it under "Now" and leave it out of this list while it is
 * there (`RecentActivityList`), so it moves here by itself once it is closed.
 *
 * The same rules as what they are doing now (`activitiesFor`): the person's
 * `activity` audience, their switch for sharing at all, and the switch for each
 * source. On top of those, nothing at all while they have chosen to be
 * invisible: a visit that ended a minute ago would say they are around.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { activitySettingsFor } from "./settings";
import { allowedBy } from "@/lib/privacy-service";
import { getUserLocale } from "@/lib/i18n/locale-service";
import { isAppInstalled } from "@/lib/apps/install-presence";
import { callActivityGames, playedRecentlyFor } from "@/lib/app-extensions/registry";
import { artRefFor, artRoute } from "./game-art-sources";
import { nameRefOf } from "./game-art-lookup";
import { playedSecondsOf, totalSecondsByGame } from "./played";

/** How far back "recent" reaches. */
export const RECENT_WINDOW_MS = 90 * 24 * 60 * 60_000;
/** How many entries the list shows. */
export const RECENT_LIMIT = 5;
/** The most server visits read, so one game's "see all" can list its servers. */
const SERVER_LIMIT = 30;
/** The most ended Games app seats read to find the last few games. */
const MOST_ENDED_SEATS = 50;

/** One thing somebody did lately, as the list draws it. Dates are ISO. */
export interface RecentActivityView {
    readonly source: Extract<core.ActivitySource, "minecraft" | "game">;
    /** Stable per entry: one per server, one per game. */
    readonly key: string;
    /** The game, as people call it. */
    readonly name: string;
    /** The server it was played on, empty for a game played together. */
    readonly details: string;
    readonly imageUrl: string | null;
    readonly gameId: string | null;
    /** When it ended. */
    readonly endedAt: string;
    /** Total time played on their computer, in seconds; null when not known or under a minute. */
    readonly playedSeconds?: number | null;
    /** Every server it was played on, newest first, for the "see all" list. */
    readonly servers?: readonly RecentServerView[];
}

/** One server a game was played on. An empty name is play with no known server. */
export interface RecentServerView {
    readonly name: string;
    readonly endedAt: string;
}

type Visit = Awaited<ReturnType<typeof playedRecentlyFor>>[number];

export async function recentActivityFor(
    viewer: { id: string; isAdmin: boolean },
    personId: string,
    now: Date = new Date()
): Promise<RecentActivityView[]> {
    const self = viewer.id === personId;
    const [allowed, settings, person] = await Promise.all([
        self ? Promise.resolve(new Set([personId])) : allowedBy(viewer, "activity", [personId]),
        activitySettingsFor([personId]),
        prisma.user.findUnique({
            where: { id: personId },
            select: { presence: true, presenceUntil: true }
        })
    ]);
    if (!person || !allowed.has(personId)) return [];
    const own = settings.get(personId) ?? core.DEFAULT_ACTIVITY_SETTINGS;
    if (!own.share) return [];
    if (!self && invisible(person, now)) return [];

    const since = new Date(now.getTime() - RECENT_WINDOW_MS);
    const gamesOn = core.activitySourceOn(own, "game");
    const [servers, together, played] = await Promise.all([
        core.activitySourceOn(own, "minecraft")
            ? playedRecentlyFor(personId, since, SERVER_LIMIT)
            : Promise.resolve([]),
        gamesOn
            ? playedTogetherRecently(viewer.id, personId, since).catch(() => [])
            : Promise.resolve([]),
        gamesOn
            ? playedOnComputerRecently(personId, own.hiddenGames, since).catch(() => [])
            : Promise.resolve([])
    ]);
    // Minecraft on a server here is also Minecraft running on their computer,
    // and the visits are the entry that knows which servers: one game, one
    // entry, as the cards of what they are doing now are drawn.
    const onServer = new Set(servers.map((visit) => visit.game.toLowerCase()));

    const list: RecentActivityView[] = [
        ...visitEntries(servers, played),
        ...together,
        ...played.filter((entry) => !onServer.has(entry.name.toLowerCase()))
    ];
    return list.sort((a, b) => b.endedAt.localeCompare(a.endedAt)).slice(0, RECENT_LIMIT);
}

/**
 * One entry per game visited on a server here, however many servers it was:
 * the newest visit names it, and `servers` lists every one with when it was
 * last played. Play on their computer that no known server accounts for
 * (the same game, reported by the desktop app) is one more line, with no name.
 */
function visitEntries(
    visits: readonly Visit[],
    local: readonly RecentActivityView[]
): RecentActivityView[] {
    const byGame = new Map<string, Visit[]>();
    for (const visit of visits) {
        const key = visit.game.toLowerCase();
        byGame.set(key, [...(byGame.get(key) ?? []), visit]);
    }
    return [...byGame.entries()].flatMap(([game, group]) => {
        const sorted = [...group].sort((a, b) => b.endedAt.getTime() - a.endedAt.getTime());
        const [newest] = sorted;
        if (!newest) return [];
        const seen = new Set<string>();
        const servers: RecentServerView[] = [];
        for (const visit of sorted) {
            if (seen.has(visit.installedAppId)) continue;
            seen.add(visit.installedAppId);
            servers.push({ name: visit.server, endedAt: visit.endedAt.toISOString() });
        }
        const own = local
            .filter((entry) => entry.name.toLowerCase() === game)
            .sort((a, b) => b.endedAt.localeCompare(a.endedAt))[0];
        if (own) servers.push({ name: "", endedAt: own.endedAt });
        servers.sort((a, b) => b.endedAt.localeCompare(a.endedAt));
        return [
            {
                source: "minecraft" as const,
                key: `server:${newest.installedAppId}`,
                name: newest.game,
                details: newest.server,
                imageUrl: newest.imageUrl ?? null,
                gameId: newest.gameId ?? null,
                playedSeconds: own?.playedSeconds ?? null,
                endedAt: servers[0]?.endedAt ?? newest.endedAt.toISOString(),
                servers
            }
        ];
    });
}

/** Invisible by their own choice, and not yet past the time they set it for. */
function invisible(person: { presence: string; presenceUntil: Date | null }, now: Date): boolean {
    return (
        person.presence === "invisible" &&
        (person.presenceUntil === null || person.presenceUntil > now)
    );
}

/**
 * Games played together here that have ended, the last of each game. The game's
 * name is the catalog's, in the reader's language; a game no longer offered is
 * left out rather than shown by an id.
 */
async function playedTogetherRecently(
    viewerId: string,
    personId: string,
    since: Date
): Promise<RecentActivityView[]> {
    if (!(await isAppInstalled("arcade"))) return [];
    const seats = await prisma.arcadeSessionPlayer.findMany({
        where: { userId: personId, leftAt: { gte: since } },
        select: { leftAt: true, session: { select: { game: true } } },
        orderBy: { leftAt: "desc" },
        take: MOST_ENDED_SEATS
    });
    if (seats.length === 0) return [];
    const games = await callActivityGames(await getUserLocale(viewerId));
    const found: RecentActivityView[] = [];
    for (const seat of seats) {
        if (!seat.leftAt || found.some((entry) => entry.key === `arcade:${seat.session.game}`)) {
            continue;
        }
        const game = games.find((entry) => entry.id === seat.session.game);
        if (!game) continue;
        found.push({
            source: "game",
            key: `arcade:${seat.session.game}`,
            name: game.name,
            details: "",
            imageUrl: null,
            gameId: null,
            endedAt: seat.leftAt.toISOString()
        });
        if (found.length >= RECENT_LIMIT) break;
    }
    return found;
}

/**
 * Games the desktop app saw running, the last time each was reported. A game
 * hidden since is left out, as it is from what they are doing now. Its picture is
 * found as a report's is (`reportGame`): the curated store id, the one an earlier
 * report taught for the program, or the game's name to look up.
 */
async function playedOnComputerRecently(
    personId: string,
    hidden: readonly string[],
    since: Date
): Promise<RecentActivityView[]> {
    const stored = await prisma.userGameTime.findMany({
        where: {
            userId: personId,
            lastReportAt: { gte: since },
            // Every program of a hidden game, for a hide saved before its
            // programs were folded into one key.
            ...(hidden.length > 0 ? { key: { notIn: hidden.flatMap(core.gameProgramsOf) } } : {})
        },
        select: { key: true, name: true, seconds: true, lastReportAt: true },
        orderBy: { lastReportAt: "desc" },
        // Room for the Minecraft a server visit stands in for, which may have
        // been reported under more than one program, and for the rows an older
        // desktop app stored under a folder's name, left out below.
        take: RECENT_LIMIT * 4
    });
    // "bin", "java": a folder or runtime an older desktop app reported as a
    // game. The row is kept (it holds playtime) and left out here instead.
    // "Fortnite" and "FortniteGame": rows of one game (`identifyGame`) are one
    // entry, named by the game's listed name or the newest row (they arrive
    // newest first). New reports are stored under one key and the start-up
    // merge (`mergeDuplicateGames`) folds the old rows; this holds meanwhile.
    const seenGames = new Set<string>();
    const named = stored
        .filter((row) => !core.isGenericGameName(row.name) && !core.isAmbientGame(row))
        .map((row) => ({ ...row, name: core.identifyGame(row).name }));
    const playtime = totalSecondsByGame(named);
    const rows = named.filter((row) => {
        const game = row.name.trim().toLowerCase();
        if (seenGames.has(game)) return false;
        seenGames.add(game);
        return true;
    });
    if (rows.length === 0) return [];
    const learned = await prisma.gameArtKey
        .findMany({
            where: { key: { in: rows.map((row) => row.key) } },
            select: { key: true, ref: true }
        })
        .catch(() => []);
    const taught = new Map(learned.map((row) => [row.key, row.ref]));
    return rows.map((row) => {
        const art = artRefFor(row.key, null, taught.get(row.key)) ?? nameRefOf(row.name);
        return {
            source: "game" as const,
            key: `played:${row.key}`,
            name: row.name,
            details: "",
            imageUrl: art ? artRoute(art) : null,
            gameId: null,
            endedAt: row.lastReportAt.toISOString(),
            playedSeconds: playedSecondsOf(
                playtime.get(row.name.trim().toLowerCase()) ?? row.seconds
            )
        };
    });
}
