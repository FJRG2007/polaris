/**
 * What the rail may show for one installed app, answered on the server.
 *
 * Resolved where the screen itself is resolved - by the app shell on the first
 * load and by the app's own page on every navigation after it - so the rail and
 * the page arrive in the same render. A rail that asked for this once the page
 * was already up drew a server's screens a moment after the screen they belong
 * to, on every visit.
 *
 * Nothing here is authorization: every screen is enforced on its own route. This
 * exists so nobody is shown a door that is locked.
 */

import type { Permission } from "@polaris/core";
import type { InstalledAppNav } from "@/lib/apps";
import type { SessionUser } from "@/lib/session";
import { resourceAccess } from "@/lib/resource-access";
import { gameOfServer } from "@/lib/apps/games-catalog";
import { getInstalledApp } from "@/lib/apps/install-service";
import { gamePermissionsFor, installRef } from "@/lib/apps/install-access";
import { gameTabLabel, GAME_TABS, visibleGameTabs } from "@/app/(app)/apps/installed/[id]/tabs";

/** The rail for an install whose name, catalog entry and held grants are known. */
export function installedNavOf(
    name: string,
    catalogId: string,
    held: readonly Permission[]
): InstalledAppNav {
    // Only a game server has screens of its own. Everything else is its shell.
    // Asked of the catalog rather than of the id's spelling: every game after the
    // first one has its own prefix.
    const game = gameOfServer(catalogId);
    // Narrowed to the game as well as to the reader. A screen this game has
    // nothing behind opens on an error, which is worse than not being offered.
    const visible = game ? visibleGameTabs(held, game.id).map((tab) => tab.slug) : [];
    // Ordered as the tab bar has them, whatever order the grants came back in.
    const shown = GAME_TABS.filter((tab) => visible.includes(tab.slug));
    return {
        name,
        tabs: shown.map((tab) => tab.slug),
        // Only the screens this game calls something else, so the rail and the tab
        // bar on the page cannot disagree about what a screen is.
        labels: Object.fromEntries(
            game
                ? shown
                      .filter((tab) => gameTabLabel(tab, game.id) !== tab.label)
                      .map((tab) => [tab.slug, gameTabLabel(tab, game.id)])
                : []
        )
    };
}

/**
 * The rail for one install as this reader may see it, or null when it is not
 * theirs to see. The same pair of grants the app's own page accepts: a game grant
 * reaches it without a global one, and neither reaches an app that was never
 * theirs.
 */
export async function installedNavFor(user: SessionUser, id: string): Promise<InstalledAppNav | null> {
    const access =
        (await resourceAccess(user, installRef(id), "deploy.read")) ??
        (await resourceAccess(user, installRef(id), "games.read"));
    if (!access) return null;
    const app = await getInstalledApp(access.ownerId, id);
    if (!app) return null;
    const held = gameOfServer(app.catalogId) ? await gamePermissionsFor(user, id) : [];
    return installedNavOf(app.name, app.catalogId, held);
}
