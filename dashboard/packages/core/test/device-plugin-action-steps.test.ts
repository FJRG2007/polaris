import { describe, expect, it } from "vitest";
import * as plugins from "../src/device-plugins.js";

const SETTINGS: plugins.PluginSetting[] = [
    {
        kind: "action",
        key: "button1",
        label: { "en-US": "Button 1" },
        default: "call.mic",
        paged: true,
        pageDefault: null
    },
    { kind: "action", key: "hold1", label: { "en-US": "Hold 1" }, default: null },
    { kind: "toggle", key: "lights", label: { "en-US": "Lights" }, default: true }
];

const read = (stored: unknown) => plugins.readPluginSettingValues(SETTINGS, stored);

describe("a control's steps", () => {
    it("read an old single action as a list of one, and nothing as no steps", () => {
        expect(plugins.readActionSteps("device:discord.mute")).toEqual([
            { action: "device:discord.mute" }
        ]);
        expect(plugins.readActionSteps(null)).toEqual([]);
        expect(plugins.readActionSteps("")).toBeUndefined();
        expect(plugins.readActionSteps(7)).toBeUndefined();
        expect(plugins.actionStepsOf(undefined)).toEqual([]);
    });

    it("keep their order and delays, and refuse a list with one bad step or too many", () => {
        const list = [{ action: "device:discord.mute" }, { action: "call.mic", delay: 250 }];
        expect(plugins.readActionSteps(list)).toEqual(list);
        expect(plugins.readActionSteps([{ action: "a", delay: 0 }])).toEqual([{ action: "a" }]);
        expect(plugins.readActionSteps([{ action: "a" }, { action: 3 }])).toBeUndefined();
        expect(plugins.readActionSteps([{ action: "a", delay: -1 }])).toBeUndefined();
        expect(
            plugins.readActionSteps([
                { action: "a", delay: plugins.PLUGIN_ACTION_DELAY_MAX_MS + 1 }
            ])
        ).toBeUndefined();
        expect(
            plugins.readActionSteps(
                Array.from({ length: plugins.PLUGIN_ACTION_STEPS_MAX + 1 }, () => ({ action: "a" }))
            )
        ).toBeUndefined();
    });

    it("are stored as the plain action for one step, so every old file and older app keeps reading them", () => {
        expect(plugins.actionStepsValue([])).toBeNull();
        expect(plugins.actionStepsValue([{ action: "call.mic" }])).toBe("call.mic");
        const waits = [{ action: "call.mic", delay: 100 }];
        expect(plugins.actionStepsValue(waits)).toEqual(waits);
        const two = [{ action: "call.mic" }, { action: "call.deafen" }];
        expect(plugins.actionStepsValue(two)).toEqual(two);
    });

    it("migrate a saved layout without losing anything: old text stays, lists load whole", () => {
        const list = [{ action: "device:discord.mute" }, { action: "call.mic", delay: 250 }];
        expect(read({ button1: "call.deafen", hold1: null }).button1).toBe("call.deafen");
        expect(read({ button1: list, hold1: [{ action: "call.camera" }] })).toEqual({
            button1: list,
            hold1: "call.camera",
            lights: true,
            "@pages": 1
        });
        expect(plugins.actionStepsOf(read({ button1: "call.deafen" }).button1)).toEqual([
            { action: "call.deafen" }
        ]);
    });

    it("fall back to the default for a damaged list, and drop nothing else", () => {
        expect(read({ button1: [{ action: 1 }], lights: false })).toMatchObject({
            button1: "call.mic",
            lights: false
        });
    });

    it("are accepted as a change, on a later page too, and refused when they do not fit", () => {
        const list = [{ action: "call.mic" }, { action: "call.deafen", delay: 500 }];
        expect(plugins.readPluginSettingChange(SETTINGS, "hold1", list)).toEqual({
            key: "hold1",
            value: list
        });
        expect(plugins.readPluginSettingChange(SETTINGS, "button1@2", list)).toEqual({
            key: "button1@2",
            value: list
        });
        expect(plugins.readPluginSettingChange(SETTINGS, "hold1", [{ action: "" }])).toBeNull();
        expect(plugins.readPluginSettingChange(SETTINGS, "lights", list)).toBeNull();
    });

    it("travel between the app and a page", () => {
        expect(
            plugins.pluginSettingValueSchema.safeParse([{ action: "a", delay: 5 }]).success
        ).toBe(true);
        expect(
            plugins.pluginSettingValueSchema.safeParse([{ action: "a", delay: "5" }]).success
        ).toBe(false);
    });

    it("compare by their steps, so a copied page keeps its list", () => {
        const list = [{ action: "call.mic" }, { action: "call.deafen" }];
        expect(plugins.sameSettingValue(list, [...list])).toBe(true);
        expect(plugins.sameSettingValue(list, [list[0]])).toBe(false);
        const values = read({
            "@pages": 2,
            button1: list,
            "button1@2": [{ action: "call.camera" }, { action: "call.share" }]
        });
        const copied = plugins.applyPluginPageRequest(SETTINGS, values, {
            op: "page-duplicate",
            page: 2
        });
        expect(copied.ok).toBe(true);
        if (!copied.ok) return;
        expect(
            [1, 2, 3].map((page) =>
                plugins
                    .actionStepsOf(plugins.pluginPageValue(SETTINGS[0]!, copied.values, page))
                    .map((step) => step.action)
            )
        ).toEqual([
            ["call.mic", "call.deafen"],
            ["call.camera", "call.share"],
            ["call.camera", "call.share"]
        ]);
    });
});

describe("a profile file with lists", () => {
    const GROUPED: plugins.PluginSetting[] = [
        {
            kind: "action",
            key: "button1",
            group: "buttons",
            label: { "en-US": "Button 1" },
            default: null
        }
    ];
    const OBS: plugins.DeviceAction = {
        id: "obs",
        name: "OBS",
        steps: [{ kind: "website", url: "https://example.test/" }]
    };
    const list = [{ action: "custom:obs" }, { action: "call.mic" }, { action: "custom:gone" }];

    it("exports every custom action any step runs", () => {
        const file = plugins.exportPluginProfile(
            "hercules",
            GROUPED,
            { button1: list },
            plugins.NO_PLUGIN_PROFILES,
            "default",
            [OBS]
        );
        expect(file?.actions).toEqual([OBS]);
        expect(file?.values.button1).toEqual(list);
    });

    it("imports a list step by step: the carried action under its new id, the missing one dropped, the rest kept", () => {
        const file = JSON.parse(
            JSON.stringify(
                plugins.exportPluginProfile(
                    "hercules",
                    GROUPED,
                    { button1: list },
                    plugins.NO_PLUGIN_PROFILES,
                    "default",
                    [OBS]
                )
            )
        );
        let count = 0;
        const read = plugins.importPluginProfile(
            "hercules",
            GROUPED,
            plugins.NO_PLUGIN_PROFILES,
            file,
            { actions: 10 },
            () => "p1",
            () => `a${++count}`
        );
        expect(read.ok && read.profiles.list[0]?.values.button1).toEqual([
            { action: "custom:a1" },
            { action: "call.mic" }
        ]);
    });
});
