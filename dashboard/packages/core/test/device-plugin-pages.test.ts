import { describe, expect, it } from "vitest";
import * as plugins from "../src/device-plugins.js";

const SETTINGS: plugins.PluginSetting[] = [
    { kind: "action", key: "button1", label: { "en-US": "Button 1" }, default: "media:play", paged: true, pageDefault: null, formerly: { "2": "page2Button1" } },
    { kind: "choice", key: "knob1", label: { "en-US": "Knob 1" }, default: "volume", options: [{ value: "volume", label: { "en-US": "Volume" } }, { value: "mic", label: { "en-US": "Mic" } }], paged: true, formerly: { "2": "page2Knob1" } },
    { kind: "toggle", key: "lights", label: { "en-US": "Lights" }, default: true }
];

const [BUTTON, KNOB] = SETTINGS as [plugins.PluginSetting, plugins.PluginSetting];

function read(stored: unknown): Record<string, plugins.PluginSettingValue> {
    return plugins.readPluginSettingValues(SETTINGS, stored);
}

function apply(values: Record<string, plugins.PluginSettingValue>, request: unknown): plugins.PluginPageOutcome {
    return plugins.applyPluginPageRequest(SETTINGS, values, plugins.pluginPageRequestSchema.parse(request));
}

describe("paged settings", () => {
    it("leave a plugin without paged settings exactly as before", () => {
        const flat = SETTINGS.map((setting) => ({ ...setting, paged: undefined, formerly: undefined, pageDefault: undefined })) as plugins.PluginSetting[];
        expect(plugins.readPluginSettingValues(flat, { button1: null })).toEqual({ button1: null, knob1: "volume", lights: true });
    });

    it("start with one page", () => {
        expect(read({})).toEqual({ button1: "media:play", knob1: "volume", lights: true, "@pages": 1 });
    });

    it("carry a second page from before pages over as page 2", () => {
        const values = read({ button1: "media:next", page2Button1: "media:mute", page2Knob1: "mic" });
        expect(values["@pages"]).toBe(2);
        expect(values["button1@2"]).toBe("media:mute");
        expect(values["knob1@2"]).toBe("mic");
        expect(values.page2Button1).toBeUndefined();
    });

    it("do not invent a page 2 from an old one that was never set", () => {
        expect(read({ page2Button1: null, page2Knob1: "same" })["@pages"]).toBe(1);
        expect(read({ knob1: "mic", page2Knob1: "mic" })["@pages"]).toBe(1);
    });

    it("carry an old page's empty action over as page 1's, without counting it as a page", () => {
        const values = read({ button1: "media:next", page2Button1: null, page2Knob1: "mic" });
        expect(values["@pages"]).toBe(2);
        expect(values["button1@2"]).toBe("media:next");
        expect(read({ button1: "media:next", page2Button1: "" })["@pages"]).toBe(1);
    });

    it("prefer the new key over the old one and the stored count over a guess", () => {
        const values = read({ "@pages": 3, page2Button1: "media:mute", "button1@2": "media:stop", "@name@3": "  Games  " });
        expect(values["@pages"]).toBe(3);
        expect(values["button1@2"]).toBe("media:stop");
        expect(values["@name@3"]).toBe("Games");
    });

    it("drop values of pages past the count, unfit values and bad names", () => {
        const values = read({ "@pages": 2, "button1@3": "media:stop", "knob1@2": "bass", "@name@2": "a\u0007b", "@pages@2": 4 });
        expect(Object.keys(values).sort()).toEqual(["@pages", "button1", "knob1", "lights"]);
        expect(read({ "@pages": 99 })["@pages"]).toBe(1);
    });

    it("read a page without its own value from the page default, else page 1", () => {
        const values = read({ knob1: "mic", "@pages": 2 });
        expect(plugins.pluginPageValue(BUTTON, values, 2)).toBeNull();
        expect(plugins.pluginPageValue(KNOB, values, 2)).toBe("mic");
        expect(plugins.pluginPageValue(BUTTON, values, 1)).toBe("media:play");
    });

    it("accept a change to a later page only for a paged setting within the page limit", () => {
        expect(plugins.readPluginSettingChange(SETTINGS, "button1@2", "media:mute")).toEqual({ key: "button1@2", value: "media:mute" });
        expect(plugins.readPluginSettingChange(SETTINGS, "lights@2", false)).toBeNull();
        expect(plugins.readPluginSettingChange(SETTINGS, "button1@11", null)).toBeNull();
        expect(plugins.readPluginSettingChange(SETTINGS, "button1@1", null)).toBeNull();
        expect(plugins.readPluginSettingChange(SETTINGS, "knob1@2", "bass")).toBeNull();
    });
});

describe("page requests", () => {
    const three = read({ "@pages": 3, button1: "a", "button1@2": "b", "button1@3": "c", "@name@2": "Two" });

    it("add an empty page at the end and refuse past the limit", () => {
        const added = apply(three, { op: "page-add", name: "Four" });
        expect(added).toMatchObject({ ok: true, page: 4 });
        if (!added.ok) return;
        expect(added.values["@pages"]).toBe(4);
        expect(added.values["@name@4"]).toBe("Four");
        expect(plugins.pluginPageValue(BUTTON, added.values, 4)).toBeNull();
        expect(apply(read({ "@pages": plugins.PLUGIN_PAGE_MAX }), { op: "page-add" })).toEqual({ ok: false, error: "full" });
    });

    it("rename a page and give it back its number with an empty name", () => {
        const renamed = apply(three, { op: "page-rename", page: 1, name: " Main " });
        expect(renamed.ok && plugins.pluginPageName(renamed.values, 1)).toBe("Main");
        const cleared = apply(three, { op: "page-rename", page: 2, name: "" });
        expect(cleared.ok && plugins.pluginPageName(cleared.values, 2)).toBeNull();
        expect(apply(three, { op: "page-rename", page: 4, name: "x" })).toEqual({ ok: false, error: "not-found" });
    });

    it("move a page with its name and values, including to the front", () => {
        const moved = apply(three, { op: "page-move", page: 3, to: 1 });
        expect(moved).toMatchObject({ ok: true, page: 1 });
        if (!moved.ok) return;
        expect([1, 2, 3].map((page) => plugins.pluginPageValue(BUTTON, moved.values, page))).toEqual(["c", "a", "b"]);
        expect(plugins.pluginPageName(moved.values, 3)).toBe("Two");
        expect(plugins.pluginPageName(moved.values, 2)).toBeNull();
    });

    it("keep a page that inherited page 1 showing the same after page 1 moves", () => {
        const values = read({ "@pages": 2, knob1: "mic" });
        const moved = apply(values, { op: "page-move", page: 1, to: 2 });
        expect(moved.ok && [1, 2].map((page) => plugins.pluginPageValue(KNOB, moved.values, page))).toEqual(["mic", "mic"]);
    });

    it("duplicate a page right after it", () => {
        const copied = apply(three, { op: "page-duplicate", page: 2 });
        expect(copied).toMatchObject({ ok: true, page: 3 });
        if (!copied.ok) return;
        expect([1, 2, 3, 4].map((page) => plugins.pluginPageValue(BUTTON, copied.values, page))).toEqual(["a", "b", "b", "c"]);
    });

    it("delete a page, renumber the rest and never delete the last one", () => {
        const deleted = apply(three, { op: "page-delete", page: 2 });
        expect(deleted).toMatchObject({ ok: true, page: 2 });
        if (!deleted.ok) return;
        expect(deleted.values["@pages"]).toBe(2);
        expect([1, 2].map((page) => plugins.pluginPageValue(BUTTON, deleted.values, page))).toEqual(["a", "c"]);
        expect(deleted.values["@name@2"]).toBeUndefined();
        expect(deleted.values["button1@3"]).toBeUndefined();
        expect(apply(read({}), { op: "page-delete", page: 1 })).toEqual({ ok: false, error: "last" });
    });

    it("leave settings that are not paged untouched", () => {
        const values = { ...three, lights: false };
        const deleted = apply(values, { op: "page-delete", page: 1 });
        expect(deleted.ok && deleted.values.lights).toBe(false);
    });

    it("write values that read back the same", () => {
        const moved = apply(three, { op: "page-move", page: 1, to: 3 });
        expect(moved.ok && read(moved.values)).toEqual(moved.ok && moved.values);
    });
});

describe("pages in a profile", () => {
    it("are the profile's own, with none of the file's later pages showing through", () => {
        const profiles: plugins.PluginProfiles = { manual: null, list: [{ id: "work", name: "Work", rules: plugins.NO_PLUGIN_PROFILE_RULES, values: { button1: "media:next", "@pages": 1 } }] };
        const flat = { button1: "media:play", "button1@2": "media:mute", "@name@2": "Games", "@pages": 2, lights: true };
        expect(plugins.pluginProfileValues(flat, profiles, "work")).toEqual({ button1: "media:next", "@pages": 1, lights: true });
    });
});
