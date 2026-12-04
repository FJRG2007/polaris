/**
 * A device plugin's settings as a file: what is written (never a password or
 * a token, pictures only while they fit), what a picked file is read as (a
 * Polaris file for this device, one for the desktop app to read as the
 * plugin's import source, or neither), and what
 * applying it would change, with the way back.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readPluginManifest, readPluginSettingValues, type PluginManifest } from "@polaris/core/device-plugins";
import { changesPatch, MAX_SETTINGS_FILE_BYTES, readSettingsFile, settingsChanges, settingsFile } from "@/lib/device-plugin-settings-file";

const manifest = readPluginManifest(JSON.parse(readFileSync(join(process.cwd(), "../../../clients/device-plugins/hercules-stream100/manifest.json"), "utf8")))!;
const defaults = readPluginSettingValues(manifest.settings, {});
const PICTURE = "data:image/png;base64,iVBORw0KGgo=";

describe("export", () => {
    it("writes every grouped setting but the password, pictures included", () => {
        const values = { ...defaults, streamSecret: "hunter2-token", backgroundImage: PICTURE, knob2: "apps", programs: "2: Brave Browser" };
        const { file, text, dropped } = settingsFile(manifest, values);
        expect(file.plugin).toBe("hercules-stream100");
        expect(file.values.knob2).toBe("apps");
        expect(file.values.programs).toBe("2: Brave Browser");
        expect(file.values.backgroundImage).toBe(PICTURE);
        expect("streamSecret" in file.values).toBe(false);
        expect(text).not.toContain("hunter2-token");
        expect(dropped).toEqual([]);
        // Its own Import reads it back as this device's settings.
        expect(readSettingsFile(text, "hercules-stream100")).toMatchObject({ kind: "polaris", values: { knob2: "apps" } });
    });

    it("leaves the largest pictures out until the file fits", () => {
        const big = (size: number) => `data:image/png;base64,${"A".repeat(size)}`;
        const pictures: PluginManifest = {
            ...manifest,
            settings: Array.from({ length: 9 }, (_, index) => ({ kind: "image" as const, key: `picture${index}`, group: "look", label: { "en-US": "Picture" }, width: 10, height: 10, default: "" as const }))
        };
        const values = Object.fromEntries(pictures.settings.map((setting, index) => [setting.key, big(1_900_000 - index)]));
        const { text, dropped } = settingsFile(pictures, values);
        expect(dropped).toEqual(["picture0"]);
        expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(MAX_SETTINGS_FILE_BYTES);
    });
});

describe("reading a picked file", () => {
    const polaris = (plugin: string) => JSON.stringify({ format: "polaris-device-profile", version: 1, plugin, name: "Mine", rules: { call: false, meeting: false, game: false, apps: [] }, values: { knob1: "music" }, actions: [] });

    it("tells a Polaris file, one for the import source and anything else apart", () => {
        expect(readSettingsFile(polaris("hercules-stream100"), "hercules-stream100")).toEqual({ kind: "polaris", values: { knob1: "music" } });
        expect(readSettingsFile(polaris("other-device"), "hercules-stream100")).toEqual({ kind: "error", error: "otherDevice" });
        expect(readSettingsFile("{ not json", "hercules-stream100")).toEqual({ kind: "error", error: "notSettings" });
        expect(readSettingsFile(JSON.stringify({ values: {} }), "hercules-stream100")).toEqual({ kind: "error", error: "notSettings" });
        const ini = ["[General]", "Token=fixture-token", "[Device_SN_0000000000000000]", "pages\\page_0\\pageContent\\1\\knobDescriptor=@Variant()"].join("\r\n");
        // Whether it is the import source's own file is the desktop app's call, not the page's.
        expect(readSettingsFile(ini, "hercules-stream100", true)).toEqual({ kind: "source", text: ini });
        expect(readSettingsFile("[General]\nfirst_time=false\n", "hercules-stream100", true)).toEqual({ kind: "source", text: "[General]\nfirst_time=false\n" });
        // A plugin with no import source takes only Polaris' own files.
        expect(readSettingsFile(ini, "hercules-stream100")).toEqual({ kind: "error", error: "notSettings" });
        expect(readSettingsFile(`${ini}\n${"x".repeat(2 * 1024 * 1024)}`, "hercules-stream100", true)).toEqual({ kind: "error", error: "tooBig" });
    });
});

describe("what an import changes", () => {
    it("lists only real changes, counts values that do not fit, never takes a password, and undoes exactly", () => {
        const current = { ...defaults, knob1: "calls", streamSecret: "mine" };
        const { changes, unfit } = settingsChanges(manifest.settings, current, {
            knob1: "calls",
            knob2: "apps",
            programs: "2: Brave Browser",
            button4: "device:page.next",
            knob3: "not-a-choice",
            brightness: 900,
            streamSecret: "theirs",
            unknownKey: "x"
        });
        expect(changes.map((change) => change.setting.key)).toEqual(["knob2", "button4", "programs"]);
        expect(unfit).toBe(2);
        expect(changesPatch(changes, "after")).toEqual({ knob2: "apps", button4: "device:page.next", programs: "2: Brave Browser" });
        expect(changesPatch(changes, "before")).toEqual({ knob2: current.knob2, button4: current.button4, programs: "" });
    });
});
