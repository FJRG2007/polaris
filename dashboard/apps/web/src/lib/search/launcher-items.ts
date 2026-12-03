/**
 * The account's launcher rows: favorites, aliases and desktop hotkeys.
 *
 * One row per place a launcher row opens. A row with nothing left on it - not a
 * favorite, no alias, no hotkey - is deleted rather than kept empty, so the
 * table only ever holds what somebody chose.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";

const SELECT = { href: true, label: true, favorite: true, position: true, alias: true, hotkey: true } as const;

/** Rows one account keeps: favorites, aliases and hotkeys together stay small. */
const MOST_ITEMS = 200;

export class LauncherItemRefusal extends Error {
    public constructor(public readonly reason: "aliasTaken" | "hotkeyTaken" | "tooManyFavorites" | "tooMany") {
        super(reason);
    }
}

export async function listLauncherItems(userId: string): Promise<core.LauncherItem[]> {
    return prisma.launcherItem.findMany({
        where: { userId },
        select: SELECT,
        orderBy: [{ favorite: "desc" }, { position: "asc" }, { label: "asc" }],
        take: MOST_ITEMS
    });
}

/**
 * Change one row. Anything the patch leaves out stays as it is.
 *
 * @throws LauncherItemRefusal when the alias or hotkey is already another row's,
 *         or the account is at its limit.
 */
export async function saveLauncherItem(
    userId: string,
    patch: core.LauncherItemPatch & { alias?: string | null; hotkey?: string | null }
): Promise<core.LauncherItem[]> {
    const parsed = core.launcherItemPatchSchema.parse(patch);
    await prisma.$transaction(async (tx) => {
        const current = await tx.launcherItem.findUnique({
            where: { userId_href: { userId, href: parsed.href } },
            select: { id: true, favorite: true }
        });
        if (parsed.alias) {
            const taken = await tx.launcherItem.findFirst({
                where: { userId, alias: parsed.alias, NOT: { href: parsed.href } },
                select: { id: true }
            });
            if (taken) throw new LauncherItemRefusal("aliasTaken");
        }
        if (parsed.hotkey) {
            const taken = await tx.launcherItem.findFirst({
                where: { userId, hotkey: parsed.hotkey, NOT: { href: parsed.href } },
                select: { id: true }
            });
            if (taken) throw new LauncherItemRefusal("hotkeyTaken");
        }
        let position: number | undefined;
        if (parsed.favorite && !current?.favorite) {
            const favorites = await tx.launcherItem.count({ where: { userId, favorite: true } });
            if (favorites >= core.MAX_LAUNCHER_FAVORITES) throw new LauncherItemRefusal("tooManyFavorites");
            // A new favorite goes to the end of the list.
            const last = await tx.launcherItem.aggregate({ where: { userId, favorite: true }, _max: { position: true } });
            position = (last._max.position ?? -1) + 1;
        }
        if (!current) {
            const count = await tx.launcherItem.count({ where: { userId } });
            if (count >= MOST_ITEMS) throw new LauncherItemRefusal("tooMany");
        }
        const data = {
            label: parsed.label,
            ...(parsed.favorite !== undefined ? { favorite: parsed.favorite } : {}),
            ...(position !== undefined ? { position } : {}),
            ...(parsed.alias !== undefined ? { alias: parsed.alias } : {}),
            ...(parsed.hotkey !== undefined ? { hotkey: parsed.hotkey } : {})
        };
        const saved = await tx.launcherItem.upsert({
            where: { userId_href: { userId, href: parsed.href } },
            create: { userId, href: parsed.href, ...data },
            update: data,
            select: { id: true, favorite: true, alias: true, hotkey: true }
        });
        if (!saved.favorite && !saved.alias && !saved.hotkey) await tx.launcherItem.delete({ where: { id: saved.id } });
    });
    return listLauncherItems(userId);
}

/** Put the favorites in this order; hrefs that are not favorites are ignored. */
export async function orderLauncherFavorites(userId: string, hrefs: readonly string[]): Promise<core.LauncherItem[]> {
    const { hrefs: order } = core.launcherFavoriteOrderSchema.parse({ hrefs });
    await prisma.$transaction(
        order.map((href, position) =>
            prisma.launcherItem.updateMany({ where: { userId, href, favorite: true }, data: { position } })
        )
    );
    return listLauncherItems(userId);
}

/**
 * Reset Ranking: the row stops ranking from its past use. On the web that use
 * is the recent searches that opened it; a computer's own program ranking is
 * reset there.
 */
export async function resetLauncherRanking(userId: string, href: string): Promise<void> {
    const target = core.internalPath.parse(href);
    await prisma.searchHistory.deleteMany({ where: { userId, href: target } });
}
