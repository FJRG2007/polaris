/**
 * Whether somebody shares what they are doing, and from where - read and written.
 *
 * No row is the defaults, as it is for every other privacy setting: an account
 * that never opened the screen has not asked for anything. The JSON lists are
 * read entry by entry (`readStoredList`), so one entry an older build wrote in a
 * shape this one does not accept costs that entry, never the whole hide list.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";

/** One account's settings, with the games its desktop app has seen. */
export interface ActivitySettingsView {
    readonly settings: core.ActivitySettings;
    readonly seenGames: readonly core.SeenGame[];
}

type Row = {
    share: boolean;
    spotify: boolean;
    games: boolean;
    minecraft: boolean;
    hiddenGames: string;
    customGames: string;
    seenGames: string;
};

const COLUMNS = {
    share: true,
    spotify: true,
    games: true,
    minecraft: true,
    hiddenGames: true,
    customGames: true,
    seenGames: true
} as const;

/** A stored row, as the schema reads it. */
export function settingsFromRow(row: Row | null | undefined): core.ActivitySettings {
    if (!row) return core.DEFAULT_ACTIVITY_SETTINGS;
    return {
        share: row.share,
        spotify: row.spotify,
        games: row.games,
        minecraft: row.minecraft,
        hiddenGames: core.readStoredList(row.hiddenGames, core.gameKeySchema),
        customGames: core.readStoredList(row.customGames, core.customGameSchema)
    };
}

/** The custom programs as a set, the way `identifyGame` asks for them. */
export function customKeysOf(settings: core.ActivitySettings): Set<string> {
    return new Set(settings.customGames.map((game) => game.executable));
}

export async function activitySettingsOf(userId: string): Promise<ActivitySettingsView> {
    const row = await prisma.userActivitySettings.findUnique({
        where: { userId },
        select: COLUMNS
    });
    const settings = settingsFromRow(row);
    // One entry per game even for a list an older build stored with one per
    // program ("Fortnite", "FortniteGame"); the start-up merge rewrites it.
    const seen = core.readStoredList(row?.seenGames, core.seenGameSchema);
    return { settings, seenGames: core.mergeSeenGames(seen, customKeysOf(settings)).seen };
}

/** Several accounts' settings at once, for a page of faces. Missing is defaults. */
export async function activitySettingsFor(
    userIds: readonly string[]
): Promise<Map<string, core.ActivitySettings>> {
    const wanted = [...new Set(userIds)];
    const found = new Map<string, core.ActivitySettings>();
    if (wanted.length === 0) return found;
    const rows = await prisma.userActivitySettings.findMany({
        where: { userId: { in: wanted } },
        select: { userId: true, ...COLUMNS }
    });
    const byId = new Map(rows.map((row) => [row.userId, row]));
    for (const userId of wanted) found.set(userId, settingsFromRow(byId.get(userId)));
    return found;
}

/** Save the whole set. Already validated by the caller's schema. */
export async function saveActivitySettings(
    userId: string,
    settings: core.ActivitySettings
): Promise<void> {
    const data = {
        share: settings.share,
        spotify: settings.spotify,
        games: settings.games,
        minecraft: settings.minecraft,
        hiddenGames: JSON.stringify(settings.hiddenGames),
        customGames: JSON.stringify(settings.customGames)
    };
    await prisma.userActivitySettings.upsert({
        where: { userId },
        create: { userId, ...data },
        update: data
    });
}

/**
 * Remember a game the desktop app saw, newest first, so it can be hidden by name
 * after it has been closed. `game` is already its identity (`identifyGame`), and
 * the list is folded to one entry per game as it is written; a hide saved under a
 * key the fold moved follows it, so a merged game somebody turned off stays off.
 *
 * Only written when it changes the list - a game already at the top is the
 * common case, and a write every minute of every session for it would be a
 * write for nothing.
 */
export async function rememberSeenGame(
    userId: string,
    game: { key: string; name: string },
    now: Date = new Date()
): Promise<void> {
    const row = await prisma.userActivitySettings.findUnique({
        where: { userId },
        select: { seenGames: true, hiddenGames: true, customGames: true }
    });
    const seen = core.readStoredList(row?.seenGames, core.seenGameSchema);
    const top = seen[0];
    // Already at the top: kept as it is, its time included.
    const atTop = top !== undefined && top.key === game.key && top.name === game.name;
    const custom = new Set(
        core
            .readStoredList(row?.customGames, core.customGameSchema)
            .map((entry) => entry.executable)
    );
    const { seen: merged, moved } = core.mergeSeenGames(
        atTop ? seen : [{ key: game.key, name: game.name, seenAt: now.toISOString() }, ...seen],
        custom
    );
    const next: core.SeenGame[] = merged.slice(0, core.MOST_SEEN_GAMES);
    const hidden = core.readStoredList(row?.hiddenGames, core.gameKeySchema);
    const rehidden = moved.size > 0 ? core.mergeHiddenGames(hidden, moved) : hidden;
    const seenGames = JSON.stringify(next);
    const hiddenChanged = JSON.stringify(rehidden) !== JSON.stringify(hidden);
    if (seenGames === JSON.stringify(seen) && !hiddenChanged) return;
    const data = { seenGames, ...(hiddenChanged ? { hiddenGames: JSON.stringify(rehidden) } : {}) };
    await prisma.userActivitySettings.upsert({
        where: { userId },
        create: { userId, ...data },
        update: data
    });
}
