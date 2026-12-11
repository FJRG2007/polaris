/**
 * Whether this Polaris has a marketplace app at all, for the parts of the shell
 * that are drawn before anybody asks for the app itself.
 *
 * An app whose whole surface is a top-level entry in the switcher should not be
 * an entry until somebody installs it: a door onto an empty room is worse than no
 * door. The switcher is rendered on every screen, so the answer is cached for a
 * few seconds and dropped the moment an install or an uninstall changes it -
 * otherwise every navigation pays a query to be told the same thing.
 *
 * Instance-wide rather than per owner. The apps this gates (Home) are one per
 * Polaris, and everybody who holds their permission is looking at the same one.
 *
 * Server-only.
 */

import { appSetChanged } from "./app-set-changes";
import { prisma } from "@polaris/db";
import { isNativeApp } from "@/lib/apps/native-apps";
import { GAMES, GAME_SERVERS_APP_ID } from "@/lib/apps/games-catalog";
import { vpnMeshOn } from "@/lib/vpn/mesh";
import { VPN_MESH } from "@/lib/vpn/settings";
import { coalescer } from "@/lib/coalesce";

const CACHE_TTL_MS = 15_000;

// Shared while in flight as well as for the TTL, so the burst of page loads that
// lands on an expired answer asks the database once rather than once each.
const presence = coalescer<boolean>({ ttlMs: CACHE_TTL_MS });

/**
 * What else means an app is here, for one that was part of every Polaris before
 * it became something to install.
 *
 * The mail server shipped as a built-in screen, and an instance already running
 * one has no install row for it. Taking its screens away on the update that made
 * it installable would hide a server that is receiving somebody's mail, so a
 * mail server existing is as good as the install. The screens adopt the row the
 * first time they are opened (see `mail-server/app-install`).
 */
const IMPLIED_BY: Readonly<Record<string, () => Promise<boolean>>> = {
    "mail-server": async () =>
        (await prisma.mailServer.findFirst({ select: { id: true } })) !== null,
    // Game servers used to be a manager per game, and an instance may still hold
    // only those rows, or only its servers. Either is Game servers being in use;
    // the Game servers page adopts the row the first time it is opened.
    [GAME_SERVERS_APP_ID]: async () =>
        (await prisma.installedApp.findFirst({
            where: {
                status: { not: "removed" },
                catalogId: {
                    in: GAMES.flatMap((game) => [
                        ...game.serverCatalogIds,
                        ...(game.legacyManagerCatalogId ? [game.legacyManagerCatalogId] : [])
                    ])
                }
            },
            select: { id: true }
        })) !== null,
    // The VPN's device mesh is a switch on the VPN's own install, never a row of
    // its own: its screens are here exactly while that switch is on.
    [VPN_MESH]: vpnMeshOn
};

/** Whether any non-removed install of this catalog app exists, or anything that
 *  stands in for one. Always true for an app every Polaris has. */
export async function isAppInstalled(catalogId: string): Promise<boolean> {
    // Part of every Polaris, with or without a row (see `native-apps`).
    if (isNativeApp(catalogId)) return true;
    return presence.run(catalogId, async () => {
        const row = await prisma.installedApp.findFirst({
            where: { catalogId, status: { not: "removed" } },
            select: { id: true }
        });
        const implied = IMPLIED_BY[catalogId];
        return row !== null || (implied ? await implied() : false);
    });
}

/** Forget what was cached, so an install or an uninstall shows up at once rather
 *  than at the end of the TTL. Called with no argument it forgets everything. */
export function invalidateInstallPresence(catalogId?: string): void {
    presence.forget(catalogId || undefined);
    // What the apps bring (MCP tools, triggers, scopes) changed with it.
    appSetChanged();
}
