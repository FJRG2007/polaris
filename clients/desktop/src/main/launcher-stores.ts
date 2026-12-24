/**
 * What Windows' own search misses and the launcher should still find: Store
 * and Xbox apps, and games that their store installs without a Start menu
 * shortcut (Epic never makes one, Steam and Ubisoft often do not).
 *
 * Each store is read where it keeps its own list - the places Playnite's
 * library plugins read (github.com/JosefNemec/PlayniteExtensions,
 * `source/Libraries/*Library`) - once per listing, every file bounded in size
 * and every record checked against a schema before it is used. A game is
 * launched the way its store launches it: a fixed URI scheme with ids that were
 * checked here, or, for GOG, the primary executable its own `goggame-*.info`
 * names inside the game's folder. Nothing is ever run through a shell.
 *
 * A game its store is updating stays listed, marked `updating`: its old build
 * is still on disk and the store's own link finishes the update before it
 * starts. Only a first install that never completed is left out. GOG and
 * Ubisoft keep a game's registry entry through an update, so they never hid one.
 */

import { z } from "zod";
import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { win32 } from "node:path";
import * as icons from "./launcher-icons";
import { processQueue } from "./process-queue";
import { canonicalGameName, isGenericGameName } from "@polaris/core/generic-game-names";

/** Every path here is a Windows path from a store or the registry, whatever machine runs the code. */
const { basename, isAbsolute, join, normalize, sep } = win32;

/** How a listed program is started. */
export type AppLaunch =
    /** Handed to the shell as a double-click would: a Start menu shortcut, a macOS bundle. */
    | { readonly kind: "open"; readonly path: string; }
    /** A store's own launch link, from `isVettedLaunchUri`. */
    | { readonly kind: "uri"; readonly uri: string; }
    /** A packaged (Store, Xbox) app, by its AppUserModelID. */
    | { readonly kind: "packaged"; readonly id: string; }
    /**
     * An executable inside a game's own folder, started there - with no
     * arguments, or a store launcher's own launch arguments built from its
     * registry entry (`launcher-programs.ts`), never from typed text.
     */
    | { readonly kind: "exe"; readonly path: string; readonly cwd: string; readonly args?: readonly string[]; };

export interface StoreApp {
    readonly label: string;
    /** Unique per program, also the key the launcher's rows are opened by. */
    readonly path: string;
    readonly launch: AppLaunch;
    /** A file to take the row's picture from: an executable, or an image the store keeps. */
    readonly icon?: string;
    /** The game's own install folder, so a program running from inside it is known as this game. */
    readonly folder?: string;
    /** The store's own id for the game (`steam:252950`, `epic:<namespace>:<catalog item>`),
     *  reported beside a running game so the dashboard can find the store's art. */
    readonly store?: string;
    /** Its store is updating it: still listed and opened as usual, the store finishing the update first. */
    readonly updating?: true;
}

/** The largest store file read: a manifest is a few KB, a library list a few more. */
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_PER_STORE = 1000;
const MAX_LIBRARIES = 32;
/** The drive letters looked through for game folders a store keeps no list of. */
const DRIVES = "CDEFGHIJKLMNOPQRSTUVWXYZ";
/** The longest a registry or PowerShell read may take, and how much it may print. */
const COMMAND_MS = 15_000;
const COMMAND_BYTES = 4 * 1024 * 1024;
/** Programs a listing runs at once (`process-queue.ts`). */
const COMMANDS_AT_ONCE = 2;
const commands = processQueue(COMMANDS_AT_ONCE);

const ID = /^[A-Za-z0-9._-]{1,200}$/;
const AUMID = /^[A-Za-z0-9._-]{1,200}![A-Za-z0-9._-]{1,200}$/;
const LAUNCH_URIS = [
    /^steam:\/\/rungameid\/\d{1,10}$/,
    /^com\.epicgames\.launcher:\/\/apps\/[A-Za-z0-9._-]{1,200}%3A[A-Za-z0-9._-]{1,200}%3A[A-Za-z0-9._-]{1,200}\?action=launch&silent=true$/,
    /^uplay:\/\/launch\/\d{1,10}$/
];

/** Whether `uri` is one of the store launch links this module makes, with ids of the expected shape. */
export function isVettedLaunchUri(uri: string): boolean {
    return LAUNCH_URIS.some((pattern) => pattern.test(uri));
}

/** Whether `id` is a packaged app's AppUserModelID (`Family_hash!App`). */
export function isPackagedAppId(id: string): boolean {
    return AUMID.test(id);
}

const label = z.string().trim().min(1).max(300);
const folder = z.string().min(3).max(1000);

/** A file's contents when it exists and is small enough, else null. */
async function readBounded(path: string, maxBytes = MAX_FILE_BYTES): Promise<string | null> {
    try {
        const info = await stat(path);
        if (!info.isFile() || info.size > maxBytes) return null;
        // Some tools write these files with a byte order mark, which no format here allows for.
        return (await readFile(path, "utf8")).replace(/^﻿/, "");
    } catch {
        return null;
    }
}

async function readJson<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
    const text = await readBounded(path);
    if (text === null) return null;
    try {
        const parsed = schema.safeParse(JSON.parse(text));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** Why a store's reader left something out, counted for the launcher's diagnostics. */
export type SkipReason =
    /** A store file that could not be read or is not in the store's format. */
    | "unreadable"
    /** Ids that would not make a safe launch link. */
    | "badId"
    /** A first install that never finished. */
    | "notInstalled"
    | "uninstalling"
    /** The folder the store names is not on disk. */
    | "missingFolder"
    /** The store's own tools and runtimes. */
    | "tool"
    | "soundtrack"
    /** Downloadable content, an add-on or a mode installed inside another game. */
    | "addon"
    /** An engine plugin, or an entry the store itself hides. */
    | "notGame"
    /** Nothing in its folder that can be started without arguments. */
    | "noLaunch"
    | "limit";

/**
 * What one store's reader saw: where it looked (and whether each place was
 * there), how many games it listed, and how many entries it left out, by
 * reason. Paths and counts only - never a file's contents - so a person can
 * show it when a game is missing.
 */
export interface StoreReport {
    readonly store: "steam" | "epic" | "gog" | "ubisoft";
    readonly places: readonly { readonly path: string; readonly found: boolean; }[];
    readonly found: number;
    readonly skipped: readonly { readonly reason: SkipReason; readonly count: number; }[];
}

/** Collects a `StoreReport` while a reader runs. */
export interface StoreTally {
    look(path: string, found: boolean): void;
    skip(reason: SkipReason): void;
    report(found: number): StoreReport;
}

const MAX_PLACES = 40;

export function storeTally(store: StoreReport["store"]): StoreTally {
    const places: { path: string; found: boolean; }[] = [];
    const skipped = new Map<SkipReason, number>();
    return {
        look(path, found) {
            const known = places.find((place) => place.path.toLowerCase() === path.toLowerCase());
            if (known) known.found ||= found;
            else if (places.length < MAX_PLACES) places.push({ path, found });
        },
        skip(reason) {
            skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
        },
        report(found) {
            return { store, places: [...places], found, skipped: [...skipped].map(([reason, count]) => ({ reason, count })) };
        }
    };
}

async function exists(path: string): Promise<boolean> {
    return stat(path).then(() => true, () => false);
}

/** `relative` inside `root`, or null when it climbs out of it or is absolute. */
function inside(root: string, relative: string): string | null {
    if (!relative || isAbsolute(relative) || /^[A-Za-z]:/.test(relative)) return null;
    const joined = normalize(join(root, relative));
    const base = normalize(root).replace(/[\\/]+$/, "") + sep;
    return joined.toLowerCase().startsWith(base.toLowerCase()) ? joined : null;
}

/** A program's output, or null when it failed, timed out or said too much. */
function run(file: string, args: readonly string[]): Promise<string | null> {
    return commands(() => new Promise<string | null>((resolve) => {
        try {
            execFile(file, args, { timeout: COMMAND_MS, maxBuffer: COMMAND_BYTES, windowsHide: true, encoding: "utf8" }, (error, stdout) =>
                resolve(error ? null : stdout)
            );
        } catch {
            resolve(null);
        }
    }));
}

/** One key of `reg query` output: its full path and its values by lower-cased name. */
export interface RegistryKey {
    readonly key: string;
    readonly values: ReadonlyMap<string, string>;
}

/**
 * `reg query` prints each key's path on a line of its own, then one line per
 * value: four spaces, the name, four spaces, the type, four spaces, the data.
 */
export function parseRegQuery(output: string): RegistryKey[] {
    const keys: { key: string; values: Map<string, string>; }[] = [];
    for (const line of output.split(/\r?\n/)) {
        if (/^HKEY_/.test(line)) {
            keys.push({ key: line.trim(), values: new Map() });
            continue;
        }
        const value = /^ {4}(.+?) {4}(REG_[A-Z_]+)(?: {4}(.*))?$/.exec(line);
        const last = keys[keys.length - 1];
        if (value?.[1] && last) last.values.set(value[1].toLowerCase(), value[3] ?? "");
    }
    return keys;
}

/** `reg query` with these arguments: its output, or null when it failed. */
export function regQuery(args: readonly string[]): Promise<string | null> {
    return run("reg.exe", ["query", ...args]);
}

async function registry(args: readonly string[]): Promise<RegistryKey[]> {
    const output = await regQuery(args);
    return output ? parseRegQuery(output) : [];
}

/** A node of Valve's KeyValues text format: strings, or nested blocks. */
export type Vdf = { [key: string]: string | Vdf; };

/** Valve's KeyValues text (`.vdf`, `.acf`): quoted keys, quoted values or `{ }` blocks, `//` comments. */
export function parseVdf(text: string): Vdf | null {
    const tokens: string[] = [];
    const kinds: ("open" | "close" | "string")[] = [];
    let at = 0;
    while (at < text.length) {
        const char = text.charAt(at);
        if (/\s/.test(char)) at++;
        else if (char === "/" && text[at + 1] === "/") {
            const end = text.indexOf("\n", at);
            at = end === -1 ? text.length : end;
        } else if (char === "{" || char === "}") {
            kinds.push(char === "{" ? "open" : "close");
            tokens.push(char);
            at++;
        } else if (char === "\"") {
            let value = "";
            at++;
            while (at < text.length && text[at] !== "\"") {
                if (text[at] === "\\" && at + 1 < text.length) {
                    const next = text[at + 1];
                    value += next === "n" ? "\n" : next === "t" ? "\t" : next;
                    at += 2;
                } else value += text[at++];
            }
            if (at >= text.length) return null;
            at++;
            kinds.push("string");
            tokens.push(value);
        } else return null;
    }
    let index = 0;
    const block = (depth: number): Vdf | null => {
        const out: Vdf = Object.create(null);
        while (index < tokens.length) {
            if (kinds[index] === "close") {
                index++;
                return depth > 0 ? out : null;
            }
            if (kinds[index] !== "string" || index + 1 >= tokens.length) return null;
            const key = tokens[index++] as string;
            if (kinds[index] === "open") {
                index++;
                if (depth > 16) return null;
                const child = block(depth + 1);
                if (!child) return null;
                out[key] = child;
            } else if (kinds[index] === "string") out[key] = tokens[index++] as string;
            else return null;
        }
        return depth === 0 ? out : null;
    };
    return block(0);
}

/** A value of a VDF block by key, any case. */
function vdfGet(node: Vdf | undefined, key: string): string | Vdf | undefined {
    if (!node) return undefined;
    const found = Object.keys(node).find((name) => name.toLowerCase() === key.toLowerCase());
    return found === undefined ? undefined : node[found];
}

// --- Store and Xbox apps -----------------------------------------------------

const startAppSchema = z.object({ Name: label, AppID: z.string().regex(AUMID), Location: z.string().max(1000).nullish() });
const startAppsSchema = z.union([z.array(z.unknown()).max(5000), z.unknown()]);

/**
 * `Get-StartApps` with each app's package folder beside it (from
 * `Get-AppxPackage`, joined on the family name before the `!`), so its logo can
 * be read from the package's manifest. Fixed text, never built from input.
 */
export const PACKAGED_SCRIPT =
    "$at = @{}; Get-AppxPackage | ForEach-Object { $at[$_.PackageFamilyName] = $_.InstallLocation }; " +
    "Get-StartApps | Where-Object { $_.AppID -like '*!*' } | ForEach-Object { [pscustomobject]@{ Name = $_.Name; AppID = $_.AppID; Location = $at[($_.AppID -split '!')[0]] } } | ConvertTo-Json -Compress";

/**
 * The file a packaged app's logo is drawn from: the manifest's logo for that
 * app, in the variant `pickAsset` takes. Null when the package folder, its
 * manifest or the asset cannot be read.
 */
export async function packagedLogo(location: string | null | undefined, aumid: string): Promise<string | null> {
    if (!location || !folder.safeParse(location).success) return null;
    const manifest = await readBounded(join(location, "AppxManifest.xml"));
    const logo = manifest ? icons.manifestLogo(manifest, aumid.slice(aumid.indexOf("!") + 1)) : null;
    if (!logo) return null;
    const assets = icons.assetFolder(location, logo);
    if (!inside(location, logo)) return null;
    const name = icons.pickAsset(logo, await readdir(assets).catch(() => [] as string[]));
    return name ? join(assets, name) : null;
}

/**
 * The packaged apps the Start menu lists (Store, Xbox and Game Pass games),
 * from `Get-StartApps`: the same list Start shows, with the AppUserModelID
 * that opens each. Desktop programs in it are left out - their shortcuts are
 * already read from the Start menu's folders.
 */
export async function packagedApps(): Promise<StoreApp[]> {
    const script = PACKAGED_SCRIPT;
    const output = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
    if (!output?.trim()) return [];
    let parsed: unknown;
    try {
        parsed = JSON.parse(output);
    } catch {
        return [];
    }
    const list = startAppsSchema.parse(parsed);
    const out: StoreApp[] = [];
    for (const item of Array.isArray(list) ? list : [list]) {
        const app = startAppSchema.safeParse(item);
        if (!app.success || out.length >= MAX_PER_STORE) continue;
        const icon = await packagedLogo(app.data.Location, app.data.AppID);
        // A package that carries a MicrosoftGame.config is an Xbox / Store game.
        const location = app.data.Location && folder.safeParse(app.data.Location).success ? app.data.Location : null;
        const game = location !== null && (await exists(join(location, "MicrosoftGame.config")));
        out.push({
            label: app.data.Name,
            path: `packaged:${app.data.AppID}`,
            launch: { kind: "packaged", id: app.data.AppID },
            ...(icon ? { icon } : {}),
            ...(game && location ? { folder: location, store: `xbox:${app.data.AppID.split("!")[0]!.toLowerCase()}` } : {})
        });
    }
    return out;
}

// --- Epic Games --------------------------------------------------------------

/** A field read on its own: a value of another type, or too long, reads as absent rather than losing the manifest. */
const loose = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);
const looseStrings = z
    .array(z.unknown())
    .max(500)
    .optional()
    .catch(undefined)
    .transform((list) => (list ?? []).filter((item): item is string => typeof item === "string"));

/**
 * The fields of an Epic `.item` manifest the launcher uses, each read
 * leniently: Epic, and tools that write these files (Legendary, Heroic), leave
 * fields empty or out (`"DisplayName": ""`, `"CatalogItemId": ""`), and one
 * odd field must never hide the game. Ids are checked where the launch link
 * is built, the folder where it is used.
 */
const epicManifestSchema = z.object({
    DisplayName: loose(z.string().max(300)),
    AppName: loose(z.string().max(200)),
    CatalogNamespace: loose(z.string().max(200)),
    CatalogItemId: loose(z.string().max(200)),
    InstallLocation: loose(z.string().max(1000)),
    LaunchExecutable: loose(z.string().max(500)),
    bIsIncompleteInstall: loose(z.boolean()),
    AppCategories: looseStrings,
    TechnicalType: loose(z.string().max(500)),
    MainGameAppName: loose(z.string().max(200)),
    bIsApplication: loose(z.boolean())
});

/** `LauncherInstalled.dat`: each install's `AppName` and the folder the launcher has it in now. */
const epicInstalledSchema = z.object({
    InstallationList: z
        .array(z.object({ AppName: loose(z.string().max(200)), InstallLocation: loose(z.string().max(1000)) }).catch({}))
        .max(MAX_PER_STORE * 2)
        .catch([])
});

/** The folders Epic keeps its manifests in: where its own EOS key says (`ModSdkMetadataDir`, as GameFinder reads it), then the default under ProgramData. */
export async function epicManifestDirs(programData: string): Promise<string[]> {
    const [key] = await registry(["HKCU\\Software\\Epic Games\\EOS", "/v", "ModSdkMetadataDir"]);
    const dirs = [folderValue(key?.values.get("modsdkmetadatadir")), join(programData, "Epic", "EpicGamesLauncher", "Data", "Manifests")];
    return dirs.filter((dir, at): dir is string => dir !== null && dirs.findIndex((other) => other?.toLowerCase() === dir.toLowerCase()) === at);
}

/**
 * The Epic Games Launcher's installed games: one `.item` JSON per install in
 * its manifests folder, launched with the launcher's own link (Playnite's
 * `EpicLauncher.GameLaunchUrlMask`). Add-ons that cannot be launched and
 * engine plugins are left out, as Playnite does, and so is content installed
 * inside another game (`MainGameAppName` names that game, as Fortnite's "Save
 * the World" and "LEGO Fortnite" content do): it is part of the game, not
 * something of its own to open. A manifest whose folder is gone - a game moved
 * to another drive - takes the folder `LauncherInstalled.dat` has for it, as
 * Playnite's `EpicLibrary` does.
 */
export async function epicGames(programData: string, tally: StoreTally = storeTally("epic")): Promise<StoreApp[]> {
    const installedFile = join(programData, "Epic", "UnrealEngineLauncher", "LauncherInstalled.dat");
    const installed = await readJson(installedFile, epicInstalledSchema);
    const moved = new Map<string, string>();
    for (const entry of installed?.InstallationList ?? []) {
        const dir = folderValue(entry.AppName ? entry.InstallLocation : undefined);
        if (entry.AppName && dir) moved.set(entry.AppName.toLowerCase(), dir);
    }
    const out: StoreApp[] = [];
    const seen = new Set<string>();
    for (const dir of await epicManifestDirs(programData)) {
        const all = await readdir(dir).catch(() => null);
        tally.look(dir, all !== null);
        for (const name of (all ?? []).filter((entry) => /\.item$/i.test(entry))) {
            if (out.length >= MAX_PER_STORE) {
                tally.skip("limit");
                continue;
            }
            const manifest = await readJson(join(dir, name), epicManifestSchema);
            if (!manifest) {
                tally.skip("unreadable");
                continue;
            }
            const { AppName: app, CatalogNamespace: namespace, CatalogItemId: item } = manifest;
            if (!app || !namespace || !item || !ID.test(app) || !ID.test(namespace) || !ID.test(item)) {
                tally.skip("badId");
                continue;
            }
            if (seen.has(app.toLowerCase())) continue;
            const categories = manifest.AppCategories;
            if (categories.includes("addons") && !categories.includes("addons/launchable")) {
                tally.skip("addon");
                continue;
            }
            if (manifest.MainGameAppName && manifest.MainGameAppName.toLowerCase() !== app.toLowerCase()) {
                tally.skip("addon");
                continue;
            }
            const plugin = categories.some((category) => category === "plugins" || category === "plugins/engine") || manifest.TechnicalType?.includes("plugins/engine");
            if (plugin || manifest.bIsApplication === false) {
                tally.skip("notGame");
                continue;
            }
            const listed = folderValue(manifest.InstallLocation);
            const elsewhere = moved.get(app.toLowerCase());
            const home = listed && (await exists(listed)) ? listed : elsewhere && (await exists(elsewhere)) ? elsewhere : null;
            if (!home) {
                tally.skip("missingFolder");
                continue;
            }
            const exe = manifest.LaunchExecutable && /\.exe$/i.test(manifest.LaunchExecutable) ? inside(home, manifest.LaunchExecutable) : null;
            // Epic marks a game incomplete for the whole of an update as well as
            // a first install: one whose executable is already there is installed.
            if (manifest.bIsIncompleteInstall && !(exe && (await exists(exe)))) {
                tally.skip("notInstalled");
                continue;
            }
            seen.add(app.toLowerCase());
            const uri = `com.epicgames.launcher://apps/${namespace}%3A${item}%3A${app}?action=launch&silent=true`;
            out.push({
                label: label.safeParse(manifest.DisplayName).data ?? basename(home),
                path: `epic:${app}`,
                launch: { kind: "uri", uri },
                store: `epic:${namespace}:${item}`,
                ...(exe ? { icon: exe } : {}),
                ...(manifest.bIsIncompleteInstall ? { updating: true as const } : {}),
                // An engine (`UE_5.3`) is not a game somebody is playing.
                ...(/^UE_/i.test(app) ? {} : { folder: home })
            });
        }
    }
    return out;
}

/** The new Epic Games Launcher's catalog cache can outgrow a manifest's bound. */
const MAX_CATALOG_BYTES = 32 * 1024 * 1024;

/** One record of `installations.jsonl`, each field read leniently as the old manifests are. */
const epicInstallationSchema = z.object({
    installationId: loose(z.string().max(200)),
    complete: loose(z.boolean()),
    dir: loose(z.string().max(1000)),
    platform: loose(z.string().max(50)),
    namespace: loose(z.string().max(200)),
    itemId: loose(z.string().max(200)),
    artifactId: loose(z.string().max(200)),
    parentInstallationId: loose(z.string().max(200))
});
type EpicInstallation = z.infer<typeof epicInstallationSchema>;

/** `cache/prod/catalog-cache.json`: each catalog item's title, by item id. */
const epicCatalogSchema = z.object({
    items: z
        .record(
            z.string(),
            z.object({ item: z.object({ title: loose(z.string().max(300)) }).catch({}) }).catch({ item: {} })
        )
        .catch({})
});

/**
 * The installs the new Epic Games Launcher keeps, by install: `installations.jsonl`
 * is an append-only log whose first line is a header and whose later lines are
 * each a whole record, the last one for an install being its state now (as
 * DLSS Swapper and lbk-launcher read it).
 */
export function epicInstallations(text: string): EpicInstallation[] {
    const byId = new Map<string, EpicInstallation>();
    for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        let raw: unknown;
        try {
            raw = JSON.parse(line);
        } catch {
            continue;
        }
        const record = epicInstallationSchema.safeParse(raw);
        if (!record.success || !record.data.installationId) continue;
        byId.set(record.data.installationId, record.data);
    }
    return [...byId.values()];
}

/**
 * The games of the new Epic Games Launcher (`com.epicgames.eglv2`, a preview
 * since late 2026). It drops the ProgramData manifests the old one kept and
 * records installs in `%LOCALAPPDATA%\com.epicgames.eglv2\installations.jsonl`
 * instead, so without this every Epic game fell back to its bare executable -
 * which Fortnite, among others, refuses to start outside the launcher. The
 * launch link is the same `com.epicgames.launcher://` one, whose handler the
 * new launcher takes over; its app name is `namespace:itemId:artifactId`.
 * Records with a parent are content installed inside another game. Titles
 * come from the launcher's catalog cache, else the folder's name.
 */
export async function epicV2Games(localAppData: string | undefined, tally: StoreTally = storeTally("epic")): Promise<StoreApp[]> {
    if (!localAppData) return [];
    const root = join(localAppData, "com.epicgames.eglv2");
    const file = join(root, "installations.jsonl");
    const text = await readBounded(file);
    tally.look(file, text !== null);
    if (text === null) return [];
    const catalog = await readBounded(join(root, "cache", "prod", "catalog-cache.json"), MAX_CATALOG_BYTES)
        .then((raw) => (raw === null ? null : epicCatalogSchema.safeParse(JSON.parse(raw)).data ?? null))
        .catch(() => null);
    const out: StoreApp[] = [];
    const seen = new Set<string>();
    for (const install of epicInstallations(text)) {
        if (out.length >= MAX_PER_STORE) {
            tally.skip("limit");
            continue;
        }
        if (install.parentInstallationId) {
            tally.skip("addon");
            continue;
        }
        if (install.platform && install.platform !== "Windows") continue;
        const { namespace, itemId: item, artifactId: app } = install;
        if (!app || !namespace || !item || !ID.test(app) || !ID.test(namespace) || !ID.test(item)) {
            tally.skip("badId");
            continue;
        }
        const key = `${namespace}:${item}`.toLowerCase();
        if (seen.has(key)) continue;
        const home = folderValue(install.dir);
        if (!home || !(await exists(home))) {
            tally.skip("missingFolder");
            continue;
        }
        // Epic marks an install incomplete for the whole of an update as well as
        // a first install: one whose folder already holds the game is installed.
        if (install.complete === false && !(await hasFiles(home))) {
            tally.skip("notInstalled");
            continue;
        }
        seen.add(key);
        const title = catalog?.items[item]?.item.title;
        out.push({
            label: label.safeParse(title).data ?? basename(home),
            path: `epic:${app}`,
            launch: { kind: "uri", uri: `com.epicgames.launcher://apps/${namespace}%3A${item}%3A${app}?action=launch&silent=true` },
            store: `epic:${namespace}:${item}`,
            ...(install.complete === false ? { updating: true as const } : {}),
            folder: home
        });
    }
    return out;
}

/** Both Epic launchers' games, the new one's first; a game both list once. */
export async function allEpicGames(env: NodeJS.ProcessEnv, tally: StoreTally): Promise<StoreApp[]> {
    const [v2, v1] = await Promise.all([
        epicV2Games(env.LOCALAPPDATA, tally).catch(() => [] as StoreApp[]),
        epicGames(env.ProgramData ?? "C:\\ProgramData", tally)
    ]);
    const known = new Set(v2.map((game) => game.store?.toLowerCase()));
    return [...v2, ...v1.filter((game) => !known.has(game.store?.toLowerCase()))];
}

// --- Steam -------------------------------------------------------------------

/** Steam's own tools, which its library lists beside the games. */
const STEAM_TOOLS = new Set(["228980", "1070560", "1391110", "1628350", "1493710", "2180100"]);

/** `StateFlags` bits of a Steam app manifest (Steamworks `EAppState`). */
const STEAM_FULLY_INSTALLED = 4;
/** Update running, paused or started. */
const STEAM_UPDATING = 256 | 512 | 1024;
const STEAM_UNINSTALLING = 2048;

/** Whether a folder holds anything at all: a build already installed in it. */
async function hasFiles(dir: string): Promise<boolean> {
    return (await readdir(dir).catch(() => [] as string[])).length > 0;
}

/**
 * Where Steam is installed, each once: the folder its client records for this
 * user (`HKCU\...\Valve\Steam` `SteamPath`, as Playnite and GameFinder read
 * it), the one its installer records for the machine (`HKLM\...\Valve\Steam`
 * `InstallPath`, as steamlocate reads it), and the default folder. Any of them
 * can be missing - the per-user value is written only once Steam has run for
 * this account - so every one is tried.
 */
async function steamRoots(programFilesX86: string | undefined): Promise<string[]> {
    const roots: string[] = [];
    const [user] = await registry(["HKCU\\Software\\Valve\\Steam", "/v", "SteamPath"]);
    const machine = await Promise.all(["HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam", "HKLM\\SOFTWARE\\Valve\\Steam"].map((key) => registry([key, "/v", "InstallPath"])));
    for (const value of [user?.values.get("steampath"), ...machine.map(([key]) => key?.values.get("installpath"))]) {
        const dir = folderValue(value);
        if (dir) roots.push(normalize(dir));
    }
    if (programFilesX86) roots.push(join(programFilesX86, "Steam"));
    return roots.filter((root, at) => roots.findIndex((other) => other.toLowerCase() === root.toLowerCase()) === at);
}

/** The uninstall hives, 32-bit view first since Steam is a 32-bit program. */
const UNINSTALL_HIVES = [
    "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall"
];

/**
 * The `DisplayIcon` of every `Steam App <id>` uninstall entry, by id: Steam
 * points it at the game's own icon in `steam\games\<hash>.ico`, the one its
 * desktop shortcuts use. One `reg` call per hive, only once a game is found.
 */
async function steamUninstallIcons(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const hive of UNINSTALL_HIVES) {
        for (const found of await registry([hive, "/s", "/v", "DisplayIcon"])) {
            const id = icons.steamUninstallId(found.key);
            const icon = icons.iconFile(found.values.get("displayicon"), process.env);
            if (id && icon && !out.has(id)) out.set(id, icon);
        }
    }
    return out;
}

/**
 * A Steam game's icon: its uninstall entry's `.ico`, else the library cache's
 * icon in either layout - `librarycache\<id>_icon.jpg` (older clients) or the
 * hashed file in `librarycache\<id>\` (newer ones). Null when none is on disk;
 * the row then takes the game's executable's icon (see `launcher-icons.ts`).
 */
async function steamIcon(root: string, id: string, uninstall: () => Promise<Map<string, string>>): Promise<string | null> {
    const registered = (await uninstall()).get(id);
    if (registered && (await exists(registered))) return registered;
    const cache = join(root, "appcache", "librarycache");
    const flat = join(cache, `${id}_icon.jpg`);
    if (await exists(flat)) return flat;
    const name = icons.steamFolderIcon(await readdir(join(cache, id)).catch(() => [] as string[]));
    return name ? join(cache, id, name) : null;
}

/** An absolute Windows folder: a drive (`D:\`) or a share (`\\server\share`). */
const ABSOLUTE_FOLDER = /^(?:[A-Za-z]:[\\/]|\\\\[^\\])/;

/**
 * The library folders a `libraryfolders.vdf` lists. Both of Steam's layouts:
 * the current one, a numbered block per library with its `path` (and its
 * `contentid`, `totalsize` and `apps`), and the one before 2021, a numbered
 * key whose value is the path itself, beside non-library keys such as
 * `TimeNextStatsReport` and `ContentStatsID`. A file the parser refuses still
 * gives up its paths: one unreadable list must not cost every library on the
 * other drives. Pure, for the tests.
 */
export function steamLibraryPaths(text: string): string[] {
    const paths: string[] = [];
    const folders = vdfGet(parseVdf(text) ?? undefined, "libraryfolders");
    if (folders && typeof folders === "object") {
        for (const [key, entry] of Object.entries(folders)) {
            if (!/^\d+$/.test(key)) continue;
            const path = typeof entry === "object" ? vdfGet(entry, "path") : entry;
            if (typeof path === "string") paths.push(path);
        }
    } else {
        const unescape = (value: string) => value.replace(/\\(.)/g, "$1");
        for (const match of text.matchAll(/"path"\s+"((?:[^"\\\r\n]|\\.)*)"/gi)) paths.push(unescape(match[1] as string));
        for (const match of text.matchAll(/^\s*"\d+"\s+"((?:[^"\\\r\n]|\\.)*)"\s*$/gm)) paths.push(unescape(match[1] as string));
    }
    return paths.filter((path) => ABSOLUTE_FOLDER.test(path) && folder.safeParse(path).success).map((path) => normalize(path));
}

/** Library folder names people and Steam give a library on a drive of its own, looked for on every drive. */
const STEAM_LIBRARY_NAMES = ["SteamLibrary", "Steam", "Program Files (x86)\\Steam", "Program Files\\Steam", "Games\\Steam", "Games\\SteamLibrary", "SteamGames"];

/** The `<drive>:\<name>` folders that hold a `steamapps` folder: libraries whatever Steam's own lists say. */
async function steamDriveLibraries(drives: string): Promise<string[]> {
    const candidates = [...drives].flatMap((letter) => STEAM_LIBRARY_NAMES.map((name) => `${letter}:\\${name}`));
    const found = await Promise.all(candidates.map(async (dir) => ((await exists(join(dir, "steamapps"))) ? dir : null)));
    return found.filter((dir): dir is string => dir !== null);
}

/**
 * Steam's installed games: every library folder Steam lists in
 * `libraryfolders.vdf` - both copies, `config\` (the one Steam keeps current,
 * which GameFinder reads) and `steamapps\` (steamlocate's) - plus any library
 * found on a drive, and an `appmanifest_<id>.acf` per game in each, launched
 * with `steam://rungameid/<id>` (Playnite's `SteamLibrary`). A first download
 * is left out until its manifest says it is fully installed; a game being
 * updated - no longer flagged fully installed, but with a build already
 * installed in its folder - stays listed as `updating`. A soundtrack -
 * installed under `steamapps\music` rather than `common` - is music that
 * belongs to a game, not a program.
 */
export async function steamGames(programFilesX86: string | undefined, tally: StoreTally = storeTally("steam"), drives = DRIVES): Promise<StoreApp[]> {
    const out: StoreApp[] = [];
    const seen = new Set<string>();
    let uninstallIcons: Promise<Map<string, string>> | null = null;
    const uninstallIconsOnce = () => (uninstallIcons ??= steamUninstallIcons());
    const roots = await steamRoots(programFilesX86);
    const libraries: { library: string; root: string; }[] = [];
    const add = (library: string, root: string) => {
        if (!libraries.some((known) => known.library.toLowerCase() === library.toLowerCase())) libraries.push({ library, root });
    };
    for (const root of roots) {
        const home = await exists(join(root, "steamapps"));
        tally.look(root, home);
        if (!home) continue;
        add(root, root);
        for (const list of [join(root, "config", "libraryfolders.vdf"), join(root, "steamapps", "libraryfolders.vdf")]) {
            const text = await readBounded(list);
            if (text === null) continue;
            const paths = steamLibraryPaths(text);
            if (paths.length === 0 && text.trim()) tally.skip("unreadable");
            for (const path of paths) add(path, root);
        }
    }
    for (const library of await steamDriveLibraries(drives)) add(library, roots[0] ?? library);
    for (const { library, root } of libraries.slice(0, MAX_LIBRARIES)) {
        const apps = join(library, "steamapps");
        const all = await readdir(apps).catch(() => null);
        tally.look(library, all !== null);
        for (const name of (all ?? []).filter((entry) => /^appmanifest_\d+\.acf$/i.test(entry))) {
            if (out.length >= MAX_PER_STORE) {
                tally.skip("limit");
                continue;
            }
            const state = vdfGet(parseVdf((await readBounded(join(apps, name))) ?? "") ?? undefined, "AppState");
            const id = state && typeof state === "object" ? vdfGet(state, "appid") : undefined;
            const title = label.safeParse(state && typeof state === "object" ? vdfGet(state, "name") : undefined);
            if (!state || typeof state !== "object" || typeof id !== "string" || !/^\d{1,10}$/.test(id) || !title.success) {
                tally.skip("unreadable");
                continue;
            }
            if (seen.has(id)) continue;
            if (STEAM_TOOLS.has(id) || /^(Steamworks|Steam Linux Runtime|Proton )/i.test(title.data)) {
                tally.skip("tool");
                continue;
            }
            const flags = Number(vdfGet(state, "StateFlags"));
            if (!Number.isFinite(flags)) {
                tally.skip("unreadable");
                continue;
            }
            if ((flags & STEAM_UNINSTALLING) !== 0) {
                tally.skip("uninstalling");
                continue;
            }
            const installdir = vdfGet(state, "installdir");
            const home = typeof installdir === "string" ? inside(join(apps, "common"), installdir) : null;
            const music = typeof installdir === "string" ? inside(join(apps, "music"), installdir) : null;
            const installed = (flags & STEAM_FULLY_INSTALLED) !== 0;
            if (!installed && !(Number(vdfGet(state, "buildid")) > 0 && home && (await hasFiles(home)))) {
                tally.skip("notInstalled");
                continue;
            }
            const updating = !installed || (flags & STEAM_UPDATING) !== 0;
            seen.add(id);
            if (music && !(home && (await exists(home))) && (await exists(music))) {
                tally.skip("soundtrack");
                continue;
            }
            const icon = await steamIcon(root, id, uninstallIconsOnce);
            out.push({
                label: title.data,
                path: `steam:${id}`,
                launch: { kind: "uri", uri: `steam://rungameid/${id}` },
                store: `steam:${id}`,
                ...(icon ? { icon } : {}),
                ...(home ? { folder: home } : {}),
                ...(updating ? { updating: true as const } : {})
            });
        }
    }
    return out;
}

// --- GOG ---------------------------------------------------------------------

const gogInfoSchema = z.object({
    name: label.optional(),
    gameId: z.string().max(40).optional(),
    rootGameId: z.string().max(40).optional(),
    playTasks: z
        .array(
            z.object({
                isPrimary: z.boolean().optional(),
                type: z.string().max(40).optional(),
                path: z.string().max(500).optional(),
                workingDir: z.string().max(500).optional(),
                arguments: z.string().max(2000).optional()
            })
        )
        .max(50)
        .optional()
});

const UNINSTALL = "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall";

/**
 * GOG games: the uninstall entries GOG's installers write (`<id>_is1`,
 * publisher `GOG.com`), and the primary play task of the `goggame-<id>.info`
 * in each game's folder (Playnite's `GogLibrary`). The task is started only
 * when it is an executable inside that folder that takes no arguments. A DLC,
 * whose info names another game as its root, is part of that game.
 */
export async function gogGames(tally: StoreTally = storeTally("gog")): Promise<StoreApp[]> {
    const out: StoreApp[] = [];
    const ids = new Set<string>();
    for (const hive of ["HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall", `HKLM\\${UNINSTALL}`]) {
        const keys = await registry([hive, "/s", "/f", "GOG.com", "/d", "/e"]);
        tally.look(hive, keys.length > 0);
        for (const found of keys) {
            const id = /\\(\d{1,12})_is1$/i.exec(found.key)?.[1];
            if (id && found.values.get("publisher") === "GOG.com") ids.add(`${hive}\\${id}_is1`);
        }
    }
    for (const key of [...ids].slice(0, MAX_PER_STORE)) {
        const [entry] = await registry([key]);
        const id = /\\(\d{1,12})_is1$/i.exec(key)?.[1] as string;
        const dir = folderValue(entry?.values.get("installlocation"));
        if (!dir || !(await exists(dir))) {
            tally.skip("missingFolder");
            continue;
        }
        const info = await readJson(join(dir, `goggame-${id}.info`), gogInfoSchema);
        if (info?.rootGameId && info.rootGameId !== (info.gameId ?? id)) {
            tally.skip("addon");
            continue;
        }
        const task = info?.playTasks?.find((candidate) => candidate.isPrimary);
        const exe = task?.path && /\.exe$/i.test(task.path) ? inside(dir, task.path) : null;
        const cwd = task?.workingDir ? inside(dir, task.workingDir) : dir;
        const title = info?.name ?? entry?.values.get("displayname");
        if (!task || (task.type && task.type !== "FileTask") || task.arguments?.trim() || !exe || !cwd || !title) {
            tally.skip(info ? "noLaunch" : "unreadable");
            continue;
        }
        out.push({ label: title, path: `gog:${id}`, launch: { kind: "exe", path: exe, cwd }, icon: exe, folder: dir, store: `gog:${id}` });
    }
    return out;
}

// --- Ubisoft Connect ---------------------------------------------------------

/**
 * Ubisoft Connect's installs: a key per game id under
 * `HKLM\SOFTWARE\ubisoft\Launcher\Installs` with its `InstallDir`, launched
 * with `uplay://launch/<id>` (Playnite's `UplayLibrary`). The folder's name is
 * the game's name, as Ubisoft names it on disk.
 */
export async function ubisoftGames(tally: StoreTally = storeTally("ubisoft")): Promise<StoreApp[]> {
    const out: StoreApp[] = [];
    for (const hive of ["HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs", "HKLM\\SOFTWARE\\Ubisoft\\Launcher\\Installs"]) {
        const keys = await registry([hive, "/s"]);
        tally.look(hive, keys.length > 0);
        for (const found of keys) {
            const id = /\\Installs\\(\d{1,10})$/i.exec(found.key)?.[1];
            const dir = folderValue(found.values.get("installdir"));
            if (!id || out.some((app) => app.path === `ubisoft:${id}`)) continue;
            if (!dir || !(await exists(dir))) {
                tally.skip("missingFolder");
                continue;
            }
            out.push({ label: basename(dir), path: `ubisoft:${id}`, launch: { kind: "uri", uri: `uplay://launch/${id}` }, folder: dir, store: `ubisoft:${id}` });
            if (out.length >= MAX_PER_STORE) return out;
        }
    }
    return out;
}

// --- Games a store keeps no launch link for -----------------------------------
//
// These stores are read for where a game lives, so a program started from that
// folder - or listed by a Start menu shortcut or an uninstall entry that points
// into it - is known as a game. They are not launched from here: the shortcut or
// the store's own entry already opens them. Where each keeps its list:
//   Rockstar Games Launcher  HKLM\SOFTWARE\WOW6432Node\Rockstar Games\<title>, value InstallFolder
//                            (InstallFolderSteam / InstallFolderEpic when bought there)
//   EA app / Origin          HKLM\SOFTWARE\WOW6432Node\EA Games\<title>, value "Install Dir";
//                            %ProgramData%\Origin\LocalContent\<title>\*.mfst, `dipinstallpath`
//   Battle.net               uninstall entries published by Blizzard Entertainment, InstallLocation
//   Xbox app / Microsoft Store  <drive>:\XboxGames\<title>\Content\MicrosoftGame.config, and a
//                            package folder holding MicrosoftGame.config
//   Windows' own hint        HKCU\System\GameConfigStore\Children\*, value MatchedExeFullPath
//                            (what Game Bar matched as a game)
// See docs/launcher-game-detection.md for the sources.

/** A game found by a store with no launch link: its name, folder and the store's id. */
export interface GameFolder {
    readonly name: string;
    readonly folder: string;
    readonly store: string;
}

/** The name a registry key is listed by: its last path segment. */
function lastSegment(key: string): string {
    return key.slice(key.lastIndexOf("\\") + 1);
}

/** A folder from a registry value: backslashes, no trailing separator, or null when unusable. */
function folderValue(value: string | undefined): string | null {
    const dir = value?.replace(/\//g, "\\").replace(/\\+$/, "");
    return dir && folder.safeParse(dir).success ? dir : null;
}

function storeId(store: string, name: string): string {
    return `${store}:${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
}

/** Keys that sit beside Rockstar's games without being one. */
const ROCKSTAR_NOT_GAMES = /^(rockstar games|launcher|social club|rockstar games social club|rockstar games launcher)$/i;

/** A game's title from its install folder's name, or null when that folder is a build or library folder. */
function folderTitle(dir: string): string | null {
    const name = basename(dir).trim();
    return name && !isGenericGameName(name) && !LIBRARY_FOLDER.test(name) && label.safeParse(name).success ? name : null;
}

/**
 * Rockstar's titles from `reg query ... /s` of its key. A key is named with
 * Rockstar's own short code (`GTAV`, `GTAV Enhanced`), not the title, so a game
 * is named after its install folder (`Grand Theft Auto V Enhanced`), which is
 * the title as the stores sell it and the name its art is looked up by. The
 * key name stays its id, and its name when the folder is not a title.
 */
export function rockstarFolders(keys: readonly RegistryKey[]): GameFolder[] {
    const out: GameFolder[] = [];
    for (const found of keys) {
        const key = lastSegment(found.key);
        if (!key || ROCKSTAR_NOT_GAMES.test(key)) continue;
        for (const value of ["installfolder", "installfolderepic", "installfoldersteam"]) {
            const dir = folderValue(found.values.get(value));
            if (dir) out.push({ name: folderTitle(dir) ?? key, folder: dir, store: storeId("rockstar", key) });
        }
    }
    return out;
}

/** EA's games from `reg query` of its `EA Games` key. */
export function eaFolders(keys: readonly RegistryKey[]): GameFolder[] {
    const out: GameFolder[] = [];
    for (const found of keys) {
        const name = lastSegment(found.key);
        const dir = folderValue(found.values.get("install dir"));
        if (name && !/^ea games$/i.test(name) && dir) out.push({ name, folder: dir, store: storeId("ea", name) });
    }
    return out;
}

/** The install folder an Origin `.mfst` names: `dipinstallpath`, URL-encoded. */
export function originInstallPath(text: string): string | null {
    const raw = /(?:^|[&?])dipinstallpath=([^&\s]+)/i.exec(text)?.[1];
    if (!raw) return null;
    try {
        return folderValue(decodeURIComponent(raw));
    } catch {
        return null;
    }
}

/** Battle.net's games out of the uninstall entries: Blizzard's, bar its own client. */
export function battleNetFolders(keys: readonly RegistryKey[]): GameFolder[] {
    const out: GameFolder[] = [];
    for (const found of keys) {
        const publisher = found.values.get("publisher") ?? "";
        const name = found.values.get("displayname") ?? "";
        const dir = folderValue(found.values.get("installlocation"));
        if (!/^Blizzard Entertainment/i.test(publisher) || !name || /^battle\.net/i.test(name) || !dir) continue;
        out.push({ name, folder: dir, store: storeId("battlenet", name) });
    }
    return out;
}

/** Folders that hold many games, so never the name of one. */
const LIBRARY_FOLDER = /^(program files|program files \(x86\)|games|steamapps|common|steamlibrary|epic games|gog galaxy|xboxgames|content)$/i;

/**
 * A game's name from its executable's path: the nearest folder above it that is
 * neither a build folder (`bin`, `x64`, `Binaries\Win64`), a runtime (`jdk-21`,
 * `Java`) nor a library folder, else the executable's own name - and empty when
 * that is a runtime too (`java.exe`): such a program is not a game, and "bin" or
 * "java" beside somebody's name is false. The words are the ones the server
 * drops (`isGenericGameName`), so the two never disagree.
 */
export function gameNameFromExe(exe: string): string {
    const parts = win32.dirname(exe).split(/[\\/]+/).filter(Boolean).slice(1);
    for (const part of parts.reverse()) {
        if (LIBRARY_FOLDER.test(part)) break;
        if (!isGenericGameName(part)) return canonicalGameName(part);
    }
    const own = win32.basename(exe, win32.extname(exe));
    return isGenericGameName(own) ? "" : canonicalGameName(own);
}

/** Windows' Game Bar matches: the folder of each `MatchedExeFullPath`, never a system one. */
export function gameConfigFolders(keys: readonly RegistryKey[], windowsDir: string): GameFolder[] {
    const out: GameFolder[] = [];
    for (const found of keys) {
        const exe = found.values.get("matchedexefullpath");
        if (!exe || !/\.exe$/i.test(exe) || !folder.safeParse(exe).success) continue;
        const dir = win32.dirname(exe);
        if (dir.toLowerCase().startsWith(windowsDir.toLowerCase())) continue;
        const name = gameNameFromExe(exe);
        if (name) out.push({ name, folder: dir, store: "windows:gamebar" });
    }
    return out;
}

/** The drives' `XboxGames\<title>\Content` folders that hold a `MicrosoftGame.config`. */
export async function xboxFolders(drives = "CDEFGHIJKLMNOPQRSTUVWXYZ"): Promise<GameFolder[]> {
    const out: GameFolder[] = [];
    for (const letter of drives) {
        const root = `${letter}:\\XboxGames`;
        for (const title of (await readdir(root).catch(() => [] as string[])).slice(0, MAX_PER_STORE)) {
            const content = join(root, title, "Content");
            if (await exists(join(content, "MicrosoftGame.config"))) out.push({ name: title, folder: content, store: storeId("xbox", title) });
        }
    }
    return out;
}

/** The folders Origin's `LocalContent` manifests name. */
export async function originFolders(programData: string): Promise<GameFolder[]> {
    const root = join(programData, "Origin", "LocalContent");
    const out: GameFolder[] = [];
    for (const title of (await readdir(root).catch(() => [] as string[])).slice(0, MAX_PER_STORE)) {
        for (const file of (await readdir(join(root, title)).catch(() => [] as string[])).filter((name) => /\.mfst$/i.test(name)).slice(0, 4)) {
            const dir = originInstallPath((await readBounded(join(root, title, file))) ?? "");
            if (dir) out.push({ name: title, folder: dir, store: storeId("ea", title) });
        }
    }
    return out;
}

/**
 * The EA app's installed games: a folder per title in
 * `%ProgramData%\EA Desktop\InstallData`, whose game is in `EA Games\<title>`
 * under a library folder (its default is `Program Files\EA Games`). Only a
 * title whose folder is found on a drive is listed.
 */
export async function eaAppFolders(programData: string, drives = "CDEFGHIJKLMNOPQRSTUVWXYZ"): Promise<GameFolder[]> {
    const out: GameFolder[] = [];
    const titles = (await readdir(join(programData, "EA Desktop", "InstallData")).catch(() => [] as string[])).filter((title) => title && !/^(base-|\.)/i.test(title)).slice(0, MAX_PER_STORE);
    for (const title of titles) {
        for (const letter of drives) {
            const dir = (await Promise.all([join(`${letter}:\\`, "Program Files", "EA Games", title), join(`${letter}:\\`, "EA Games", title)].map(async (path) => ((await exists(path)) ? path : null)))).find((path) => path !== null);
            if (dir) {
                out.push({ name: title, folder: dir, store: storeId("ea", title) });
                break;
            }
        }
    }
    return out;
}

/**
 * The folders of games these stores keep, read once per listing, each store
 * failing on its own. Windows only; every read is bounded and read-only.
 */
export async function gameFolders(env: NodeJS.ProcessEnv = process.env): Promise<GameFolder[]> {
    const wow = "HKLM\\SOFTWARE\\WOW6432Node";
    const windowsDir = env.SystemRoot ?? env.windir ?? "C:\\Windows";
    const lists = await Promise.all([
        registry([`${wow}\\Rockstar Games`, "/s"]).then(rockstarFolders),
        registry([`${wow}\\EA Games`, "/s"]).then(eaFolders),
        originFolders(env.ProgramData ?? "C:\\ProgramData"),
        eaAppFolders(env.ProgramData ?? "C:\\ProgramData"),
        Promise.all(UNINSTALL_HIVES.map((hive) => registry([hive, "/s", "/f", "Blizzard Entertainment", "/d", "/e"]))).then((hives) => battleNetFolders(hives.flat())),
        xboxFolders(),
        registry(["HKCU\\System\\GameConfigStore\\Children", "/s"]).then((keys) => gameConfigFolders(keys, windowsDir))
    ].map((list) => list.catch(() => [] as GameFolder[])));
    return lists.flat().slice(0, MAX_PER_STORE * 2);
}
/**
 * Every store above, each failing on its own - one unreadable store never
 * hides the others - with what each game store's reader saw.
 */
export async function storeAppsReport(env: NodeJS.ProcessEnv = process.env): Promise<{ apps: StoreApp[]; reports: StoreReport[]; }> {
    const tallies = { epic: storeTally("epic"), steam: storeTally("steam"), gog: storeTally("gog"), ubisoft: storeTally("ubisoft") };
    const counted = async (tally: StoreTally, list: Promise<StoreApp[]>): Promise<[StoreApp[], StoreReport]> => {
        const apps = await list.catch(() => {
            tally.skip("unreadable");
            return [] as StoreApp[];
        });
        return [apps, tally.report(apps.length)];
    };
    const [packaged, ...games] = await Promise.all([
        packagedApps().catch(() => [] as StoreApp[]),
        counted(tallies.steam, steamGames(env["ProgramFiles(x86)"], tallies.steam)),
        counted(tallies.epic, allEpicGames(env, tallies.epic)),
        counted(tallies.gog, gogGames(tallies.gog)),
        counted(tallies.ubisoft, ubisoftGames(tallies.ubisoft))
    ]);
    // Store apps first, then the games in the order they were always listed.
    const [steam, epic, gog, ubisoft] = games;
    return { apps: [...packaged, ...epic[0], ...steam[0], ...gog[0], ...ubisoft[0]], reports: games.map(([, report]) => report) };
}

/** Every store above, each failing on its own: one unreadable store never hides the others. */
export async function storeApps(env: NodeJS.ProcessEnv = process.env): Promise<StoreApp[]> {
    return (await storeAppsReport(env)).apps;
}
