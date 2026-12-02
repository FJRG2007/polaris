/**
 * What an app leaves outside its install rows, and taking all of it away.
 *
 * Run only by an explicit uninstall that an administrator confirmed with its
 * data going too (`uninstallApp` with `deleteData`), once nobody has the app
 * any more - never by an update, a failed install or a sweep. The uninstall
 * dialog offers the export (`app-data-export.ts`) before it gets here.
 *
 * Every piece is keyed by the app's id, which is what makes it the app's:
 *
 * - its own Postgres schema, `app_<id>`, with every table and the record of
 *   which migrations ran (`app-bundles/migrations.ts`);
 * - its settings, every `Setting` row whose key is under `<id>.`;
 * - what the update screen kept for it (policy override, announced and failed
 *   releases, the waiting list);
 * - the grants of its permissions, `<id>.<action>`, in roles, organization
 *   roles, API keys, OAuth grants and tokens, and CLI sign-ins;
 * - its cards on every account's Overview.
 *
 * Its code, its folder on the data volume and its edge routes go with
 * `appUninstalled`; containers, volumes and networks a bundle created through
 * the host daemon go with its own `onUninstall` (see `AppExtension`), which is
 * called before its code is unloaded. A native app is part of Polaris and is
 * never purged here.
 *
 * Every step is a no-op for what is already gone, so an uninstall that stopped
 * part-way finishes when it is run again.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { isNativeApp } from "@/lib/apps/native-apps";
import { appSchema } from "@/lib/app-bundles/migrations";
import { forgetAppUpdates } from "@/lib/app-bundles/auto-update";

const APP_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** The models whose JSON list column holds permission keys, and which column. */
const GRANT_COLUMNS = [
    ["role", "permissions"],
    ["orgRole", "permissions"],
    ["apiKey", "scopes"],
    ["oAuthGrant", "scopes"],
    ["oAuthToken", "scopes"],
    ["oAuthCode", "scopes"],
    ["cliAuthorization", "scopes"]
] as const;

export type GrantModel = (typeof GRANT_COLUMNS)[number][0];

/** Whether a stored permission or scope is one of `id`'s own. */
export function ownsGrant(id: string, key: string): boolean {
    return key.startsWith(`${id}.`) || key.startsWith(`mcp:${id}.`);
}

/** A stored JSON list without `id`'s own grants, or null when it holds none or does not read. */
export function withoutAppGrants(id: string, stored: string): string | null {
    let list: unknown;
    try {
        list = JSON.parse(stored);
    } catch {
        return null;
    }
    if (!Array.isArray(list)) return null;
    const kept = list.filter((key) => typeof key !== "string" || !ownsGrant(id, key));
    return kept.length === list.length ? null : JSON.stringify(kept);
}

type ListModel = {
    findMany: (args: unknown) => Promise<Record<string, string>[]>;
    update: (args: unknown) => Promise<unknown>;
};

async function stripGrants(id: string): Promise<void> {
    for (const [model, column] of GRANT_COLUMNS) {
        const table = prisma[model] as unknown as ListModel;
        // Only rows that name the app at all; the list is filtered exactly in code.
        const rows = await table.findMany({
            where: { [column]: { contains: `${id}.` } },
            select: { id: true, [column]: true }
        });
        for (const row of rows) {
            const next = withoutAppGrants(id, row[column] ?? "");
            if (next !== null) await table.update({ where: { id: row.id }, data: { [column]: next } });
        }
    }
}

async function dropOverviewCards(id: string): Promise<void> {
    const users = await prisma.user.findMany({
        where: { overviewPrefs: { contains: `"app":"${id}"` } },
        select: { id: true }
    });
    const { updateOverviewPreferences } = await import("@/lib/overview/prefs-service");
    for (const user of users) {
        await updateOverviewPreferences(user.id, (current) => {
            const gone = new Set(current.appWidgets.filter((card) => card.app === id).map((card) => `app:${card.id}`));
            if (gone.size === 0) return current;
            return {
                ...current,
                appWidgets: current.appWidgets.filter((card) => card.app !== id),
                ...(current.order ? { order: current.order.filter((key) => !gone.has(key)) } : {})
            };
        });
    }
}

/** Drop the app's own schema, under the same lock its migrations take. */
async function dropSchema(id: string): Promise<void> {
    const schema = appSchema(id);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SELECT pg_advisory_xact_lock(hashtext($1))", `polaris.app-migrations.${id}`);
        // The name is built from a checked id (`appSchema`), never from input.
        await tx.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    });
}

/**
 * Take away everything of app `id` this file lists. Throws on the first step
 * that fails, leaving the rest for the next attempt.
 */
export async function purgeAppFootprint(id: string): Promise<void> {
    if (!APP_ID.test(id) || isNativeApp(id)) return;
    await dropSchema(id);
    await prisma.setting.deleteMany({ where: { key: { startsWith: `${id}.` } } });
    await forgetAppUpdates(id);
    await stripGrants(id);
    await dropOverviewCards(id);
}
