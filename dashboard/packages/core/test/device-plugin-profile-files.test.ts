import { describe, expect, it } from "vitest";
import * as plugins from "../src/device-plugins.js";

const SETTINGS: plugins.PluginSetting[] = [
    { kind: "toggle", key: "enabled", label: { "en-US": "On" }, default: true },
    { kind: "choice", key: "knob1", group: "knobs", label: { "en-US": "Knob 1" }, default: "calls", options: ["calls", "music"].map((value) => ({ value, label: { "en-US": value } })) },
    { kind: "action", key: "button1", group: "buttons", label: { "en-US": "Button 1" }, default: null },
    { kind: "action", key: "button2", group: "buttons", label: { "en-US": "Button 2" }, default: null }
];

const OPEN: plugins.DeviceAction = { id: "open-notes", name: "Notes", steps: [{ kind: "website", url: "https://example.com/notes" }] };
const OTHER: plugins.DeviceAction = { id: "unused", name: "Unused", steps: [{ kind: "delay", ms: 10 }, { kind: "website", url: "https://example.com/" }] };
const rules = (over: Partial<plugins.PluginProfileRules>) => ({ ...plugins.NO_PLUGIN_PROFILE_RULES, ...over });

const STORED: plugins.PluginProfiles = {
    manual: null,
    list: [{ id: "work", name: "Work", rules: rules({ game: true, apps: ["excel"] }), values: { knob1: "music", button1: "custom:open-notes", button2: "mic.toggle" } }]
};
const FLAT = { enabled: false, knob1: "calls", button1: null, button2: "launcher:system:lock" } as Record<string, plugins.PluginSettingValue>;

function counter(prefix: string) {
    let next = 0;
    return () => `${prefix}${++next}`;
}

describe("a profile saved to a file", () => {
    it("carries the profile's grouped settings and only the custom actions its buttons run", () => {
        const file = plugins.exportPluginProfile("hercules-stream100", SETTINGS, FLAT, STORED, "work", [OPEN, OTHER]);
        expect(file).toEqual({
            format: plugins.PLUGIN_PROFILE_FILE_FORMAT,
            version: 1,
            plugin: "hercules-stream100",
            name: "Work",
            rules: rules({ game: true, apps: ["excel"] }),
            values: { knob1: "music", button1: "custom:open-notes", button2: "mic.toggle" },
            actions: [OPEN]
        });
        // Settings outside the groups are this computer's, never in the file.
        expect(file?.values).not.toHaveProperty("enabled");
    });

    it("saves Default from the settings file, and nothing for a profile that is gone", () => {
        const file = plugins.exportPluginProfile("hercules-stream100", SETTINGS, FLAT, STORED, "default", [OPEN]);
        expect(file?.name).toBe("Default");
        expect(file?.values).toEqual({ knob1: "calls", button1: null, button2: "launcher:system:lock" });
        expect(file?.actions).toEqual([]);
        expect(plugins.exportPluginProfile("hercules-stream100", SETTINGS, FLAT, STORED, "gone", [OPEN])).toBeNull();
    });
});

describe("a profile read back from a file", () => {
    const file = () => JSON.parse(JSON.stringify(plugins.exportPluginProfile("hercules-stream100", SETTINGS, FLAT, STORED, "work", [OPEN, OTHER]))) as unknown;

    it("becomes a new profile, with a free name and its actions under ids of their own", () => {
        const read = plugins.importPluginProfile("hercules-stream100", SETTINGS, STORED, file(), { actions: 10 }, counter("p"), counter("a"));
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(read.id).toBe("p1");
        const added = read.profiles.list.at(-1);
        expect(added).toEqual({ id: "p1", name: "Work (2)", rules: rules({ game: true, apps: ["excel"] }), values: { knob1: "music", button1: "custom:a1", button2: "mic.toggle" } });
        expect(read.actions).toEqual([{ ...OPEN, id: "a1" }]);
        expect(read.profiles.list[0]).toEqual(STORED.list[0]);
    });

    it("empties a button whose custom action the file does not carry, and refits unknown values", () => {
        const raw = file() as { values: Record<string, unknown>; actions: unknown[] };
        raw.actions = [];
        raw.values.knob1 = "radio";
        raw.values.enabled = true;
        const read = plugins.importPluginProfile("hercules-stream100", SETTINGS, plugins.NO_PLUGIN_PROFILES, raw, { actions: 10 }, counter("p"), counter("a"));
        expect(read.ok && read.profiles.list[0]).toEqual({ id: "p1", name: "Work", rules: rules({ game: true, apps: ["excel"] }), values: { knob1: "calls", button1: null, button2: "mic.toggle" } });
        expect(read.ok && read.actions).toEqual([]);
    });

    it("refuses what is not a profile, another plugin's, a full list and actions with no room", () => {
        const at = (raw: unknown, profiles = STORED, room = 10) => plugins.importPluginProfile("hercules-stream100", SETTINGS, profiles, raw, { actions: room }, counter("p"), counter("a"));
        expect(at({ hello: 1 })).toEqual({ ok: false, error: "not-a-profile" });
        expect(at("text")).toEqual({ ok: false, error: "not-a-profile" });
        const bad = file() as { actions: { steps: unknown[] }[] };
        bad.actions[0]!.steps = [{ kind: "run", file: "cmd.exe", args: [] }];
        expect(at(bad)).toEqual({ ok: false, error: "not-a-profile" });
        expect(at({ ...(file() as object), plugin: "elgato-other" })).toEqual({ ok: false, error: "other-plugin" });
        const full: plugins.PluginProfiles = { manual: null, list: Array.from({ length: plugins.MAX_PLUGIN_PROFILES }, (_, index) => ({ id: `x${index}`, name: `X${index}`, rules: plugins.NO_PLUGIN_PROFILE_RULES, values: {} })) };
        expect(at(file(), full)).toEqual({ ok: false, error: "full" });
        expect(at(file(), STORED, 0)).toEqual({ ok: false, error: "too-many-actions" });
    });

    it("keeps a numbered name within the 40 characters a name has", () => {
        const long = "L".repeat(40);
        const raw = { ...(file() as object), name: long };
        const taken: plugins.PluginProfiles = { manual: null, list: [{ id: "l", name: long, rules: plugins.NO_PLUGIN_PROFILE_RULES, values: {} }] };
        const read = plugins.importPluginProfile("hercules-stream100", SETTINGS, taken, raw, { actions: 10 }, counter("p"), counter("a"));
        expect(read.ok && read.profiles.list[1]?.name).toBe(`${"L".repeat(36)} (2)`);
    });
});
