/**
 * An app's screenshots are the README's own captures, in the reader's language,
 * and an app without any shows none.
 */

import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BUNDLED_APPS } from "@/lib/apps/bundled-apps";
import { builtInApps } from "@/lib/apps/marketplace-store";
import { POLARIS_APP_CATALOG, appsByCategory } from "@/lib/apps/catalog";
import {
    appScreenshots,
    builtInScenes,
    builtInScreenshots,
    hasScreenshots,
    screenshotLanguage
} from "@/lib/apps/app-screenshots";

const PUBLIC = resolve(__dirname, "../../public");
const MEDIA = resolve(__dirname, "../../../../../docs/assets/media");

/**
 * Apps Polaris makes that no capture scene names yet. Each one's page shows its
 * designed placeholder until a scene in `scripts/readme-media/scenes` names it
 * as its `app`; then it comes off this list, and the test below says so.
 */
const NOT_CAPTURED_YET = new Set([
    "analytics",
    "telemetry",
    "vpn",
    "minecraft-manager",
    "ark-manager",
    "arcade",
    "finance",
    "hospitality",
    "remote-desktops",
    "translate"
]);

/** The four files one capture is shipped as. */
function filesOf(shot: { dark: { desktop: string; mobile: string }; light: { desktop: string; mobile: string } }) {
    return [shot.dark.desktop, shot.dark.mobile, shot.light.desktop, shot.light.mobile];
}

describe("app screenshots", () => {
    it("picks the capture in the reader's language", () => {
        expect(screenshotLanguage("es-ES")).toBe("es");
        expect(screenshotLanguage("en-US")).toBe("en");
        expect(screenshotLanguage("fr-FR")).toBe("en");
        expect(appScreenshots("calendar", "es-ES")[0]!.dark.desktop).toBe(
            "/marketplace/calendar-dark-es-desktop.webp"
        );
    });

    it("shows none for an app that has no captures", () => {
        expect(appScreenshots("minecraft", "en-US")).toEqual([]);
        expect(appScreenshots("unknown-app", "en-US")).toEqual([]);
    });

    it("every file a page can ask for is shipped, in both themes and languages", () => {
        let count = 0;
        for (const app of POLARIS_APP_CATALOG) {
            for (const locale of ["en-US", "es-ES"]) {
                for (const shot of appScreenshots(app.id, locale)) {
                    for (const file of filesOf(shot)) {
                        expect(existsSync(resolve(PUBLIC, `.${file}`)), file).toBe(true);
                        count += 1;
                    }
                }
            }
        }
        expect(count).toBeGreaterThan(0);
    });

    it("every built-in app has captures, each taken in both themes, languages and sizes", () => {
        for (const app of builtInApps()) {
            const scenes = builtInScenes(app.id);
            expect(scenes.length, app.id).toBeGreaterThan(0);
            for (const scene of scenes)
                for (const theme of ["dark", "light"])
                    for (const language of ["en", "es"])
                        for (const form of ["desktop", "mobile"]) {
                            const file = `${scene}-${theme}-${language}-${form}.webp`;
                            expect(existsSync(resolve(MEDIA, file)), file).toBe(true);
                        }
        }
    });

    // Mail's page asked for its second capture, which only `docs/` had: the
    // page showed the picture's alt text where the screenshot should be.
    it("every file a built-in app's page asks for is shipped, not only its first", () => {
        for (const app of builtInApps()) {
            for (const locale of ["en-US", "es-ES"]) {
                const shots = builtInScreenshots(app.id, locale);
                expect(shots.length, app.id).toBe(builtInScenes(app.id).length);
                for (const shot of shots)
                    for (const file of filesOf(shot))
                        expect(existsSync(resolve(PUBLIC, `.${file}`)), file).toBe(true);
            }
        }
        expect(builtInScenes("mail")).toEqual(["mail", "mail-thread"]);
    });

    it("every app Polaris makes has captures, or is named as not captured yet", () => {
        const ours = new Set(BUNDLED_APPS.map((app) => app.id));
        const offered = appsByCategory()
            .flatMap((group) => group.apps)
            .filter((app) => !app.comingSoon && (app.installMethod === "builtin" || ours.has(app.id)));
        expect(offered.length).toBeGreaterThan(0);
        for (const app of offered)
            expect(hasScreenshots(app.id) || NOT_CAPTURED_YET.has(app.id), `${app.id} has no capture scene`).toBe(true);
        for (const id of NOT_CAPTURED_YET)
            expect(hasScreenshots(id), `${id} has captures now: take it off NOT_CAPTURED_YET`).toBe(false);
    });
});
