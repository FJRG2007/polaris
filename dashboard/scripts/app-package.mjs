/**
 * Read an app's package.json with its manifest put back together.
 *
 * An app's manifest (`polaris` in its package.json) can be written inline or
 * split across files that sit beside it, so a large app does not keep its
 * translations, permissions, tools and alerts in one file. Nothing downstream
 * ever sees the split: this returns the same object an inline manifest parses
 * to, and the bundle, the catalog and the image's copy are built from that.
 * A host, old or new, receives only the assembled result.
 *
 * Two mechanisms, both optional and independent:
 *
 * - Section files. Any value inside `polaris` written as `{ "$ref": "<file>" }`
 *   is replaced by that JSON file's contents (itself resolved, so a section may
 *   reference more). The path is relative to the app folder, ends in `.json`,
 *   and stays under its `manifest/` folder.
 * - Locale files. `polaris.locales` names a folder (`manifest/locales`) holding
 *   one flat `<locale>.json` per language, `{ "key": "text" }`. A string that is
 *   exactly `%key%` anywhere in the manifest becomes the localized text
 *   `{ "en-US": ..., "es-ES": ... }` made of each file that has the key. A key
 *   that no file carries, or that en-US lacks, is an error naming it. The same
 *   convention as VS Code's `package.nls.<locale>.json`.
 *
 * Pure Node, no dependencies: the bundler, the catalog writer and the tests
 * all import it.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const BASE_LOCALE = "en-US";
const LOCALE_FILE = /^[a-z]{2,3}-[A-Z]{2}\.json$/;
const PLACEHOLDER = /^%([A-Za-z0-9_.:-]+)%$/;
const MAX_DEPTH = 8;

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** The one folder of an app its split manifest may live in. A change under it is a
 *  change to the manifest, which `app-only-publish.mjs` relies on. */
export const MANIFEST_DIR = "manifest";

const inManifestDir = (path) => path.split(sep)[0] === MANIFEST_DIR;

/** The JSON file `ref` names, refused unless it is a `.json` file inside `root`. */
function readSection(root, ref, who) {
    if (typeof ref !== "string" || !ref.endsWith(".json") || isAbsolute(ref)) {
        throw new Error(`${who}: $ref "${ref}" must be a relative path to a .json file`);
    }
    const file = resolve(root, ref);
    const inside = relative(root, file);
    if (inside.startsWith("..") || isAbsolute(inside)) {
        throw new Error(`${who}: $ref "${ref}" leaves the app folder`);
    }
    if (!inManifestDir(inside)) {
        throw new Error(`${who}: $ref "${ref}" must be under ${MANIFEST_DIR}/`);
    }
    if (!existsSync(file)) throw new Error(`${who}: $ref "${ref}" names a file that is not there`);
    try {
        return JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
        throw new Error(`${who}: ${ref} is not valid JSON (${error.message})`);
    }
}

/** `value` with every `{ "$ref": file }` replaced by the file's contents. */
function inlineRefs(value, root, who, depth = 0) {
    if (Array.isArray(value)) return value.map((one) => inlineRefs(one, root, who, depth));
    if (!isObject(value)) return value;
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === "$ref") {
        if (depth >= MAX_DEPTH) throw new Error(`${who}: $ref "${value.$ref}" nests too deeply`);
        return inlineRefs(readSection(root, value.$ref, who), root, who, depth + 1);
    }
    return Object.fromEntries(keys.map((key) => [key, inlineRefs(value[key], root, who, depth)]));
}

/** The flat texts of each locale file under `folder`, by locale. */
function readLocales(root, folder, who) {
    if (typeof folder !== "string" || isAbsolute(folder)) {
        throw new Error(`${who}: polaris.locales must be a relative folder`);
    }
    const dir = resolve(root, folder);
    const inside = relative(root, dir);
    if (inside.startsWith("..") || isAbsolute(inside) || !existsSync(dir)) {
        throw new Error(`${who}: polaris.locales "${folder}" is not a folder inside the app`);
    }
    if (!inManifestDir(inside)) {
        throw new Error(`${who}: polaris.locales "${folder}" must be under ${MANIFEST_DIR}/`);
    }
    const locales = {};
    for (const name of readdirSync(dir).sort()) {
        if (!LOCALE_FILE.test(name)) continue;
        const texts = JSON.parse(readFileSync(join(dir, name), "utf8"));
        if (!isObject(texts) || Object.values(texts).some((text) => typeof text !== "string")) {
            throw new Error(`${who}: ${folder}/${name} must be a flat object of strings`);
        }
        locales[basename(name, ".json")] = texts;
    }
    if (!locales[BASE_LOCALE]) throw new Error(`${who}: ${folder} has no ${BASE_LOCALE}.json`);
    return locales;
}

/** `value` with every `%key%` string turned into the text of each locale that has it. */
function expandTexts(value, locales, who, used) {
    if (Array.isArray(value)) return value.map((one) => expandTexts(one, locales, who, used));
    if (typeof value === "string") {
        const key = PLACEHOLDER.exec(value)?.[1];
        if (key === undefined) return value;
        if (locales[BASE_LOCALE][key] === undefined) {
            throw new Error(
                `${who}: text "%${key}%" has no ${BASE_LOCALE} entry in polaris.locales`
            );
        }
        used.add(key);
        const names = Object.keys(locales).sort((a, b) =>
            a === BASE_LOCALE ? -1 : b === BASE_LOCALE ? 1 : a.localeCompare(b)
        );
        return Object.fromEntries(
            names
                .filter((name) => locales[name][key] !== undefined)
                .map((name) => [name, locales[name][key]])
        );
    }
    if (!isObject(value)) return value;
    return Object.fromEntries(
        Object.entries(value).map(([key, one]) => [key, expandTexts(one, locales, who, used)])
    );
}

/**
 * The package a folder holds, its `polaris` manifest assembled. A manifest with
 * no `$ref` and no `locales` comes back exactly as parsed.
 *
 * @param {Record<string, any>} pkg the parsed package.json
 * @param {string} dir the app's folder
 * @returns {Record<string, any>}
 */
export function assembleAppPackage(pkg, dir) {
    if (!isObject(pkg.polaris)) return pkg;
    const who = `${pkg.name ?? basename(dir)}`;
    const root = resolve(dir);
    const { locales: folder, ...rest } = pkg.polaris;
    let polaris = inlineRefs(rest, root, who);
    if (folder !== undefined) {
        const locales = readLocales(root, folder, who);
        const used = new Set();
        polaris = expandTexts(polaris, locales, who, used);
        const unused = Object.keys(locales[BASE_LOCALE]).filter((key) => !used.has(key));
        if (unused.length > 0) {
            throw new Error(
                `${who}: ${unused.length} text(s) in ${folder} are never used, first "%${unused[0]}%"`
            );
        }
    }
    return { ...pkg, polaris };
}

/**
 * Every app package under dashboard/apps/: each folder whose package.json has a
 * `polaris` section. Decided from the file as written, so a manifest that cannot
 * be assembled, or a package.json that is not valid JSON, fails where it is read
 * instead of leaving the app out.
 *
 * @param {string} dashboard the dashboard workspace's folder
 * @returns {string[]}
 */
export function appPackages(dashboard) {
    const apps = join(dashboard, "apps");
    return readdirSync(apps)
        .map((name) => join(apps, name))
        .filter((dir) => {
            const file = join(dir, "package.json");
            return existsSync(file) && Boolean(JSON.parse(readFileSync(file, "utf8")).polaris);
        })
        .sort();
}

/**
 * Read an app's package.json, given its folder or the file itself, with the
 * manifest assembled (`assembleAppPackage`).
 *
 * @param {string | URL} location the app folder, or its package.json
 * @returns {Record<string, any>}
 */
export function readAppPackage(location) {
    const path = location instanceof URL ? fileURLToPath(location) : location;
    const file = path.endsWith(".json") ? path : join(path, "package.json");
    return assembleAppPackage(JSON.parse(readFileSync(file, "utf8")), dirname(file));
}
