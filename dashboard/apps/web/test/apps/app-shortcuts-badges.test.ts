/**
 * An app's keyboard shortcuts and progress badges come from its own manifest
 * (`polaris.integrations.shortcuts` / `.badges`), never from a list in core
 * (BUG-0231, part 2): Calendar and Places bring their keys, Games and Game
 * servers their ladders, under the ids people's moved keys and earned levels are
 * already stored by.
 */

import * as core from "@polaris/core";
import { afterEach, describe, expect, it } from "vitest";
import { appBadge, appShortcutWords, registerAppIntegrations, textIn } from "@/lib/apps/app-integrations";
import { appPackages, packageIntegrationViews, registerPackageIntegrations } from "../helpers/app-integrations";

afterEach(() => registerAppIntegrations([]));

describe("every app package's shortcuts and badges", () => {
    it("parse whole, with every word in English and Spanish", () => {
        for (const app of appPackages()) {
            const declared = (app.integrations ?? {}) as { shortcuts?: { actions: unknown[] }; badges?: unknown[] };
            const view = packageIntegrationViews().find((one) => one.app === app.id);
            if (declared.shortcuts) {
                expect(view?.shortcuts?.actions.length, app.id).toBe(declared.shortcuts.actions.length);
                for (const action of view!.shortcuts!.actions) expect(Object.keys(action.label).sort(), action.id).toEqual(["en-US", "es-ES"]);
            }
            if (declared.badges) {
                expect(view?.badges?.length, app.id).toBe(declared.badges.length);
                for (const badge of view!.badges!) expect(Object.keys(badge.name).sort(), badge.id).toEqual(["en-US", "es-ES"]);
            }
        }
    });
});

describe("with no app installed", () => {
    it("core lists only its own keys and ladders", () => {
        expect(core.shortcutLists()).not.toContain("calendar");
        expect(core.shortcutDefinition("calendar.view.day")).toBeUndefined();
        expect(core.badgeLadders().map((ladder) => ladder.id)).not.toContain("arcade");
    });
});

describe("with the apps installed", () => {
    it("lists Calendar's and Places' keys under the ids moved keys are stored by", () => {
        registerPackageIntegrations();
        expect(core.shortcutDefinition("calendar.view.day")).toMatchObject({ app: "calendar", defaults: ["1", "d"] });
        expect(core.shortcutDefinition("places.clips.open")).toMatchObject({ app: "places", fixed: ["Enter"] });
        expect(core.shortcutConflicts(core.resolveShortcuts())).toEqual([]);
        // A key somebody moved before the move still applies.
        const resolved = core.resolveShortcuts(core.cleanShortcutOverrides({ "calendar.view.week": ["Shift+w"] }));
        expect(core.keysOf(resolved, "calendar.view.week")).toEqual(["Shift+w"]);
    });

    it("words them in the reader's language", () => {
        registerPackageIntegrations();
        const words = appShortcutWords();
        expect(textIn(words.action("calendar.view.day")!, "es-ES")).toBe("Ver día");
        expect(textIn(words.list("places")!, "en-US")).toBe("Places");
        expect(textIn(words.group("calendar", "calendarViews")!, "en-US")).toBeTruthy();
    });

    it("counts the Games and Game servers ladders under their stored ids", () => {
        registerPackageIntegrations();
        expect(core.badgeLadder("arcade")).toMatchObject({ app: "arcade", unit: "games" });
        expect(core.badgeLadder("servers")).toMatchObject({ app: "game-servers", unit: "hours" });
        expect(textIn(appBadge("servers")!.name, "es-ES")).toBe("Explorador");
    });

    it("never lets an app's ladder replace one of Polaris's own", () => {
        core.registerAppBadgeLadders([{ app: "evil", id: "messages", unit: "games", thresholds: [1] }]);
        expect(core.badgeLadder("messages")?.app).toBeUndefined();
    });
});
