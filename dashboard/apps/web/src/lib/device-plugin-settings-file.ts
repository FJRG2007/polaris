/**
 * A device plugin's settings as a file, and a file read back as a preview of
 * what it would change (the plugin page's Export and Import).
 *
 * A file is a Polaris profile file (`@polaris/core/device-plugins`,
 * `pluginProfileFileSchema`), so the profiles' own Import reads one as a new
 * profile and this Import reads one of theirs. Passwords and tokens (`text`
 * settings marked `secret`) are never written, and never taken from a file.
 *
 * Import also takes Hercules Stream Control's own settings file; telling the
 * two apart is by content, and the Stream Control file is read by the desktop
 * app (`official` request `parse`), which keeps nothing of it.
 */

import {
    MAX_PLUGIN_PROFILE_FILE_BYTES,
    NO_PLUGIN_PROFILE_RULES,
    PLUGIN_PROFILE_FILE_FORMAT,
    pluginProfileFileSchema,
    profiledPluginSettings,
    readPluginSettingChange,
    type PluginManifest,
    type PluginProfileFile,
    type PluginSetting,
    type PluginSettingValue
} from "@polaris/core/device-plugins";

/** The largest settings file written or read: a profile file's ceiling. */
export const MAX_SETTINGS_FILE_BYTES = MAX_PLUGIN_PROFILE_FILE_BYTES;
/** The largest Stream Control file the desktop app reads (`MAX_INI_BYTES`). */
export const MAX_STREAM_CONTROL_BYTES = 2 * 1024 * 1024;

type Values = Readonly<Record<string, PluginSettingValue>>;

/** The settings a file carries: every grouped one (a profile's) except passwords and tokens. */
export function transferableSettings(settings: readonly PluginSetting[]): PluginSetting[] {
    return profiledPluginSettings(settings).filter((setting) => !(setting.kind === "text" && setting.secret));
}

/**
 * The settings in use as a file. When the pictures would take it past the
 * ceiling, the largest are left out until it fits (`dropped`, their keys).
 */
export function settingsFile(manifest: Pick<PluginManifest, "id" | "name" | "settings">, values: Values): { readonly file: PluginProfileFile; readonly text: string; readonly dropped: readonly string[]; } {
    const kept: Record<string, PluginSettingValue> = {};
    for (const setting of transferableSettings(manifest.settings)) kept[setting.key] = Object.hasOwn(values, setting.key) ? (values[setting.key] ?? null) : setting.default;
    const file: PluginProfileFile = {
        format: PLUGIN_PROFILE_FILE_FORMAT,
        version: 1,
        plugin: manifest.id,
        name: manifest.name.trim().slice(0, 40) || manifest.id,
        rules: NO_PLUGIN_PROFILE_RULES,
        values: kept,
        actions: []
    };
    const pictures = manifest.settings
        .filter((setting) => setting.kind === "image" && typeof kept[setting.key] === "string" && kept[setting.key] !== "")
        .map((setting) => setting.key)
        .sort((a, b) => String(kept[b]).length - String(kept[a]).length);
    const dropped: string[] = [];
    let text = JSON.stringify(file, null, 2);
    while (new TextEncoder().encode(text).length > MAX_SETTINGS_FILE_BYTES && pictures.length > 0) {
        const key = pictures.shift()!;
        kept[key] = "";
        dropped.push(key);
        text = JSON.stringify(file, null, 2);
    }
    return { file, text: `${text}\n`, dropped };
}

export type SettingsFileRead =
    | { readonly kind: "polaris"; readonly values: Readonly<Record<string, unknown>>; }
    | { readonly kind: "streamControl"; readonly text: string; }
    | { readonly kind: "error"; readonly error: "notSettings" | "otherDevice" | "tooBig"; };

/** Stream Control's file: an ini with a device section and its pages (`hercules-official.ts`, `importStreamControl`). */
function looksLikeStreamControl(text: string): boolean {
    return /^\[Device_SN_[^\]\r\n]*\]\s*$/m.test(text) && /^pages\\page_\d{1,2}\\pageContent\\/m.test(text);
}

/** What a picked file is: a Polaris settings file for this plugin, Stream Control's, or neither. */
export function readSettingsFile(text: string, plugin: string): SettingsFileRead {
    if (text.length > MAX_SETTINGS_FILE_BYTES) return { kind: "error", error: "tooBig" };
    if (text.trimStart().startsWith("{")) {
        let raw: unknown;
        try {
            raw = JSON.parse(text);
        } catch {
            return { kind: "error", error: "notSettings" };
        }
        const parsed = pluginProfileFileSchema.safeParse(raw);
        if (!parsed.success) return { kind: "error", error: "notSettings" };
        if (parsed.data.plugin !== plugin) return { kind: "error", error: "otherDevice" };
        return { kind: "polaris", values: parsed.data.values };
    }
    if (looksLikeStreamControl(text)) return text.length > MAX_STREAM_CONTROL_BYTES ? { kind: "error", error: "tooBig" } : { kind: "streamControl", text };
    return { kind: "error", error: "notSettings" };
}

export interface SettingChange {
    readonly setting: PluginSetting;
    readonly before: PluginSettingValue;
    readonly after: PluginSettingValue;
}

/**
 * What applying `incoming` to the settings in use changes, setting by
 * setting in the manifest's order. A value that does not fit its setting
 * (another version, a damaged file) changes nothing and is counted in
 * `unfit`; a key the plugin does not have, or a secret, is ignored.
 */
export function settingsChanges(settings: readonly PluginSetting[], current: Values, incoming: Readonly<Record<string, unknown>>): { readonly changes: readonly SettingChange[]; readonly unfit: number; } {
    const changes: SettingChange[] = [];
    let unfit = 0;
    for (const setting of transferableSettings(settings)) {
        if (!Object.hasOwn(incoming, setting.key)) continue;
        const fitted = readPluginSettingChange(settings, setting.key, incoming[setting.key]);
        if (!fitted) {
            unfit++;
            continue;
        }
        const before = Object.hasOwn(current, setting.key) ? (current[setting.key] ?? null) : setting.default;
        if (before !== fitted.value) changes.push({ setting, before, after: fitted.value });
    }
    return { changes, unfit };
}

/** The changes as one patch to apply, or the patch that puts the settings back as they were. */
export function changesPatch(changes: readonly SettingChange[], side: "after" | "before"): Record<string, PluginSettingValue> {
    return Object.fromEntries(changes.map((change) => [change.setting.key, change[side]]));
}
