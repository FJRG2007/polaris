// @vitest-environment jsdom
/**
 * Settings > This app > Search: what the desktop launcher found in each game
 * store, read-only, for somebody whose game is missing to show as it is.
 *
 * What has to hold: it is drawn only by an app that reads game stores, says
 * so plainly before the first read, and names each store, where it looked,
 * how many games it found and why it left anything out, in words even for a
 * reason a newer app sends that this page does not know yet.
 */

import { withMessages } from "../setup/i18n";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AppSettingsSnapshot } from "@polaris/core/app-settings";
import { defaultAppSettings } from "@/components/this-app/app-settings-values";
import { LauncherStores } from "@/app/(app)/account/app/[category]/launcher-stores";

function draw(snapshot: AppSettingsSnapshot): string {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(withMessages(<LauncherStores snapshot={snapshot} />));
    return host.textContent ?? "";
}

describe("the launcher's game stores", () => {
    it("is not drawn for an app that does not read game stores", () => {
        expect(draw(defaultAppSettings())).toBe("");
    });

    it("says it has not read them yet before the first listing", () => {
        expect(draw({ ...defaultAppSettings(), features: ["launcherStores"], launcherStores: null })).toContain("has not read your game stores yet");
    });

    it("shows each store's places, count and the reasons it left games out", () => {
        const text = draw({
            ...defaultAppSettings(),
            features: ["launcherStores"],
            launcherStores: {
                at: 1_700_000_000_000,
                stores: [
                    {
                        store: "steam",
                        places: [{ path: "C:\\Program Files (x86)\\Steam", found: true }, { path: "D:\\SteamLibrary", found: false }],
                        found: 12,
                        skipped: [{ reason: "notInstalled", count: 2 }, { reason: "somethingNewer", count: 1 }]
                    },
                    { store: "epic", places: [], found: 0, skipped: [] }
                ]
            }
        });
        for (const words of ["Steam", "12 games found", "C:\\Program Files (x86)\\Steam", "D:\\SteamLibrary", "Not found", "2 not fully installed", "1 - somethingNewer", "Epic Games", "No games found"]) {
            expect(text).toContain(words);
        }
        expect(text).not.toContain("stores.");
    });
});
