/**
 * The README pictures the Marketplace shows, and where it reads them from.
 *
 * A scene names the app it belongs to (`app` on its definition). Every such
 * scene is an app's screenshot: the capture copies its pictures into the
 * dashboard's public folder - the dashboard image is built from `dashboard/` and
 * cannot reach `docs/` - and writes which scenes belong to which app, in the
 * order the scene list has them, to the index the dashboard reads
 * (`app-screenshots.ts`). Nothing lists an app's screenshots by hand, so a new
 * app's page has its pictures from the first run that captures its scenes.
 *
 * Shared by the capture, which writes both, and the test, which checks both
 * match the scene list.
 */

import { join } from "node:path";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { LOCALES, MEDIA_DIR, THEMES, VIEWPORTS, mediaName } from "./variants.mjs";

/** Where the copies are served from, from the repository root. */
export const MARKETPLACE_DIR = "dashboard/apps/web/public/marketplace";

/** The index of which scenes picture which app, from the repository root. */
export const MARKETPLACE_INDEX = "dashboard/apps/web/src/lib/apps/app-screenshots.generated.json";

/** Each app's scenes, in scene-list order, under app ids in alphabetical order. */
export function marketplaceShots(scenes) {
    const byApp = {};
    for (const scene of scenes) if (scene.app) (byApp[scene.app] ??= []).push(scene.id);
    return Object.fromEntries(
        Object.keys(byApp)
            .sort()
            .map((app) => [app, byApp[app]])
    );
}

/** Every file one scene is pictured as: each theme, language and frame. */
export function sceneFiles(id) {
    return Object.keys(LOCALES).flatMap((language) =>
        THEMES.flatMap((theme) =>
            ["desktop", "mobile"]
                .filter((viewport) => viewport in VIEWPORTS)
                .map((viewport) => mediaName(id, theme, language, viewport))
        )
    );
}

/** The index file's text, exactly as committed. */
export function marketplaceIndexText(scenes) {
    return `${JSON.stringify(marketplaceShots(scenes), null, 4)}\n`;
}

/**
 * Copy every app scene's pictures from `docs/assets/media` to the dashboard and
 * write the index. A picture that is missing fails the whole publish before the
 * index names it: a page would otherwise ask for a file that is not there.
 */
export function publishMarketplace(repo, scenes) {
    const shots = marketplaceShots(scenes);
    const files = Object.values(shots).flat().flatMap(sceneFiles);
    const missing = files.filter((file) => !existsSync(join(repo, MEDIA_DIR, file)));
    if (missing.length > 0) throw new Error(`no picture to copy: ${missing.join(", ")}`);
    mkdirSync(join(repo, MARKETPLACE_DIR), { recursive: true });
    for (const file of files)
        copyFileSync(join(repo, MEDIA_DIR, file), join(repo, MARKETPLACE_DIR, file));
    writeFileSync(join(repo, MARKETPLACE_INDEX), marketplaceIndexText(scenes));
    return files.length;
}
