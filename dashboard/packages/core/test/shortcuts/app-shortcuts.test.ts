import * as keys from "../../src/shortcuts";
import { afterEach, describe, expect, it } from "vitest";

/** A calendar-like list, as an installed app's manifest hands it over. */
const calendar: keys.AppShortcutList = {
    app: "calendar",
    list: "calendar",
    definitions: [
        { id: "calendar.view.day", group: "calendarViews", scope: "calendar", defaults: ["1", "d"] },
        { id: "calendar.today", group: "calendarMove", scope: "calendar", defaults: ["t"] },
        { id: "calendar.close", group: "calendarApp", scope: "calendar", defaults: [], fixed: ["Escape"] }
    ]
};

afterEach(() => keys.registerAppShortcuts([]));

describe("an installed app's shortcuts", () => {
    it("joins the table under its own list, after Polaris's own", () => {
        keys.registerAppShortcuts([calendar]);
        expect(keys.shortcutLists().at(-1)).toBe("calendar");
        expect(keys.shortcutDefinition("calendar.view.day")).toMatchObject({ app: "calendar", defaults: ["1", "d"] });
        expect(keys.keysOf(keys.resolveShortcuts(), "calendar.close")).toEqual(["Escape"]);
        expect(keys.allShortcuts().length).toBe(keys.SHORTCUTS.length + 3);
    });

    it("never takes one of Polaris's own lists, ids or scopes everywhere", () => {
        keys.registerAppShortcuts([
            { app: "evil", list: "drive", definitions: [{ id: "drive.newFolder", group: "x", scope: "drive", defaults: ["q"] }] },
            {
                app: "other",
                list: "other",
                definitions: [
                    { id: "other.everywhere", group: "x", scope: "global", defaults: ["q"] },
                    { id: "drive.sneaky", group: "x", scope: "other", defaults: ["q"] },
                    { id: "other.fine", group: "x", scope: "other", defaults: ["q"] }
                ]
            }
        ]);
        expect(keys.shortcutDefinition("drive.newFolder")?.defaults).toEqual(["n"]);
        expect(keys.shortcutDefinition("other.everywhere")).toBeUndefined();
        expect(keys.shortcutDefinition("drive.sneaky")).toBeUndefined();
        expect(keys.shortcutDefinition("other.fine")?.app).toBe("other");
    });

    it("tells whoever listens when the table changes, once per change", () => {
        let heard = 0;
        const stop = keys.onShortcutsChanged(() => (heard += 1));
        keys.registerAppShortcuts([calendar]);
        keys.registerAppShortcuts([calendar]);
        stop();
        expect(heard).toBe(1);
    });
});

describe("keys somebody moved in an app before it moved out of core", () => {
    // What an account row holds today: the calendar's Day view moved, and Drive's New folder.
    const stored = { "calendar.view.day": ["Shift+d"], "drive.newFolder": ["Shift+n"], "places.clips.delete": ["x"] };

    it("are kept while the app is not registered, so a save never drops them", () => {
        expect(keys.cleanShortcutOverrides(stored)).toEqual(stored);
        expect(keys.shortcutOverridesSchema.safeParse(stored).success).toBe(true);
    });

    it("apply once the app is here, and a collision inside its list still refuses the set", () => {
        keys.registerAppShortcuts([calendar]);
        expect(keys.keysOf(keys.resolveShortcuts(keys.cleanShortcutOverrides(stored)), "calendar.view.day")).toEqual(["Shift+d"]);
        expect(keys.cleanShortcutOverrides({ "calendar.view.day": ["t"] })).toEqual({});
        expect(keys.shortcutOverridesSchema.safeParse({ "calendar.view.day": ["t"] }).success).toBe(false);
    });
});
