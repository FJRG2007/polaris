/**
 * Device plugin profiles kept on the account (`DevicePluginProfile`), for
 * Polaris for desktop to have the same ones on every computer. The rules of a
 * round live in `planPluginProfileSync` (core); this only stores, and refuses a
 * change made from a revision the account has moved on from.
 */

import { prisma, Prisma } from "@polaris/db";
import { MAX_PLUGIN_PROFILES, pluginProfileFileSchema, type AccountPluginProfile, type AccountPluginProfileChange, type AccountPluginProfileOutcome } from "@polaris/core/device-plugins";

/** Rows one plugin keeps per account: every profile it can have, and room for those deleted lately. */
export const MAX_ACCOUNT_PLUGIN_PROFILE_ROWS = MAX_PLUGIN_PROFILES * 4;
/** Rows one account keeps across every plugin, so the plugin names a page sends cannot grow it without end. */
export const MAX_ACCOUNT_PROFILE_ROWS = MAX_ACCOUNT_PLUGIN_PROFILE_ROWS * 4;
/** How long a deleted profile is remembered, so a computer that was off for a while deletes it too. */
const TOMBSTONE_MS = 180 * 24 * 60 * 60 * 1000;

function rowOf(row: { profileId: string; revision: number; file: unknown }): AccountPluginProfile | null {
    if (row.file === null) return { id: row.profileId, revision: row.revision, file: null };
    const file = pluginProfileFileSchema.safeParse(row.file);
    return file.success ? { id: row.profileId, revision: row.revision, file: file.data } : null;
}

/** The account's profiles for one plugin, deleted ones included (with no file). */
export async function listAccountPluginProfiles(userId: string, plugin: string): Promise<AccountPluginProfile[]> {
    const rows = await prisma.devicePluginProfile.findMany({
        where: { userId, plugin },
        select: { profileId: true, revision: true, file: true },
        orderBy: { createdAt: "asc" },
        take: MAX_ACCOUNT_PLUGIN_PROFILE_ROWS
    });
    return rows.flatMap((row) => rowOf(row) ?? []);
}

/**
 * One change, written only when the account is still at `baseRevision` (0:
 * the profile is not there yet). A refusal answers what the account has, so
 * the computer keeps both instead of writing over it.
 */
export async function writeAccountPluginProfile(userId: string, change: AccountPluginProfileChange): Promise<AccountPluginProfileOutcome | "full"> {
    const key = { userId, plugin: change.plugin, profileId: change.id };
    const file = (change.file ?? undefined) as Prisma.InputJsonValue | undefined;
    const refused = async (): Promise<AccountPluginProfileOutcome> => {
        const current = await prisma.devicePluginProfile.findUnique({ where: { userId_plugin_profileId: key }, select: { profileId: true, revision: true, file: true } });
        return { ok: false, current: current ? rowOf(current) : null };
    };
    if (change.baseRevision === 0) {
        await prisma.devicePluginProfile.deleteMany({ where: { userId, plugin: change.plugin, deletedAt: { lt: new Date(Date.now() - TOMBSTONE_MS) } } });
        const [forPlugin, forAccount] = await Promise.all([
            prisma.devicePluginProfile.count({ where: { userId, plugin: change.plugin } }),
            prisma.devicePluginProfile.count({ where: { userId } })
        ]);
        if (forPlugin >= MAX_ACCOUNT_PLUGIN_PROFILE_ROWS || forAccount >= MAX_ACCOUNT_PROFILE_ROWS) return "full";
        if (change.file === null) return refused();
        try {
            await prisma.devicePluginProfile.create({ data: { ...key, revision: 1, file } });
            return { ok: true, revision: 1 };
        } catch {
            // Another computer created it first (the unique key): theirs stands.
            return refused();
        }
    }
    const revision = change.baseRevision + 1;
    const written = await prisma.devicePluginProfile.updateMany({
        where: { ...key, revision: change.baseRevision },
        data: change.file === null ? { revision, file: Prisma.DbNull, deletedAt: new Date() } : { revision, file, deletedAt: null }
    });
    return written.count === 1 ? { ok: true, revision } : refused();
}
