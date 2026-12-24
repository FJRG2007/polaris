/**
 * Fold the games stored once per program into one per game, for every account.
 *
 * Before games had one identity (`core.identifyGame`), each program a game ran
 * as, and each name a desktop app gave it, was a game of its own: Registered
 * games listed Fortnite as "Fortnite", "FortniteGame" and "FortniteGame" again,
 * each hidden on its own, each with its own playtime. Reports are stored under
 * one key now; this merges what was stored before:
 *
 * - the remembered games (`seenGames`): one entry per game, seen at the newest
 *   of its times;
 * - the hide list: every key moved to the one its game is kept under, so a game
 *   any of whose entries was turned off stays off;
 * - the playtime (`UserGameTime`): one row per game, its seconds the sum of the
 *   rows it replaces, its last report the newest of theirs, and its start and
 *   yearly closing totals theirs together. No second is dropped; the rows folded
 *   into another are deleted in the same transaction that adds their time to it.
 *
 * The programs somebody added themselves are left exactly as they are: the
 * desktop app looks for those files by name.
 *
 * Runs at start (`instrumentation-node.ts`), once per version of the games list
 * (`MERGE_MARK`): a list that learns a new program merges again. Every step is
 * idempotent, so a start interrupted half way finishes on the next.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { createHash } from "node:crypto";
import { getSetting, setSetting } from "@/lib/setting-store";
import { foldClosings, type PlaytimeTotal } from "./playtime-years";

/** Where the merge records the version of the games list it last ran for. */
export const MERGE_MARK = "activity.gamesMergedFor";

/** Raised when what a merge does changes, so every install runs it again. */
const MERGE_VERSION = 1;

/** Accounts read at once. */
const PAGE = 200;

/** The version of the games list a merge ran for. */
export function mergeFingerprint(): string {
    const list = createHash("sha256")
        .update(JSON.stringify([core.KNOWN_GAMES, core.GAME_ALIASES]))
        .digest("hex");
    return `${MERGE_VERSION}:${list.slice(0, 16)}`;
}

/** One playtime row, as it is stored. */
export interface PlaytimeRow extends PlaytimeTotal {
    readonly key: string;
    readonly name: string;
}

/** Rows folded into one: the row kept, the time it gains, and the rows it replaces. */
export interface PlaytimeMerge {
    readonly key: string;
    readonly name: string;
    /** Seconds of the replaced rows, added to the kept row's own. */
    readonly addSeconds: number;
    readonly lastReportAt: Date;
    /** When the oldest of the rows began. */
    readonly createdAt: Date;
    /** What all of them together stood at when each year ended. */
    readonly closings: Readonly<Record<string, number>>;
    /** Keys of rows deleted once their time is on the kept row. */
    readonly remove: readonly string[];
}

/** What merging one account changes; nothing set is nothing to write. */
export interface AccountMerge {
    readonly seenGames?: core.SeenGame[];
    readonly hiddenGames?: string[];
    readonly playtime: PlaytimeMerge[];
}

/**
 * What one account's merge writes, worked out without touching anything.
 * `seen`, `hidden` and `custom` are the stored lists as read; `playtime` every
 * playtime row of the account.
 */
export function planAccountMerge(input: {
    seen: readonly core.SeenGame[];
    hidden: readonly string[];
    custom: ReadonlySet<string>;
    playtime: readonly PlaytimeRow[];
}): AccountMerge {
    const { seen, moved } = core.mergeSeenGames(input.seen, input.custom);

    // Newest first, so a game named two ways is named the newer way.
    const rows = [...input.playtime].sort(
        (a, b) => b.lastReportAt.getTime() - a.lastReportAt.getTime()
    );
    const groups = new Map<string, { name: string; rows: PlaytimeRow[] }>();
    const known: core.GameIdentity[] = [...seen];
    for (const row of rows) {
        // A row under a folder's name ("bin") is not merged by that name - two
        // games may both have been called it - only by a listed program.
        const listed = core.isGenericGameName(row.name)
            ? core.knownGameOf({ key: row.key })
            : undefined;
        const identity = core.isGenericGameName(row.name)
            ? listed
                ? { key: listed.programs[0] ?? row.key, name: listed.name }
                : { key: row.key, name: row.name }
            : core.identifyGame(row, known, input.custom);
        const group = groups.get(identity.key);
        if (group) group.rows.push(row);
        else {
            groups.set(identity.key, { name: identity.name, rows: [row] });
            if (!core.isGenericGameName(identity.name)) known.push(identity);
        }
        if (identity.key !== row.key && !moved.has(row.key)) moved.set(row.key, identity.key);
    }
    const playtime: PlaytimeMerge[] = [];
    for (const [key, group] of groups) {
        const only = group.rows.length === 1 ? group.rows[0] : undefined;
        if (only && only.key === key && only.name === group.name) continue;
        const replaced = group.rows.filter((row) => row.key !== key);
        playtime.push({
            key,
            name: group.name,
            addSeconds: replaced.reduce((sum, row) => sum + Math.max(0, row.seconds), 0),
            lastReportAt: new Date(
                Math.max(...group.rows.map((row) => row.lastReportAt.getTime()))
            ),
            createdAt: new Date(Math.min(...group.rows.map((row) => row.createdAt.getTime()))),
            closings: foldClosings(group.rows),
            remove: replaced.map((row) => row.key)
        });
    }

    const hidden = core.mergeHiddenGames(input.hidden, moved);
    const seenChanged = JSON.stringify(seen) !== JSON.stringify(input.seen);
    const hiddenChanged = JSON.stringify(hidden) !== JSON.stringify(input.hidden);
    return {
        ...(seenChanged ? { seenGames: seen } : {}),
        ...(hiddenChanged ? { hiddenGames: hidden } : {}),
        playtime
    };
}

/** Write one account's merge: its lists, and each playtime fold in one transaction. */
async function applyAccountMerge(userId: string, plan: AccountMerge): Promise<boolean> {
    let changed = false;
    if (plan.seenGames || plan.hiddenGames) {
        await prisma.userActivitySettings.update({
            where: { userId },
            data: {
                ...(plan.seenGames ? { seenGames: JSON.stringify(plan.seenGames) } : {}),
                ...(plan.hiddenGames ? { hiddenGames: JSON.stringify(plan.hiddenGames) } : {})
            }
        });
        changed = true;
    }
    for (const fold of plan.playtime) {
        // Added to whatever the kept row holds when this runs, so a report
        // landing on it meanwhile keeps its minutes too.
        await prisma.$transaction([
            prisma.$executeRaw`
                INSERT INTO "UserGameTime" ("userId", "key", "name", "seconds", "lastReportAt", "createdAt", "closings")
                VALUES (${userId}::uuid, ${fold.key}, ${fold.name}, ${fold.addSeconds}, ${fold.lastReportAt}, ${fold.createdAt}, ${JSON.stringify(fold.closings)}::jsonb)
                ON CONFLICT ("userId", "key") DO UPDATE SET
                    "seconds" = "UserGameTime"."seconds" + EXCLUDED."seconds",
                    "lastReportAt" = GREATEST(EXCLUDED."lastReportAt", "UserGameTime"."lastReportAt"),
                    "createdAt" = LEAST(EXCLUDED."createdAt", "UserGameTime"."createdAt"),
                    "closings" = "UserGameTime"."closings" || EXCLUDED."closings",
                    "name" = EXCLUDED."name"`,
            prisma.userGameTime.deleteMany({ where: { userId, key: { in: [...fold.remove] } } })
        ]);
        changed = true;
    }
    return changed;
}

/**
 * Merge every account's duplicate games, unless this version of the games list
 * was already merged. Answers how many accounts changed.
 */
export async function mergeDuplicateGames(): Promise<{ accounts: number }> {
    const fingerprint = mergeFingerprint();
    if ((await getSetting(MERGE_MARK)) === fingerprint) return { accounts: 0 };
    let accounts = 0;
    let cursor: string | undefined;
    for (;;) {
        const page = await prisma.userActivitySettings.findMany({
            select: { userId: true, seenGames: true, hiddenGames: true, customGames: true },
            orderBy: { userId: "asc" },
            take: PAGE,
            ...(cursor ? { cursor: { userId: cursor }, skip: 1 } : {})
        });
        if (page.length === 0) break;
        const ids = page.map((row) => row.userId);
        const times = await prisma.userGameTime.findMany({
            where: { userId: { in: ids } },
            select: {
                userId: true,
                key: true,
                name: true,
                seconds: true,
                lastReportAt: true,
                createdAt: true,
                closings: true
            }
        });
        const byUser = new Map<string, PlaytimeRow[]>();
        for (const row of times) {
            const list = byUser.get(row.userId) ?? [];
            list.push(row);
            byUser.set(row.userId, list);
        }
        for (const row of page) {
            const plan = planAccountMerge({
                seen: core.readStoredList(row.seenGames, core.seenGameSchema),
                hidden: core.readStoredList(row.hiddenGames, core.gameKeySchema),
                custom: new Set(
                    core
                        .readStoredList(row.customGames, core.customGameSchema)
                        .map((game) => game.executable)
                ),
                playtime: byUser.get(row.userId) ?? []
            });
            if (await applyAccountMerge(row.userId, plan)) accounts += 1;
        }
        cursor = page.at(-1)?.userId;
        if (page.length < PAGE) break;
    }
    await setSetting(MERGE_MARK, fingerprint);
    return { accounts };
}
