/**
 * A device plugin's settings as a file, and a file read back as a preview of
 * what it would change (the plugin page's Export and Import).
 *
 * A file is a Polaris profile file (`@polaris/core/device-plugins`,
 * `pluginProfileFileSchema`), so the profiles' own Import reads one as a new
 * profile and this Import reads one of theirs. Passwords and tokens (`text`
 * settings marked `secret`) are never written, and never taken from a file.
 *
 * Import also takes the file of the other app a plugin names as its import
 * source (`importSource` in its manifest): anything that is not a Polaris
 * file goes to the desktop app (`official` request `parse`), which tells
 * whether it is that app's and keeps nothing of it.
 */

import {
    MAX_PLUGIN_PROFILE_FILE_BYTES,
    NO_PLUGIN_PROFILE_RULES,
    PLUGIN_PAGE_MAX,
    PLUGIN_PAGES_KEY,
    PLUGIN_PROFILE_FILE_FORMAT,
    pluginPageCount,
    pluginPageKey,
    pluginPageName,
    pluginPageNameKey,
    pluginPageValue,
    pluginProfileFileSchema,
    profiledPluginSettings,
    readPluginSettingChange,
    readPluginSettingValues,
    sameSettingValue,
    type PluginManifest,
    type PluginProfileFile,
    type PluginSetting,
    type PluginSettingValue
} from "@polaris/core/device-plugins";

/** The largest settings file written or read: a profile file's ceiling. */
export const MAX_SETTINGS_FILE_BYTES = MAX_PLUGIN_PROFILE_FILE_BYTES;
/** The largest import source file the desktop app reads (`officialRequestSchema`, `parse`). */
export const MAX_SOURCE_FILE_BYTES = 2 * 1024 * 1024;

type Values = Readonly<Record<string, PluginSettingValue>>;

/** The settings a file carries: every grouped one (a profile's) except passwords and tokens. */
export function transferableSettings(settings: readonly PluginSetting[]): PluginSetting[] {
    return profiledPluginSettings(settings).filter(
        (setting) => !(setting.kind === "text" && setting.secret)
    );
}

/**
 * The settings in use as a file. When the pictures would take it past the
 * ceiling, the largest are left out until it fits (`dropped`, their keys).
 */
export function settingsFile(
    manifest: Pick<PluginManifest, "id" | "name" | "settings">,
    values: Values
): {
    readonly file: PluginProfileFile;
    readonly text: string;
    readonly dropped: readonly string[];
} {
    const kept: Record<string, PluginSettingValue> = {};
    const transferable = transferableSettings(manifest.settings);
    for (const setting of transferable)
        kept[setting.key] = Object.hasOwn(values, setting.key)
            ? (values[setting.key] ?? null)
            : setting.default;
    // Pages travel too: their count, their names and each later page's own values.
    const paged = transferable.filter((setting) => setting.paged === true);
    if (paged.length > 0) {
        const count = pluginPageCount(values);
        kept[PLUGIN_PAGES_KEY] = count;
        for (let page = 1; page <= count; page += 1) {
            const name = pluginPageName(values, page);
            if (name !== null) kept[pluginPageNameKey(page)] = name;
            if (page === 1) continue;
            for (const setting of paged) {
                const key = pluginPageKey(setting.key, page);
                if (Object.hasOwn(values, key)) kept[key] = values[key] ?? null;
            }
        }
    }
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
        .filter(
            (setting) =>
                setting.kind === "image" &&
                typeof kept[setting.key] === "string" &&
                kept[setting.key] !== ""
        )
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
    | { readonly kind: "polaris"; readonly values: Readonly<Record<string, unknown>> }
    | { readonly kind: "source"; readonly text: string }
    | { readonly kind: "error"; readonly error: "notSettings" | "otherDevice" | "tooBig" };

/**
 * What a picked file is: a Polaris settings file for this plugin, one for the
 * desktop app to read as the plugin's import source (`source`, only when the
 * plugin has one), or neither.
 */
export function readSettingsFile(
    text: string,
    plugin: string,
    hasSource = false
): SettingsFileRead {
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
    if (!hasSource) return { kind: "error", error: "notSettings" };
    return text.length > MAX_SOURCE_FILE_BYTES
        ? { kind: "error", error: "tooBig" }
        : { kind: "source", text };
}

export interface SettingChange {
    /** The stored key: the setting's own, or `key@N` for a later page. */
    readonly key: string;
    /** The page the change is on; 1 for a setting without pages. */
    readonly page: number;
    readonly setting: PluginSetting;
    readonly before: PluginSettingValue;
    readonly after: PluginSettingValue;
}

/** The pages a file holds, when the plugin has pages: how many, and the names they were given. */
export interface IncomingPages {
    readonly count: number;
    readonly names: Readonly<Record<number, string>>;
}

/**
 * What applying `incoming` to the settings in use changes, setting by
 * setting in the manifest's order, then page by page. A value that does not
 * fit its setting (another version, a damaged file) changes nothing and is
 * counted in `unfit`; a key the plugin does not have, or a secret, is
 * ignored. `pages` is what the file holds of pages, so the pages it has
 * beyond the ones in use can be added before its values are applied.
 */
export function settingsChanges(
    settings: readonly PluginSetting[],
    current: Values,
    incoming: Readonly<Record<string, unknown>>
): {
    readonly changes: readonly SettingChange[];
    readonly unfit: number;
    readonly pages: IncomingPages | null;
} {
    const changes: SettingChange[] = [];
    let unfit = 0;
    const transferable = transferableSettings(settings);
    const consider = (
        setting: PluginSetting,
        key: string,
        page: number,
        from: Readonly<Record<string, unknown>>
    ) => {
        if (!Object.hasOwn(from, key)) return;
        const fitted = readPluginSettingChange(settings, key, from[key]);
        if (!fitted) {
            unfit++;
            return;
        }
        const before = pluginPageValue(
            setting,
            current as Record<string, PluginSettingValue>,
            page
        );
        if (!sameSettingValue(before, fitted.value))
            changes.push({ key, page, setting, before, after: fitted.value });
    };
    for (const setting of transferable) consider(setting, setting.key, 1, incoming);
    const paged = transferable.filter((setting) => setting.paged === true);
    if (paged.length === 0) return { changes, unfit, pages: null };
    // The file's own reading of its pages: its count, or for one without it, the last page it set anything on.
    // A key the file names itself is read as written, so a value that does not fit is counted; one only the
    // reading has came from a file from before pages, which brings its old second page this way.
    const read = readPluginSettingValues(settings, incoming);
    const count = Math.min(pluginPageCount(read), PLUGIN_PAGE_MAX);
    for (let page = 2; page <= count; page += 1) {
        for (const setting of paged) {
            const key = pluginPageKey(setting.key, page);
            consider(setting, key, page, Object.hasOwn(incoming, key) ? incoming : read);
        }
    }
    const names: Record<number, string> = {};
    for (let page = 1; page <= count; page += 1) {
        const name = pluginPageName(read, page);
        if (name !== null) names[page] = name;
    }
    return { changes, unfit, pages: { count, names } };
}

/** The changes as one patch to apply, or the patch that puts the settings back as they were. */
export function changesPatch(
    changes: readonly SettingChange[],
    side: "after" | "before"
): Record<string, PluginSettingValue> {
    return Object.fromEntries(changes.map((change) => [change.key, change[side]]));
}
