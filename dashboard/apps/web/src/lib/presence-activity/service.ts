/**
 * What somebody is doing, written by the things that observe it and read for the
 * faces that show it.
 *
 * Writers: the desktop app (a game running, or the song its Spotify app is
 * playing), the music service poll (a track playing). Each owns one row per
 * account, replaced as it changes; a linked music account outranks the desktop
 * app's reading of the same source. The game
 * servers app is a reader-side source instead - it already records who is on,
 * so a Minecraft session is looked up rather than copied here.
 *
 * Reading applies everything a reader is owed, in one place, so no screen can
 * forget a part of it: the `activity` audience, the master and per-source
 * switches, the hidden games, and each row's own lapse. The caller has already
 * decided the person is visibly here - see `presenceFor`, which only asks about
 * people it is not drawing as offline.
 *
 * A change is announced (`announceActivity`) only when it is one a reader would
 * see - a new game, the next song, a seek - never on the heartbeat that merely
 * keeps a row alive, which is most writes.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { announceActivity } from "./live";
import { allowedBy } from "@/lib/privacy-service";
import { can } from "@polaris/auth";
import { callActivityGames, playingNowFor } from "@/lib/app-extensions/registry";
import { getUserLocale } from "@/lib/i18n/locale-service";
import { isAppInstalled } from "@/lib/apps/install-presence";
import { sessionHref } from "@/lib/chat/activity-card";
import { MAX_PLAYERS, PASS_TTL_MS } from "@/lib/chat/call-activity";
import { isGameAway } from "@/lib/chat/game-away";
import {
    activitySettingsFor,
    activitySettingsOf,
    customKeysOf,
    rememberSeenGame
} from "./settings";
import { artRefsOfReports, warmPicture } from "./game-art";
import { activityKindOf, artRoute, refOfArtRoute } from "./game-art-sources";
import { nameRefOf } from "./game-art-lookup";
import { genericGameNameSql } from "./generic-games-sql";
import { pickGame } from "./game-choice";
import { LOCAL_KEY_PREFIX, isLastfmKey, isLocalKey } from "@/lib/connections/spotify-search";
import { findSpotifyCover } from "@/lib/connections/spotify";

/**
 * What each running game's store says it is, read from the picture cache that
 * reporting it already filled: one query for every row, never a call to Steam.
 */
async function gameKindsOf(
    rows: readonly { source: string; imageUrl: string | null }[]
): Promise<Map<string, string | null>> {
    const refs = [
        ...new Set(
            rows
                .filter((row) => row.source === "game")
                .map((row) => refOfArtRoute(row.imageUrl))
                .filter((ref): ref is string => ref !== null)
        )
    ];
    return kindsOfRefs(refs);
}

/** The kind each store id was kept as, in one query. */
async function kindsOfRefs(refs: readonly string[]): Promise<Map<string, string | null>> {
    if (refs.length === 0) return new Map();
    try {
        const kept = await prisma.gameArt.findMany({
            where: { ref: { in: [...refs] } },
            select: { ref: true, kind: true }
        });
        return new Map(kept.map((row) => [row.ref, row.kind]));
    } catch {
        // No classification is a game: nothing is lost by not knowing.
        return new Map();
    }
}

function kindOf(kinds: ReadonlyMap<string, string | null>, imageUrl: string | null) {
    const ref = refOfArtRoute(imageUrl);
    return activityKindOf(ref, ref ? kinds.get(ref) : null);
}

/** The sources that are stored here rather than looked up. */
export type StoredSource = Extract<core.ActivitySource, "spotify" | "game">;

/**
 * How long a reported game is believed without being reported again.
 *
 * The desktop app says it again every minute while the game runs, so three is
 * two missed reports - a network blip - before "Playing" goes away, and a
 * computer that was switched off stops claiming anything within three minutes.
 */
export const GAME_REPORT_TTL_MS = 3 * 60_000;

/** The furthest back a reported start may be. A claim of a game running for a
 *  month is a clock that is wrong, and a week is past any real session. */
const OLDEST_START_MS = 7 * 24 * 60 * 60_000;

/** How far a start may move before it is news rather than two clocks
 *  disagreeing: past this, a track was sought, or a game restarted. */
const START_DRIFT_MS = 5_000;

/** One activity as it is stored. */
export interface StoredActivity {
    readonly key: string;
    readonly name: string;
    readonly details?: string;
    readonly state?: string;
    readonly imageUrl?: string | null;
    readonly linkUrl?: string | null;
    readonly startedAt: Date;
    readonly endsAt?: Date | null;
}

/**
 * Whether a reader would see a difference between these two.
 *
 * The lapse is not part of it - pushing it forward is the heartbeat - and a
 * start that moved by a few seconds is two clocks, not a seek.
 */
export function activityChanged(
    before: {
        key: string;
        name: string;
        details: string;
        state: string;
        imageUrl: string | null;
        startedAt: Date;
        expiresAt: Date;
    } | null,
    next: StoredActivity,
    now: Date
): boolean {
    if (!before || before.expiresAt <= now) return true;
    return (
        before.key !== next.key ||
        before.name !== next.name ||
        before.details !== (next.details ?? "") ||
        before.state !== (next.state ?? "") ||
        before.imageUrl !== (next.imageUrl ?? null) ||
        Math.abs(before.startedAt.getTime() - next.startedAt.getTime()) > START_DRIFT_MS
    );
}

/**
 * Write what somebody is doing from one source, and announce it when it is news.
 * Answers whether it was.
 */
export async function putActivity(
    userId: string,
    source: StoredSource,
    next: StoredActivity,
    expiresAt: Date,
    now: Date = new Date()
): Promise<boolean> {
    const before = await prisma.userActivity.findUnique({
        where: { userId_source: { userId, source } },
        select: {
            key: true,
            name: true,
            details: true,
            state: true,
            imageUrl: true,
            startedAt: true,
            expiresAt: true
        }
    });
    const data = {
        key: next.key,
        name: next.name,
        details: next.details ?? "",
        state: next.state ?? "",
        imageUrl: next.imageUrl ?? null,
        linkUrl: next.linkUrl ?? null,
        startedAt: next.startedAt,
        endsAt: next.endsAt ?? null,
        expiresAt
    };
    await prisma.userActivity.upsert({
        where: { userId_source: { userId, source } },
        create: { userId, source, ...data },
        update: data
    });
    const news = activityChanged(before, next, now);
    if (news) await announceActivity([userId]);
    return news;
}

/**
 * Stop showing one source. Announced only when there was something showing.
 *
 * `spare` leaves a row whose key starts with it alone: a linked account's poll
 * that finds nothing playing must not wipe the song the desktop app is reading
 * from the computer, which may be playing where the account cannot see it.
 */
export async function clearActivity(
    userId: string,
    source: StoredSource,
    now: Date = new Date(),
    spare?: string
): Promise<void> {
    const row = await prisma.userActivity.findUnique({
        where: { userId_source: { userId, source } },
        select: { expiresAt: true, key: true }
    });
    if (!row) return;
    if (spare && row.key.startsWith(spare)) return;
    const gone = await prisma.userActivity.deleteMany({
        where: {
            userId,
            source,
            expiresAt: row.expiresAt,
            ...(spare ? { NOT: { key: { startsWith: spare } } } : {})
        }
    });
    // A row already past its lapse is tidied too, silently: no reader was being
    // shown it.
    if (gone.count > 0 && row.expiresAt > now) await announceActivity([userId]);
}

/** What happened to a report from the desktop app. */
export interface GameReportOutcome {
    /** Whether it is being shown to anybody. */
    readonly shown: boolean;
    /** Why not, in the words the desktop app shows its owner. */
    readonly reason?: "none" | "off" | "hidden";
}

/**
 * A report from the desktop app: this game is running, or nothing is.
 *
 * A game is remembered while games are shared at all - shown or hidden - so it
 * can be hidden (or shown again) by name from the settings screen after it has
 * been closed. With sharing off nothing is kept: somebody who said "do not share
 * my games" did not ask for a list of them either. What the switches say is
 * applied here as well as on read: a game that is hidden is never stored, so it
 * cannot surface through anything that forgets to check.
 */
export async function reportGame(
    userId: string,
    report: core.GameReport,
    now: Date = new Date()
): Promise<GameReportOutcome> {
    // A folder's or a runtime's name ("bin") is nothing running; the schema
    // already reads it so, and this holds for a caller that skipped it. So is
    // software that only runs beside what somebody does (a live wallpaper).
    const running = (report.game ? [report.game, ...(report.game.also ?? [])] : []).filter(
        (entry) => !core.isGenericGameName(entry.name) && !core.isAmbientGame(entry)
    );
    if (running.length === 0) {
        await clearActivity(userId, "game", now);
        return { shown: false, reason: "none" };
    }
    const { settings, seenGames } = await activitySettingsOf(userId);
    if (!core.activitySourceOn(settings, "game")) {
        await clearActivity(userId, "game", now);
        return { shown: false, reason: "off" };
    }
    // One game is one key and one name, whichever of its programs or names this
    // desktop app sent - an older one sends whatever it saw - so it is listed,
    // hidden and timed as one.
    const custom = customKeysOf(settings);
    const known = running.map((entry) => ({
        entry,
        identity: core.identifyGame(entry, seenGames, custom)
    }));
    const reportedArts = await artRefsOfReports(
        known.map(({ entry, identity }) => ({ key: identity.key, reported: entry.store }))
    ).catch(() => known.map(() => null));
    const arts = await Promise.all(
        known.map(async ({ identity }, index) => reportedArts[index] ?? nameRefOf(identity.name))
    );
    const kinds = await kindsOfRefs(arts.filter((art): art is string => art !== null));
    const options = known.map((one, index) => ({
        ...one,
        art: arts[index] ?? null,
        hidden: core.isGameHidden(settings.hiddenGames, one.entry, one.identity)
    }));
    const chosen = pickGame(
        options.map((one) => ({
            game: one,
            hidden: one.hidden,
            kind: activityKindOf(one.art, one.art ? kinds.get(one.art) : null)
        }))
    );
    // What is shown is remembered, and so is a game hidden by name (the first
    // running), so it can be shown again from settings after it has closed.
    const first = options[0];
    if (chosen) await rememberSeenGame(userId, chosen.identity, now);
    else if (first) await rememberSeenGame(userId, first.identity, now);
    if (!chosen) {
        await clearActivity(userId, "game", now);
        return { shown: false, reason: "hidden" };
    }
    const { entry: game, identity, art } = chosen;
    // The app dates the program it put first. Another one it listed beside it
    // keeps the time it was first shown here, or starts now.
    const primary = report.game !== null && game === report.game;
    const shownBefore = primary
        ? null
        : await prisma.userActivity.findUnique({
              where: { userId_source: { userId, source: "game" } },
              select: { key: true, startedAt: true, expiresAt: true }
          });
    const claimed = primary
        ? Date.parse(report.game?.startedAt ?? "")
        : shownBefore?.key === identity.key && shownBefore.expiresAt > now
          ? shownBefore.startedAt.getTime()
          : now.getTime();
    const startedAt = new Date(
        Math.min(now.getTime(), Math.max(now.getTime() - OLDEST_START_MS, claimed))
    );
    // The picture is the store's, fetched by this server: the report names the
    // game's store id at most, never an image.
    if (art) warmPicture(art);
    await Promise.all([
        putActivity(
            userId,
            "game",
            {
                key: identity.key,
                name: identity.name,
                startedAt,
                imageUrl: art ? artRoute(art) : null
            },
            new Date(now.getTime() + GAME_REPORT_TTL_MS),
            now
        ),
        addPlaytime(userId, identity.key, identity.name, now)
    ]);
    return { shown: true };
}

/** What happened to a song the desktop app read from the computer. */
export interface MusicReportOutcome {
    readonly shown: boolean;
    /** Why not: nothing playing, music sharing off, or a linked account
     *  already showing what this person listens to. */
    readonly reason?: "none" | "off" | "linked";
}

/** Clear the desktop app's song, leaving a linked account's alone. */
async function clearLocalMusic(userId: string, now: Date): Promise<void> {
    const row = await prisma.userActivity.findUnique({
        where: { userId_source: { userId, source: "spotify" } },
        select: { key: true }
    });
    if (row && isLocalKey(row.key)) await clearActivity(userId, "spotify", now);
}

/**
 * A report from the desktop app: this song is playing in the Spotify app on the
 * computer, or nothing is - the way Discord shows Spotify from the installed app
 * with no account linked.
 *
 * It is stored as the same `spotify` row a linked account writes, under a
 * `local:` key, so every reader applies the same Spotify switch and nothing is
 * shown twice. A linked account wins: a live song from it is never replaced
 * here, and its poll replaces this one (and spares it when it finds nothing).
 */
export async function reportLocalMusic(
    userId: string,
    report: core.MusicReport,
    now: Date = new Date()
): Promise<MusicReportOutcome> {
    const track = report.track;
    if (!track) {
        await clearLocalMusic(userId, now);
        return { shown: false, reason: "none" };
    }
    const { settings } = await activitySettingsOf(userId);
    if (!core.activitySourceOn(settings, "spotify")) {
        await clearLocalMusic(userId, now);
        return { shown: false, reason: "off" };
    }
    const current = await prisma.userActivity.findUnique({
        where: { userId_source: { userId, source: "spotify" } },
        select: { key: true, expiresAt: true, endsAt: true, imageUrl: true }
    });
    // A song of the linked account is believed only until its own end: past it
    // the account's poll has not yet caught the next song, and the computer is
    // the fresher witness. Last.fm's rows (no end, lag behind) always yield.
    if (
        current &&
        current.expiresAt > now &&
        !isLocalKey(current.key) &&
        !isLastfmKey(current.key) &&
        (current.endsAt === null || current.endsAt > now)
    )
        return { shown: false, reason: "linked" };
    const duration = track.durationMs;
    // The computer's position is only believed inside the song it is in.
    const position =
        track.positionMs === undefined
            ? 0
            : duration === undefined
              ? track.positionMs
              : Math.min(track.positionMs, duration);
    const startedAt = new Date(now.getTime() - position);
    const key =
        `${LOCAL_KEY_PREFIX}${track.artist.toLowerCase()}|${track.title.toLowerCase()}`.slice(
            0,
            500
        );
    // The report carries no cover: keep the one stored for this same song, else
    // look it up by title and artist.
    const imageUrl =
        current?.key === key && current.imageUrl
            ? current.imageUrl
            : await findSpotifyCover(track.title, track.artist, now.getTime());
    await putActivity(
        userId,
        "spotify",
        {
            key,
            name: track.title,
            details: track.artist,
            state: track.album ?? "",
            imageUrl,
            linkUrl: null,
            startedAt,
            endsAt: duration === undefined ? null : new Date(startedAt.getTime() + duration)
        },
        new Date(now.getTime() + GAME_REPORT_TTL_MS),
        now
    );
    return { shown: true };
}

/**
 * Delete the live cards of games stored under a folder's or a runtime's name
 * ("bin", "java", `core.isGenericGameName`), which older desktop apps reported
 * before the name was checked. A card is transient - the next report replaces
 * it - so nothing is lost. The playtime kept per game (`UserGameTime`) is never
 * deleted: those rows are left out wherever they are read instead (Recent
 * activity, the playtime badges), and a game that was misnamed takes its own
 * name back the next time a fixed desktop app reports its program.
 *
 * Idempotent and run at every start, so an install that skipped versions is
 * cleaned the same. Matched in the database on the same list and pattern the
 * check uses (`genericGameNameSql`), so it reads only the rows it deletes.
 */
export async function purgeGenericGames(): Promise<{ activities: number }> {
    const activities = await prisma.$executeRaw`
        DELETE FROM "UserActivity" WHERE "source" = 'game' AND ${genericGameNameSql()}`;
    return { activities };
}

/**
 * Add the time since this game's last report to its playtime, in one statement
 * so two reports racing each other cannot both count the same minutes.
 *
 * A gap longer than a report's lapse is the game having been closed and opened
 * again - or the computer asleep - so it adds nothing; the first report of a
 * session only starts the clock. A clock that went backwards adds nothing either.
 *
 * The first report of a new year also notes what the total was when the old one
 * ended, which the year in review reads once January has begun.
 */
export async function addPlaytime(
    userId: string,
    key: string,
    name: string,
    now: Date = new Date()
): Promise<void> {
    const lapse = GAME_REPORT_TTL_MS / 1000;
    await prisma.$executeRaw`
        INSERT INTO "UserGameTime" ("userId", "key", "name", "seconds", "lastReportAt")
        VALUES (${userId}::uuid, ${key}, ${name}, 0, ${now})
        ON CONFLICT ("userId", "key") DO UPDATE SET
            "seconds" = "UserGameTime"."seconds" + CASE
                WHEN EXCLUDED."lastReportAt" > "UserGameTime"."lastReportAt"
                 AND EXTRACT(EPOCH FROM (EXCLUDED."lastReportAt" - "UserGameTime"."lastReportAt")) <= ${lapse}
                THEN FLOOR(EXTRACT(EPOCH FROM (EXCLUDED."lastReportAt" - "UserGameTime"."lastReportAt")))::int
                ELSE 0
            END,
            "closedYear" = CASE
                WHEN EXTRACT(YEAR FROM EXCLUDED."lastReportAt") > EXTRACT(YEAR FROM "UserGameTime"."lastReportAt")
                THEN EXTRACT(YEAR FROM "UserGameTime"."lastReportAt")::int
                ELSE "UserGameTime"."closedYear"
            END,
            "closedSeconds" = CASE
                WHEN EXTRACT(YEAR FROM EXCLUDED."lastReportAt") > EXTRACT(YEAR FROM "UserGameTime"."lastReportAt")
                THEN "UserGameTime"."seconds"
                ELSE "UserGameTime"."closedSeconds"
            END,
            "lastReportAt" = GREATEST(EXCLUDED."lastReportAt", "UserGameTime"."lastReportAt"),
            "name" = EXCLUDED."name"`;
}

/** Which of these people let this reader see one source of theirs at all,
 *  whether or not anything is on it right now. */
export async function sourceSharedWith(
    viewer: { id: string; isAdmin: boolean },
    ids: readonly string[],
    source: core.ActivitySource
): Promise<Set<string>> {
    const allowed = [...(await allowedBy(viewer, "activity", ids))];
    const settings = await activitySettingsFor(allowed);
    return new Set(
        allowed.filter((id) =>
            core.activitySourceOn(settings.get(id) ?? core.DEFAULT_ACTIVITY_SETTINGS, source)
        )
    );
}

/** The order cards are drawn in: a game before music, as people expect. */
const ORDER: Record<core.ActivitySource, number> = { minecraft: 0, game: 1, spotify: 2 };

/**
 * What each of these people is doing, as this reader may be told.
 *
 * Asked about people the caller is drawing as here, and about those offline by
 * their sessions alone, whom a Minecraft server here can still show as around.
 * Somebody invisible or hidden from this reader is never passed: that rule
 * lives in the caller because it is the one that decided the dot.
 */
export async function activitiesFor(
    viewer: { id: string; isAdmin: boolean },
    ids: readonly string[],
    now: Date = new Date()
): Promise<Map<string, core.ActivityView[]>> {
    const answer = new Map<string, core.ActivityView[]>();
    const wanted = [...new Set(ids.filter(Boolean))];
    if (wanted.length === 0) return answer;

    const allowed = await allowedBy(viewer, "activity", wanted);
    const shown = wanted.filter((id) => allowed.has(id));
    if (shown.length === 0) return answer;

    const settings = await activitySettingsFor(shown);
    const sharing = shown.filter((id) => settings.get(id)?.share ?? true);
    if (sharing.length === 0) return answer;
    const onMinecraft = sharing.filter((id) =>
        core.activitySourceOn(settings.get(id) ?? core.DEFAULT_ACTIVITY_SETTINGS, "minecraft")
    );

    const [rows, playing, together] = await Promise.all([
        prisma.userActivity.findMany({
            where: { userId: { in: sharing }, expiresAt: { gt: now } },
            select: {
                userId: true,
                source: true,
                key: true,
                name: true,
                details: true,
                state: true,
                imageUrl: true,
                linkUrl: true,
                startedAt: true,
                endsAt: true
            }
        }),
        playingNowFor(onMinecraft).catch(() => new Map()),
        playingTogetherFor(
            viewer,
            sharing.filter((id) =>
                core.activitySourceOn(settings.get(id) ?? core.DEFAULT_ACTIVITY_SETTINGS, "game")
            ),
            now
        ).catch(() => new Map<string, core.ActivityView>())
    ]);
    for (const [userId, view] of together) push(answer, userId, view);
    const kinds = await gameKindsOf(rows);

    for (const row of rows) {
        const source = row.source as core.ActivitySource;
        if (source !== "spotify" && source !== "game") continue;
        const own = settings.get(row.userId) ?? core.DEFAULT_ACTIVITY_SETTINGS;
        if (!core.activitySourceOn(own, source)) continue;
        if (source === "game" && core.isGameHidden(own.hiddenGames, row)) continue;
        // Stored by an older desktop app before such names were refused.
        if (source === "game" && core.isGenericGameName(row.name)) continue;
        // Stored before ambient software (a live wallpaper) stopped being reported.
        if (
            source === "game" &&
            core.isAmbientGame({ key: row.key, name: row.name, store: refOfArtRoute(row.imageUrl) })
        )
            continue;
        push(answer, row.userId, {
            source,
            key: row.key,
            name: row.name,
            details: row.details,
            state: row.state,
            imageUrl: row.imageUrl,
            linkUrl: row.linkUrl,
            startedAt: row.startedAt.toISOString(),
            endsAt: row.endsAt?.toISOString() ?? null,
            ...(source === "game" && kindOf(kinds, row.imageUrl) === "app"
                ? { kind: "app" as const }
                : {})
        });
    }
    for (const [userId, visit] of playing) {
        push(answer, userId, {
            source: "minecraft",
            key: `server:${visit.server}`,
            name: visit.game,
            details: visit.server,
            state: "",
            imageUrl: visit.imageUrl ?? null,
            linkUrl: null,
            startedAt: visit.since.toISOString(),
            endsAt: null,
            gameId: visit.gameId ?? null
        });
    }
    for (const [userId, list] of answer) {
        // Playing Minecraft on a server here is also Minecraft running on their
        // computer, and one person playing one game is one card - the one that
        // knows which server.
        const onServer = new Set(
            list
                .filter((view) => view.source === "minecraft")
                .map((view) => view.name.toLowerCase())
        );
        const kept = list.filter(
            (view) => view.source !== "game" || !onServer.has(view.name.toLowerCase())
        );
        kept.sort((a, b) => ORDER[a.source] - ORDER[b.source]);
        answer.set(userId, kept);
    }
    return answer;
}

/**
 * Games played together here (the Games app's sessions, in a lobby or a call):
 * "Playing New York", with "Join game" for a reader who may join it - holding
 * `arcade.calls`, in the session's conversation or invited to it, and while it
 * has room. One query for the players, one for the reader's memberships.
 */
async function playingTogetherFor(
    viewer: { id: string; isAdmin: boolean },
    ids: readonly string[],
    now: Date
): Promise<Map<string, core.ActivityView>> {
    const found = new Map<string, core.ActivityView>();
    if (ids.length === 0 || !(await isAppInstalled("arcade"))) return found;
    const since = new Date(now.getTime() - PASS_TTL_MS);
    const rows = await prisma.arcadeSessionPlayer.findMany({
        where: {
            userId: { in: [...ids] },
            leftAt: null,
            seenAt: { gt: since },
            session: { endedAt: null }
        },
        select: {
            userId: true,
            joinedAt: true,
            session: {
                select: {
                    id: true,
                    meetingId: true,
                    channelId: true,
                    isPublic: true,
                    game: true,
                    _count: {
                        select: { players: { where: { leftAt: null, seenAt: { gt: since } } } }
                    },
                    invites: {
                        where: { userId: viewer.id, declinedAt: null, expiresAt: { gt: now } },
                        select: { userId: true },
                        take: 1
                    }
                }
            }
        },
        take: 200
    });
    if (rows.length === 0) return found;
    const [games, mayPlay, memberships] = await Promise.all([
        callActivityGames(await getUserLocale(viewer.id)),
        can(viewer.id, "arcade.calls"),
        prisma.chatChannelMember.findMany({
            where: {
                userId: viewer.id,
                channelId: {
                    in: [...new Set(rows.flatMap((row) => row.session.channelId ?? []))]
                }
            },
            select: { channelId: true }
        })
    ]);
    const member = new Set(memberships.map((row) => row.channelId));
    for (const row of rows) {
        const game = games.find((entry) => entry.id === row.session.game);
        if (!game || found.has(row.userId)) continue;
        const lobby = row.session.meetingId === null;
        const channelId = row.session.channelId;
        const reachable =
            (channelId !== null && member.has(channelId)) ||
            (lobby && (row.session.isPublic || row.session.invites.length > 0));
        const joinable =
            row.userId !== viewer.id &&
            mayPlay &&
            reachable &&
            row.session._count.players < MAX_PLAYERS;
        found.set(row.userId, {
            source: "game",
            key: `arcade:${row.session.id}`,
            name: game.name,
            details: "",
            state: "",
            imageUrl: null,
            linkUrl: null,
            startedAt: row.joinedAt.toISOString(),
            endsAt: null,
            joinUrl: joinable ? sessionHref(row.session) : null,
            idle: isGameAway(row.userId, now.getTime())
        });
    }
    return found;
}

function push(
    into: Map<string, core.ActivityView[]>,
    userId: string,
    view: core.ActivityView
): void {
    const list = into.get(userId);
    if (list) list.push(view);
    else into.set(userId, [view]);
}
